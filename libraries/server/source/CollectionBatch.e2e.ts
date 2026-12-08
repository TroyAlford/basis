import { expect } from 'bun:test'
import { e2e } from '../../testing'
import { fixtureRows } from '../testing/DatabaseFixture'

interface BatchTask {
  readonly title?: string,
}

interface BatchProject {
  readonly tasks: { readonly items: readonly BatchTask[] },
  readonly title?: string,
}

interface BatchRow {
  readonly projects: { readonly items: readonly BatchProject[] },
}

e2e('returns entity and record collections from one batched projection', async ({ database }) => {
  const rows = await database.query<BatchRow>('Workspace', {
    fields: [
      'id',
      'title',
      'projects{$limit:null}',
      'projects.title',
      'projects.tasks{$limit:null}',
      'projects.tasks.title',
    ],
    where: { id: fixtureRows.visibleWorkspace },
  })

  expect(rows).toHaveLength(1)
  expect(rows[0]?.projects.items.map(item => item.title)).toEqual(['visible'])
  expect(rows[0]?.projects.items[0]?.tasks.items.map(item => item.title)).toEqual(['open'])
}, { actor: fixtureRows.alice })
