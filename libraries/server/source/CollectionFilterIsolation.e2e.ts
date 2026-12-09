import { expect } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { e2e } from '../../testing'

const group = randomUUID()
const itemA = randomUUID()
const itemB = randomUUID()
const itemC = randomUUID()

e2e('evaluates independently filtered uses of one collection navigation', async ({ database }) => {
  await database.create('FilterGroup', { id: group, name: 'Filter Group' })
  await database.create('FilterItem', [
    { enabled: false, id: itemA, name: 'Item A', title: 'A' },
    { enabled: true, id: itemB, name: 'Item B', title: 'B' },
    { enabled: true, id: itemC, name: 'Item C', title: 'A' },
  ])
  await database.sql`
    INSERT INTO "FilterGroupItem" ("group.id", "item.id", "quantity")
    VALUES
      (${group}, ${itemA}, 1),
      (${group}, ${itemB}, 1),
      (${group}, ${itemC}, 1)
  `

  const [row] = await database.query<{
    items: {
      $matched: number,
      $total: number,
      items: { id: string, title: string }[],
    },
  }>('FilterGroup', {
    fields: ['id', "items[title = 'A']{$limit:null}", 'items.title'],
    where: 'items $contains (enabled = true)',
  })
  expect(row?.items.$matched).toBe(2)
  expect(row?.items.$total).toBe(3)
  expect(row?.items.items.map(item => item.id).sort()).toEqual([itemA, itemC].sort())
})
