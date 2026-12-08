import { expect } from 'bun:test'
import { e2e } from '../../testing'
import { fixtureRows } from '../testing/DatabaseFixture'

interface TaskRow {
  readonly id: string,
  readonly title: string,
}

e2e('keeps member rows visible to the owning actor', async ({ database }) => {
  expect(await database.query<TaskRow>('Task', {
    fields: ['id', 'title'],
    orderBy: 'id',
  })).toEqual([{ id: fixtureRows.openTask, title: 'open' }])
}, { actor: fixtureRows.alice })

e2e('hides member rows from a non-member actor', async ({ database }) => {
  expect(await database.query<TaskRow>('Task', {
    fields: ['id', 'title'],
    orderBy: 'id',
  })).toEqual([])
}, { actor: fixtureRows.bob })
