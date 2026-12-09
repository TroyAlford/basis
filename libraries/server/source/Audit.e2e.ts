import type { OwnerDatabase } from 'basis/server'
import { Operator } from 'basis/server'
import { e2e } from 'basis/testing'
import { expect } from 'bun:test'
import { fixtureRows } from '../../../testing/e2e/graph'
import { preparedE2E } from '../../testing/e2eEnvironment'
import { runAsRequestActor } from './ActorContext'

const { labels, tickets, users, workspaces } = fixtureRows

const auditLifecycleLabel = '00000000-0000-4000-8000-000000006001'

interface AuditRow {
  readonly createdAt: string,
  readonly createdBy: string | null,
  readonly lastUpdatedAt: string,
  readonly lastUpdatedBy: string | null,
}

/**
 * Read one entity's audit metadata.
 * @param database - Owner transaction capability.
 * @param id - Entity identity.
 * @returns The persisted audit projection.
 */
async function entityAudit(database: OwnerDatabase, id: string): Promise<AuditRow> {
  const [row] = await database.sql<AuditRow[]>`
    SELECT
      e."createdAt"::TEXT AS "createdAt",
      e."createdBy.id" AS "createdBy",
      e."lastUpdatedAt"::TEXT AS "lastUpdatedAt",
      e."lastUpdatedBy.id" AS "lastUpdatedBy"
    FROM "Entity" e
    WHERE e."id" = ${id}
  `
  if (!row) throw new Error(`Audit row ${id} was not found`)
  return row
}

/**
 * Read one relationship edge's audit metadata.
 * @param database - Owner transaction capability.
 * @param workspace - Workspace identity.
 * @param user - User identity.
 * @returns The persisted audit projection, or null when the edge is absent.
 */
async function membershipAudit(
  database: OwnerDatabase,
  workspace: string,
  user: string,
): Promise<AuditRow | null> {
  const [row] = await database.sql<AuditRow[]>`
    SELECT
      m."createdAt"::TEXT AS "createdAt",
      m."createdBy.id" AS "createdBy",
      m."lastUpdatedAt"::TEXT AS "lastUpdatedAt",
      m."lastUpdatedBy.id" AS "lastUpdatedBy"
    FROM "WorkspaceMembership" m
    WHERE m."workspace.id" = ${workspace} AND m."user.id" = ${user}
  `
  return row ?? null
}

e2e('attributes HTTP creation and direct modification to the acting users', async ({ database, server }) => {
  const response = await server.request('/api/e2e/labels', {
    body: JSON.stringify({ code: 'audit-created' }),
    headers: { 'content-type': 'application/json', 'x-actor': users.alice },
    method: 'POST',
  })
  expect(response.status).toBe(200)
  const created = await response.json() as { id: string }

  const initial = await preparedE2E().database.asOwner(owner => entityAudit(owner, created.id))
  expect(initial).toEqual({
    createdAt: expect.any(String),
    createdBy: users.alice,
    lastUpdatedAt: expect.any(String),
    lastUpdatedBy: users.alice,
  })

  expect(await database.edit('Label', { id: created.id }, {
    color: '#123456',
  })).toMatchObject({ edited: 1 })

  const edited = await preparedE2E().database.asOwner(owner => entityAudit(owner, created.id))
  expect(edited).toEqual({
    createdAt: initial.createdAt,
    createdBy: users.alice,
    lastUpdatedAt: expect.any(String),
    lastUpdatedBy: users.bob,
  })
}, { actor: users.bob })

e2e('maintains one root audit pair through an inherited polymorphic edit', async ({ database }) => {
  const before = await preparedE2E().database.asOwner(owner => entityAudit(owner, tickets.api))
  expect(before.createdBy).toBeNull()
  expect(before.lastUpdatedBy).toBeNull()

  expect(await database.edit('WorkItem', { id: tickets.api }, {
    title: 'Audit inherited',
  })).toMatchObject({ edited: 1 })

  const after = await preparedE2E().database.asOwner(owner => entityAudit(owner, tickets.api))
  expect(after).toEqual({
    createdAt: before.createdAt,
    createdBy: null,
    lastUpdatedAt: expect.any(String),
    lastUpdatedBy: users.alice,
  })
  expect(after.lastUpdatedAt).not.toBe(before.lastUpdatedAt)
}, { actor: users.alice })

e2e('leaves unchanged bulk members and no-op upserts untouched', async ({ database }) => {
  const beforeApi = await preparedE2E().database.asOwner(owner => entityAudit(owner, tickets.api))
  const beforeUi = await preparedE2E().database.asOwner(owner => entityAudit(owner, tickets.ui))

  expect(await database.edit('Ticket', {
    field: 'title',
    operator: Operator.Comparison.In,
    value: ['API', 'UI'],
  }, { title: 'API' })).toMatchObject({ edited: 2 })

  expect(await database.query<{ id: string, title: string }>('Ticket', {
    fields: ['id', 'title'],
    orderBy: 'rank',
    where: {
      field: 'id',
      operator: Operator.Comparison.In,
      value: [tickets.api, tickets.ui],
    },
  })).toEqual([
    { id: tickets.api, title: 'API' },
    { id: tickets.ui, title: 'API' },
  ])
  expect(await preparedE2E().database.asOwner(owner => entityAudit(owner, tickets.api)))
    .toEqual(beforeApi)

  const afterBulkUi = await preparedE2E().database.asOwner(owner => entityAudit(owner, tickets.ui))
  expect(afterBulkUi).toEqual({
    createdAt: beforeUi.createdAt,
    createdBy: null,
    lastUpdatedAt: expect.any(String),
    lastUpdatedBy: users.ada,
  })

  expect(await database.upsert('Ticket', { id: tickets.ui }, {
    title: 'API',
  })).toMatchObject({
    created: 0,
    edited: 1,
    record: { id: tickets.ui, title: 'API' },
  })
  expect(await preparedE2E().database.asOwner(owner => entityAudit(owner, tickets.ui)))
    .toEqual(afterBulkUi)
}, { actor: users.ada })

e2e('maintains relationship edge audit without touching the surrounding entity', async ({ database }) => {
  const beforeWorkspace = await preparedE2E().database.asOwner(
    owner => entityAudit(owner, workspaces.atlas),
  )

  expect(await database.create('WorkspaceMembership', {
    role: 'Viewer',
    user: users.eve,
    workspace: workspaces.atlas,
  })).toMatchObject({
    role: 'Viewer',
    user: users.eve,
    workspace: workspaces.atlas,
  })

  const created = await preparedE2E().database.asOwner(
    owner => membershipAudit(owner, workspaces.atlas, users.eve),
  )
  expect(created).toEqual({
    createdAt: expect.any(String),
    createdBy: users.alice,
    lastUpdatedAt: expect.any(String),
    lastUpdatedBy: users.alice,
  })

  const identity = {
    filters: [
      { field: 'workspace', operator: Operator.Comparison.Equal, value: workspaces.atlas },
      { field: 'user', operator: Operator.Comparison.Equal, value: users.eve },
    ],
    operator: Operator.Logical.And,
  }
  expect(await runAsRequestActor({ id: users.ada }, () => database.edit(
    'WorkspaceMembership',
    identity,
    { role: 'Editor' },
  ))).toMatchObject({ edited: 1 })

  const edited = await preparedE2E().database.asOwner(
    owner => membershipAudit(owner, workspaces.atlas, users.eve),
  )
  expect(edited).toEqual({
    createdAt: created?.createdAt,
    createdBy: users.alice,
    lastUpdatedAt: expect.any(String),
    lastUpdatedBy: users.ada,
  })
  expect(await preparedE2E().database.asOwner(async owner => ({
    audit: await entityAudit(owner, workspaces.atlas),
    role: await owner.sql<{ role: string }[]>`
      SELECT "role"
      FROM "WorkspaceMembership"
      WHERE "workspace.id" = ${workspaces.atlas} AND "user.id" = ${users.eve}
    `,
  }))).toEqual({
    audit: beforeWorkspace,
    role: [{ role: 'Editor' }],
  })
}, { actor: users.alice })

e2e('leaves audit metadata unchanged after denied and failed mutations', async ({ database }) => {
  const beforeUi = await preparedE2E().database.asOwner(owner => entityAudit(owner, tickets.ui))
  expect(await database.edit('Ticket', { id: tickets.ui }, {
    title: 'Denied audit',
  })).toEqual({ edited: 0 })
  expect(await preparedE2E().database.asOwner(owner => entityAudit(owner, tickets.ui)))
    .toEqual(beforeUi)

  const beforeApi = await preparedE2E().database.asOwner(owner => entityAudit(owner, tickets.api))
  await expect(database.tx(async sql => {
    await sql.edit('Ticket', { id: tickets.api }, { status: 'Closed' })
  })).rejects.toMatchObject({ code: 'constraint' })
  expect(await preparedE2E().database.asOwner(owner => entityAudit(owner, tickets.api)))
    .toEqual(beforeApi)
}, { actor: users.alice })

e2e('rolls audit metadata back with the discarded row change', async ({ database }) => {
  const before = await preparedE2E().database.asOwner(owner => entityAudit(owner, tickets.api))
  const rollback = new Error('discarded audit')
  await expect(database.tx(async sql => {
    await sql.edit('Ticket', { id: tickets.api }, { title: 'Discarded audit' })
    throw rollback
  })).rejects.toBe(rollback)
  expect(await preparedE2E().database.asOwner(owner => entityAudit(owner, tickets.api)))
    .toEqual(before)
  expect(await database.query('Ticket', {
    fields: ['title'],
    where: { id: tickets.api },
  })).toEqual([{ title: 'API' }])
}, { actor: users.alice })

e2e('soft-deletes a User through the base target and revokes identity resolution', async ({ database }) => {
  expect(await database.create('Label', {
    code: 'audit-lifecycle',
    id: auditLifecycleLabel,
    name: 'Audit lifecycle',
  })).toMatchObject({ id: auditLifecycleLabel })
  const labelAudit = await preparedE2E().database.asOwner(
    owner => entityAudit(owner, auditLifecycleLabel),
  )
  expect(labelAudit).toEqual({
    createdAt: expect.any(String),
    createdBy: users.disposable,
    lastUpdatedAt: expect.any(String),
    lastUpdatedBy: users.disposable,
  })

  expect(await preparedE2E().database.asOwner(owner => owner.sql<{ id: string | null }[]>`
    SELECT basis.resolve_identity(${preparedE2E().graph.schema}, ${users.disposable}) AS "id"
  `)).toEqual([{ id: users.disposable }])

  await expect(database.delete('User', {
    field: 'id',
    operator: Operator.Comparison.Equal,
    value: users.disposable,
  })).rejects.toThrow(/explicit owner-scoped transaction/u)
  await expect(preparedE2E().database.asOwner(async owner => await owner.tx(async tx => await tx.delete(
    'User',
    { field: 'id', operator: Operator.Comparison.Equal, value: users.eve },
  )))).rejects.toThrow(/Only the User or an administrator/u)
  await expect(preparedE2E().database.asOwner(async owner => await owner.tx(async tx => await tx.delete(
    'User',
    { field: 'id', operator: Operator.Comparison.Equal, value: users.disposable },
    { hard: true },
  )))).rejects.toThrow(/Administrator required to hard-delete a User/u)
  const deniedState = await preparedE2E().database.asOwner(async owner => ({
    audit: await entityAudit(owner, users.disposable),
    deleted: await owner.sql<{ deletedAt: string | null }[]>`
      SELECT "deletedAt"::TEXT AS "deletedAt"
      FROM "User"
      WHERE "id" = ${users.disposable}
    `,
    eve: await owner.sql<{ deletedAt: string | null }[]>`
      SELECT "deletedAt"::TEXT AS "deletedAt"
      FROM "User"
      WHERE "id" = ${users.eve}
    `,
    resolved: await owner.sql<{ id: string | null }[]>`
      SELECT basis.resolve_identity(${preparedE2E().graph.schema}, ${users.disposable}) AS "id"
    `,
  }))
  expect(deniedState.deleted).toEqual([{ deletedAt: null }])
  expect(deniedState.eve).toEqual([{ deletedAt: null }])
  expect(deniedState.resolved).toEqual([{ id: users.disposable }])

  expect(await preparedE2E().database.asOwner(async owner => await owner.tx(async tx => await tx.delete('User', {
    field: 'id',
    operator: Operator.Comparison.Equal,
    value: users.disposable,
  })))).toEqual({ deleted: 1 })

  const ownerState = await preparedE2E().database.asOwner(async owner => ({
    deleted: await owner.sql<{ deletedAt: string | null }[]>`
      SELECT "deletedAt"::TEXT AS "deletedAt"
      FROM "User"
      WHERE "id" = ${users.disposable}
    `,
    resolved: await owner.sql<{ id: string | null }[]>`
      SELECT basis.resolve_identity(${preparedE2E().graph.schema}, ${users.disposable}) AS "id"
    `,
  }))
  expect(ownerState.deleted).toEqual([{ deletedAt: expect.any(String) }])
  expect(ownerState.resolved).toEqual([{ id: null }])

  const deletedAudit = await preparedE2E().database.asOwner(
    owner => entityAudit(owner, users.disposable),
  )
  expect(deletedAudit.createdBy).toBeNull()
  expect(deletedAudit.lastUpdatedBy).toBe(users.disposable)

  expect(await preparedE2E().database.asOwner(async owner => await owner.tx(async tx => await tx.delete('User', {
    field: 'id',
    operator: Operator.Comparison.Equal,
    value: users.disposable,
  })))).toEqual({ deleted: 1 })
  const repeated = await preparedE2E().database.asOwner(async owner => ({
    audit: await entityAudit(owner, users.disposable),
    deleted: await owner.sql<{ deletedAt: string | null }[]>`
      SELECT "deletedAt"::TEXT AS "deletedAt"
      FROM "User"
      WHERE "id" = ${users.disposable}
    `,
  }))
  expect(repeated).toEqual({
    audit: deletedAudit,
    deleted: ownerState.deleted,
  })
  expect(await preparedE2E().database.asOwner(
    owner => entityAudit(owner, auditLifecycleLabel),
  )).toEqual(labelAudit)
}, { actor: users.disposable })

e2e('rejects deletion of the seeded Blocked user without an audit change', async () => {
  const before = await preparedE2E().database.asOwner(owner => entityAudit(owner, users.blocked))
  await expect(preparedE2E().database.asOwner(async owner => await owner.tx(async tx => await tx.delete('User', {
    field: 'id',
    operator: Operator.Comparison.Equal,
    value: users.blocked,
  })))).rejects.toMatchObject({ code: 'constraint' })

  const state = await preparedE2E().database.asOwner(async owner => ({
    audit: await entityAudit(owner, users.blocked),
    deleted: await owner.sql<{ deletedAt: string | null }[]>`
      SELECT "deletedAt"::TEXT AS "deletedAt"
      FROM "User"
      WHERE "id" = ${users.blocked}
    `,
  }))
  expect(state.deleted).toEqual([{ deletedAt: null }])
  expect(state.audit).toEqual(before)
}, { actor: users.ada })

e2e('hard-deletes a seeded unused non-User entity without an audit row', async ({ database }) => {
  expect(await database.delete('Label', { id: labels.unused })).toEqual({ deleted: 1 })
  expect(await preparedE2E().database.asOwner(async owner => owner.sql<{ count: number }[]>`
    SELECT COUNT(*)::INT AS "count"
    FROM "Entity"
    WHERE "id" = ${labels.unused}
  `)).toEqual([{ count: 0 }])
}, { actor: users.ada })
