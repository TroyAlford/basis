import { describe, expect } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { fixtureRows } from '../../../testing/e2e/graph'
import { e2e } from '../../testing'
import { runAsRequestActor } from './ActorContext'
import type { OwnerDatabase } from './Database'
import { MutationError } from './Mutation'

const rows = fixtureRows

/**
 * Build one Resource create payload for a workspace.
 * @param workspace - Workspace reference identity.
 * @param name - Entity display name.
 * @returns The mutation values.
 */
function resource(workspace: string, name: string) {
  return { name, title: name, workspace }
}

describe('resource-scoped create authorization', () => {
  e2e('allows an Owner create', async ({ database }) => {
    expect(await database.create('Resource', resource(rows.visibleWorkspace, 'Owner resource')))
      .toMatchObject({ id: expect.any(String) })
  }, { actor: rows.alice })

  e2e('allows an Editor create', async ({ database }) => {
    expect(await database.create('Resource', resource(rows.editorWorkspace, 'Editor resource')))
      .toMatchObject({ id: expect.any(String) })
  }, { actor: rows.alice })

  e2e('denies a Viewer create', async ({ database }) => {
    const failure = await database.create('Resource', resource(rows.viewerWorkspace, 'Viewer resource'))
      .catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(MutationError)
    expect((failure as MutationError).code).toBe('authorization')
  }, { actor: rows.alice })

  e2e('denies a cross-workspace create', async ({ database }) => {
    const failure = await database.create('Resource', resource(rows.hiddenWorkspace, 'Hidden resource'))
      .catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(MutationError)
    expect((failure as MutationError).code).toBe('authorization')
  }, { actor: rows.alice })

  e2e('keeps membership lookup privileged while membership READ is denied', async ({ database }) => {
    expect(await database.sql<{ role: string }[]>`
      SELECT "role"
      FROM "WorkspaceMembership"
    `).toEqual([])
    expect(await database.create('Resource', resource(rows.visibleWorkspace, 'Hidden membership')))
      .toMatchObject({ id: expect.any(String) })
  }, { actor: rows.alice })

  e2e('denies a separate restricted actor from attaching a descendant-only row', async ({ database }) => {
    const created = await database.create('CreateLeaf', {
      name: 'Valid parent chain',
      title: 'Valid parent chain',
      workspace: rows.visibleWorkspace,
    })
    const parent = created.id
    expect(parent).toBeDefined()
    await runAsRequestActor({ id: rows.bob }, async () => {
      await expect(database.tx(async sql => {
        await sql`
          INSERT INTO "CreateSibling" ("id")
          VALUES (${parent})
        `
      })).rejects.toThrow(/row-level security policy/)
    })
  }, { actor: rows.alice })

  e2e('allows array-valued create predicates from valid proposed values', async ({ database }) => {
    expect(await database.create('ArrayResource', {
      name: 'Valid array',
      scores: [2, 3],
    })).toMatchObject({ id: expect.any(String) })
  }, { actor: rows.alice })

  e2e('denies array-valued create predicates from invalid proposed values', async ({ database }) => {
    const failure = await database.create('ArrayResource', {
      name: 'Invalid array',
      scores: [1],
    }).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(MutationError)
    expect((failure as MutationError).code).toBe('authorization')
  }, { actor: rows.alice })

  e2e('allows an Owner MTI insert chain', async ({ database }) => {
    expect(await database.create('CreateLeaf', {
      name: 'Owner MTI',
      title: 'Owner MTI',
      workspace: rows.visibleWorkspace,
    })).toMatchObject({ id: expect.any(String) })
  }, { actor: rows.alice })

  e2e('denies an invalid MTI insert chain', async ({ database }) => {
    const failure = await database.create('CreateLeaf', {
      name: 'Invalid MTI',
      title: 'Invalid MTI',
      workspace: rows.viewerWorkspace,
    }).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(MutationError)
    expect((failure as MutationError).code).toBe('authorization')
  }, { actor: rows.alice })

  /**
   * Insert one Resource through direct SQL.
   * @param database - Active transaction database.
   * @param id - Resource identity.
   * @param workspace - Workspace reference.
   */
  const insert = async (database: OwnerDatabase, id: string, workspace: string): Promise<void> => {
    await database.sql`
      INSERT INTO "Entity" ("id", "name", "entity")
      VALUES (${id}, ${`Direct ${id}`}, 'Resource')
    `
    await database.sql`
      INSERT INTO "Resource" ("id", "title", "workspace.id")
      VALUES (${id}, ${`Direct ${id}`}, ${workspace})
    `
  }

  e2e('enforces the create rule for restricted direct SQL as an Owner', async ({ database }) => {
    await insert(database, randomUUID(), rows.visibleWorkspace)
  }, { actor: rows.alice })

  e2e('enforces the create rule for restricted direct SQL as a Viewer', async ({ database }) => {
    await expect(insert(database, randomUUID(), rows.viewerWorkspace))
      .rejects.toThrow(/row-level security policy/)
  }, { actor: rows.alice })
})
