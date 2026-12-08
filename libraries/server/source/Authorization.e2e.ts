import { describe, expect, test } from 'bun:test'
import { fixtureGraph, fixtureRows } from '../../../testing/e2e/graph'
import { e2e } from '../../testing'
import type { OwnerDatabase } from './Database'

describe('Authorization RLS', () => {
  test('emits the canonical relationship, collection, and role policies', () => {
    const schema = fixtureGraph.physicalSchema('basis_app', true)
    const hasPolicy = (table: string, command: string) => (
      schema.policies.some(candidate => candidate.table === table && candidate.command === command)
    )
    const generated = [
      ...schema.policies.map(candidate => candidate.sql),
      ...schema.functions.map(candidate => candidate.sql),
    ].join('\n')

    expect(hasPolicy('Workspace', 'SELECT')).toBe(true)
    expect(hasPolicy('Task', 'SELECT')).toBe(true)
    expect(hasPolicy('Resource', 'INSERT')).toBe(true)
    expect(hasPolicy('GuardedWorkspace', 'UPDATE')).toBe(true)
    expect(hasPolicy('WorkspaceMembership', 'SELECT')).toBe(true)
    expect(hasPolicy('CreateLeaf', 'INSERT')).toBe(true)
    expect(hasPolicy('CreateSibling', 'INSERT')).toBe(true)
    expect(generated).toContain('projects')
    expect(generated).toContain('WorkspaceMembership')
    expect(generated).toContain('current_setting')
    expect(generated).toContain('basis.has_role')
  })

  const verifyActor = async (
    database: OwnerDatabase,
    expected: {
      anonymousNotes: { id: string }[],
      links: { note: string }[],
      notes: { id: string }[],
    },
  ): Promise<void> => {
    const noteRows = [{ id: fixtureRows.linkedNote }, { id: fixtureRows.memberNote }]
    expect(await database.query<{ id: string }>(
      'MemberNote',
      { fields: ['id'], orderBy: 'id' },
    )).toEqual(expected.notes.length === 0 ? [] : noteRows)
    expect(await database.query<{ id: string }>(
      'AnonymousNote',
      { fields: ['id'] },
    )).toEqual(expected.anonymousNotes)
    expect(await database.sql<{ note: string }[]>`
      SELECT "note.id" AS "note"
      FROM "ActorLink"
    `).toEqual(expected.links)
  }

  e2e('enforces explicit actor presence for Alice', async ({ database }) => {
    await verifyActor(database, {
      anonymousNotes: [],
      links: [{ note: fixtureRows.memberNote }],
      notes: [{ id: fixtureRows.linkedNote }, { id: fixtureRows.memberNote }],
    })
  }, { actor: fixtureRows.alice })

  e2e('enforces explicit actor presence for Bob', async ({ database }) => {
    await verifyActor(database, {
      anonymousNotes: [],
      links: [{ note: fixtureRows.memberNote }],
      notes: [{ id: fixtureRows.linkedNote }, { id: fixtureRows.memberNote }],
    })
  }, { actor: fixtureRows.bob })

  e2e('enforces explicit actor presence for anonymous requests', async ({ database }) => {
    await verifyActor(database, {
      anonymousNotes: [{ id: fixtureRows.anonymousNote }],
      links: [],
      notes: [],
    })
  })

  const verifyNested = async (
    database: OwnerDatabase,
    expected: { tasks: { id: string }[], workspaces: { id: string }[] },
  ): Promise<void> => {
    expect(await database.query<{ id: string }>(
      'Workspace',
      { fields: ['id'] },
    )).toEqual(expected.workspaces)
    expect(await database.query<{ id: string }>(
      'Task',
      { fields: ['id'] },
    )).toEqual(expected.tasks)
  }

  e2e('resolves nested policy paths for Alice', async ({ database }) => {
    await verifyNested(database, {
      tasks: [{ id: fixtureRows.openTask }],
      workspaces: [{ id: fixtureRows.visibleWorkspace }],
    })
  }, { actor: fixtureRows.alice })

  e2e('resolves no nested policy paths for anonymous requests', async ({ database }) => {
    await verifyNested(database, { tasks: [], workspaces: [] })
  })
})
