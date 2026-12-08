import { expect } from 'bun:test'
import { fixtureRows } from '../../../testing/e2e/graph'
import { e2e } from '../../testing'

interface BatchItem {
  readonly id: string,
  readonly label?: string,
}

interface BatchCollection {
  readonly items: readonly BatchItem[],
}

e2e('keeps owner and denied child rows isolated', async ({ database }) => {
  const rows = await database.query<{ id: string, members: BatchCollection }>('OwnedBatchGroup', {
    fields: ['id', 'members{$limit:null}', 'members.label'],
    orderBy: 'id',
  })
  expect(rows.map(row => row.id)).toEqual([fixtureRows.ownedGroupA])
  expect(rows[0]?.members.items.map(item => item.label)).toEqual(['Owned member A'])
}, { actor: fixtureRows.alice })

e2e('keeps editor and denied cross-owner rows isolated', async ({ database }) => {
  const rows = await database.query<{ id: string, members: BatchCollection }>('OwnedBatchGroup', {
    fields: ['id', 'members{$limit:null}', 'members.label'],
    orderBy: 'id',
  })
  expect(rows.map(row => row.id)).toEqual([fixtureRows.ownedGroupB])
  expect(rows[0]?.members.items.map(item => item.label)).toEqual(['Owned member B'])
}, { actor: fixtureRows.bob })
