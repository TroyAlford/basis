import { describe, expect, test } from 'bun:test'
import { fixtureGraph, fixtureRows, withDatabase } from '../testing/DatabaseFixture'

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

  test('enforces explicit actor presence on the shared authorization fixture', async () => {
    const noteRows = [{ id: fixtureRows.linkedNote }, { id: fixtureRows.memberNote }]
    const verify = async (actor: string | null, label: string, expected: {
      anonymousNotes: { id: string }[],
      links: { note: string }[],
      notes: { id: string }[],
    }) => withDatabase(label, actor, async database => {
      expect(await database.query<{ id: string }>(
        'MemberNote',
        { fields: ['id'], orderBy: 'id' },
      )).toEqual(expected.notes)
      expect(await database.query<{ id: string }>(
        'AnonymousNote',
        { fields: ['id'] },
      )).toEqual(expected.anonymousNotes)
      expect(await database.sql<{ note: string }[]>`
        SELECT "note.id" AS "note"
        FROM "ActorLink"
      `).toEqual(expected.links)
    })

    await verify(fixtureRows.alice, 'authorization-actor-alice', {
      anonymousNotes: [],
      links: [{ note: fixtureRows.memberNote }],
      notes: noteRows,
    })
    await verify(fixtureRows.bob, 'authorization-actor-bob', {
      anonymousNotes: [],
      links: [{ note: fixtureRows.memberNote }],
      notes: noteRows,
    })
    await verify(null, 'authorization-actor-anonymous', {
      anonymousNotes: [{ id: fixtureRows.anonymousNote }],
      links: [],
      notes: [],
    })
  })

  test('resolves nested and composed policy paths on the shared authorization fixture', async () => {
    const verify = (actor: string | null, label: string, expected: {
      tasks: { id: string }[],
      workspaces: { id: string }[],
    }) => withDatabase(label, actor, async database => {
      expect(await database.query<{ id: string }>(
        'Workspace',
        { fields: ['id'] },
      )).toEqual(expected.workspaces)
      expect(await database.query<{ id: string }>(
        'Task',
        { fields: ['id'] },
      )).toEqual(expected.tasks)
    })

    await verify(fixtureRows.alice, 'authorization-nested-alice', {
      tasks: [{ id: fixtureRows.openTask }],
      workspaces: [{ id: fixtureRows.visibleWorkspace }],
    })
    await verify(null, 'authorization-nested-anonymous', {
      tasks: [],
      workspaces: [],
    })
  })
})
