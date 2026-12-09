import { expect } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { e2e } from '../../testing'
import { preparedE2E } from '../../testing/e2eEnvironment'

const owner = randomUUID()
const outsider = randomUUID()
const workspace = randomUUID()
const document = randomUUID()
const art = randomUUID()

/**
 * Seed the concrete identity fixture as trusted owner.
 * @returns A promise that settles after the seed.
 */
async function seed(): Promise<void> {
  await preparedE2E().database.asOwner(async database => {
    await database.create('ConcreteUser', { id: owner, name: 'Owner' })
    await database.create('ConcreteUser', { id: outsider, name: 'Outsider' })
    await database.create('ConcreteWorkspace', { id: workspace, name: 'Shared' })
    await database.create('ConcreteArt', { id: art, name: 'Private art', owner })
    await database.create('ConcreteDocument', {
      backup: art,
      id: document,
      name: 'Document',
      workspace,
    })
  })
}

e2e('preserves an optional concrete reference when its target is inaccessible', async ({ database }) => {
  await seed()
  expect(await database.query('ConcreteDocument', {
    fields: ['id', 'workspace.name', 'backup.name'],
    where: { id: document },
  })).toEqual([{
    backup: null,
    id: document,
    workspace: { entity: 'ConcreteWorkspace', id: workspace, name: 'Shared' },
  }])
}, { actor: outsider })

e2e('resolves the inherited name and optional target for an authorized reader', async ({ database }) => {
  await seed()
  expect(await database.query('ConcreteDocument', {
    fields: ['id', 'workspace.name', 'backup.name'],
    where: { id: document },
  })).toEqual([{
    backup: { entity: 'ConcreteArt', id: art, name: 'Private art' },
    id: document,
    workspace: { entity: 'ConcreteWorkspace', id: workspace, name: 'Shared' },
  }])
}, { actor: owner })
