import { expect } from 'bun:test'
import { fixtureRows } from '../../../testing/e2e/graph'
import { e2e } from '../../testing'

interface BatchItem {
  readonly badges?: BatchCollection,
  readonly label?: string,
  readonly quantity?: number,
}

interface BatchCollection {
  readonly items: readonly BatchItem[],
}

interface BatchRow {
  readonly entries: BatchCollection,
  readonly members: BatchCollection,
}

e2e('returns entity and record collections from one batched projection', async ({ database }) => {
  const rows = await database.query<BatchRow>('BatchGroup', {
    fields: [
      'id',
      'label',
      'members{$limit:null}',
      'members.label',
      'members.quantity',
      'members.badges{$limit:null}',
      'members.badges.label',
      'entries{$limit:null}',
      'entries.quantity',
    ],
    where: { id: fixtureRows.batchGroup },
  })

  expect(rows).toHaveLength(1)
  expect(rows[0]?.members.items.map(item => item.label).sort()).toEqual(['Member A', 'Member B'])
  expect(rows[0]?.members.items.map(item => item.quantity).sort()).toEqual([1, 2])
  expect(rows[0]?.entries.items.map(item => item.quantity).sort()).toEqual([1, 2])
  expect(rows[0]?.members.items.find(item => item.label === 'Member A')?.badges?.items.map(badge => badge.label))
    .toEqual(['Badge A'])
  expect(rows[0]?.members.items.find(item => item.label === 'Member B')?.badges?.items.map(badge => badge.label))
    .toEqual(['Badge B'])
})
