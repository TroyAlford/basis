import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { fixtureGraph } from '../../../testing/e2e/graph'
import { e2e } from '../../testing'
import { preparedE2E } from '../../testing/e2eEnvironment'
import { compilePolymorphicQuery } from './PolymorphicQuery'

const item = '00000000-0000-4000-8000-000000000c01'
const groupA = '00000000-0000-4000-8000-000000000c02'
const groupB = '00000000-0000-4000-8000-000000000c03'

describe('flat collection filter contract', () => {
  test('keeps eleven ordered bind positions independently addressable', () => {
    const definition = fixtureGraph.definitions.entity('FilterContractItem')
    if (definition === undefined) throw new Error('FilterContractItem definition missing')
    const compiled = compilePolymorphicQuery(fixtureGraph.definitions, definition, {
      fields: [
        'id',
        `groups[id = '${groupA}']{$limit:2,$offset:7}`,
        'groups.label',
        'entries[quantity = 41]{$limit:3,$offset:11}',
        'entries.quantity',
        'entriesCopy{$limit:4,$offset:17}',
        'entriesCopy.quantity',
      ],
      limit: null,
      where: `id = '${item}'`,
    })
    expect(compiled.values).toEqual([
      item,
      groupA,
      groupA,
      7,
      2,
      41,
      41,
      11,
      3,
      17,
      4,
    ])
    expect(compiled.sql).toContain('__selected_ordinal')
    expect(compiled.sql).toContain('BETWEEN 1 AND')
    const values = [...compiled.values]
    const replace = (from: unknown, first: unknown, second: unknown): void => {
      const positions: number[] = []
      values.forEach((value, index) => { if (value === from) positions.push(index) })
      expect(positions).toHaveLength(2)
      values[positions[0] as number] = first
      values[positions[1] as number] = second
    }
    replace(groupA, groupA, groupB)
    replace(41, 41, 42)
    expect(new Set(values).size).toBe(11)
  })

  e2e('keeps entity and record item/count filters independently bound', async ({ database }) => {
    await preparedE2E().database.asOwner(async owner => {
      await owner.create('FilterContractItem', { id: item, name: 'Item' })
      await owner.create('FilterContractGroup', [
        { id: groupA, label: 'A', name: 'A' },
        { id: groupB, label: 'B', name: 'B' },
      ])
      await owner.sql`
        INSERT INTO "FilterContractMembership" ("item.id", "group.id", "quantity")
        VALUES (${item}, ${groupA}, 41), (${item}, ${groupB}, 42)
      `
    })

    const definition = fixtureGraph.definitions.entity('FilterContractItem')
    if (definition === undefined) throw new Error('FilterContractItem definition missing')
    const options = {
      fields: [
        'id',
        `groups[id = '${groupA}']{$limit:null}`,
        'groups.label',
        'entries[quantity = 41]{$limit:null}',
        'entries.quantity',
      ],
      limit: null,
    }
    const compiled = compilePolymorphicQuery(fixtureGraph.definitions, definition, options)
    const indexOf = (value: unknown): number[] => {
      const result: number[] = []
      compiled.values.forEach((candidate, index) => { if (candidate === value) result.push(index) })
      return result
    }
    const groupPositions = indexOf(groupA)
    const entryPositions = indexOf(41)
    expect(groupPositions).toHaveLength(2)
    expect(entryPositions).toHaveLength(2)
    const run = async (
      itemGroup: string,
      matchedGroup: string,
      itemQuantity: number,
      matchedQuantity: number,
    ): Promise<Record<string, unknown>> => {
      const values = [...compiled.values]
      values[groupPositions[0] as number] = itemGroup
      values[groupPositions[1] as number] = matchedGroup
      values[entryPositions[0] as number] = itemQuantity
      values[entryPositions[1] as number] = matchedQuantity
      const rows = await database.sql.unsafe<Record<string, unknown>[]>(compiled.sql, values)
      return compiled.hydrate(rows[0] as Record<string, unknown>)
    }
    const independent = await run(groupA, groupB, 41, 42) as {
      entries: { $matched: number, $total: number, items: { quantity: number }[] },
      groups: { $matched: number, $total: number, items: { label: string }[] },
    }
    expect(independent.groups.items.map(entry => entry.label)).toEqual(['A'])
    expect(independent.groups.$matched).toBe(1)
    expect(independent.groups.$total).toBe(2)
    expect(independent.entries.items.map(entry => entry.quantity)).toEqual([41])
    expect(independent.entries.$matched).toBe(1)
    expect(independent.entries.$total).toBe(2)
    const emptyItems = await run('00000000-0000-4000-8000-000000000c99', groupB, 99, 42) as typeof independent
    expect(emptyItems.groups.items).toEqual([])
    expect(emptyItems.groups.$matched).toBe(1)
    expect(emptyItems.groups.$total).toBe(2)
    expect(emptyItems.entries.items).toEqual([])
    expect(emptyItems.entries.$matched).toBe(1)
    expect(emptyItems.entries.$total).toBe(2)
    const reverse = await run(groupB, '00000000-0000-4000-8000-000000000c99', 42, 99) as typeof independent
    expect(reverse.groups.items.map(entry => entry.label)).toEqual(['B'])
    expect(reverse.groups.$matched).toBe(0)
    expect(reverse.groups.$total).toBe(2)
    expect(reverse.entries.items.map(entry => entry.quantity)).toEqual([42])
    expect(reverse.entries.$matched).toBe(0)
    expect(reverse.entries.$total).toBe(2)
    const expected = readFileSync(new URL('./FlatFilteredCollection.expected.sql', import.meta.url), 'utf8')
    expect(compiled.sql.replace(/\), "/gu, '),\n"')).toMatchIndented(expected)
  })
})
