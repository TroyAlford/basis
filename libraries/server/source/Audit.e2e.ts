import { describe, expect } from 'bun:test'
import { FIXTURE_SCHEMA, fixtureRows } from '../../../testing/e2e/graph'
import { e2e } from '../../testing'
import { preparedE2E } from '../../testing/e2eEnvironment'
import { currentActor, runAsRequestActor } from './ActorContext'
import type { OwnerDatabase } from './Database'

const actorA = fixtureRows.auditActorA
const actorB = fixtureRows.auditActorB
const actorC = fixtureRows.auditActorC

/** One persisted audit projection. */
interface AuditRow {
  /** Creation time. */
  readonly createdAt: string,
  /** Creation actor id. */
  readonly createdBy: string | null,
  /** Last update time. */
  readonly lastUpdatedAt: string,
  /** Last update actor id. */
  readonly lastUpdatedBy: string | null,
}

/**
 * Read one entity's audit metadata.
 * @param database - Active transaction database.
 * @param id - Entity id.
 * @returns The audit projection.
 */
async function auditRow(database: OwnerDatabase, id: string): Promise<AuditRow> {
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
 * Move an audit timestamp into the past so the next mutation must advance it.
 * @param table - Physical table that owns the audit columns.
 * @param column - Column that identifies the row.
 * @param value - Row identifier.
 */
async function ageAudit(
  table: 'Entity' | 'AuditMembership',
  column: 'id' | 'item.id',
  value: string,
): Promise<void> {
  await preparedE2E().database.asOwner(async owner => {
    await owner.sql.unsafe(
      `UPDATE "${table}" SET "lastUpdatedAt" = '2000-01-01T00:00:00Z' WHERE "${column}" = $1`,
      [value],
    )
  })
}

/**
 * Read one relationship edge's audit metadata.
 * @param database - Active transaction database.
 * @param item - Item endpoint id.
 * @returns The audit projection, or null when the edge is gone.
 */
async function membershipAudit(
  database: OwnerDatabase,
  item: string,
): Promise<AuditRow | null> {
  const [row] = await database.sql<AuditRow[]>`
    SELECT
      m."createdAt"::TEXT AS "createdAt",
      m."createdBy.id" AS "createdBy",
      m."lastUpdatedAt"::TEXT AS "lastUpdatedAt",
      m."lastUpdatedBy.id" AS "lastUpdatedBy"
    FROM "AuditMembership" m
    WHERE m."item.id" = ${item}
  `
  return row ?? null
}

describe('Automatic entity audit metadata', () => {
  e2e('populates creation and last-update metadata through Graph mutations', async ({ database }) => {
    expect(currentActor()?.id).toBe(actorA)
    const created = await database.create('AuditItem', { name: 'First', title: 'First' })
    const initial = await auditRow(database, created.id)

    expect(initial).toEqual({
      createdAt: expect.any(String),
      createdBy: actorA,
      lastUpdatedAt: expect.any(String),
      lastUpdatedBy: actorA,
    })
    expect(initial.lastUpdatedAt).toBe(initial.createdAt)

    await ageAudit('Entity', 'id', created.id)
    await runAsRequestActor({ id: actorB }, () => database.edit(
      'AuditItem',
      { field: 'id', operator: '$eq', value: created.id },
      { title: 'Edited' },
    ))

    const edited = await auditRow(database, created.id)
    expect(edited).toEqual({
      createdAt: initial.createdAt,
      createdBy: actorA,
      lastUpdatedAt: expect.any(String),
      lastUpdatedBy: actorB,
    })
    expect(edited.lastUpdatedAt > initial.lastUpdatedAt).toBe(true)
  }, { actor: actorA })

  e2e('maintains one root metadata pair for an inherited multi-table edit', async ({ database }) => {
    const created = await database.create('AuditDetailedRecord', {
      detail: 'first',
      name: 'Detailed',
      title: 'First',
    })
    const initial = await auditRow(database, created.id)

    await ageAudit('Entity', 'id', created.id)
    await runAsRequestActor({ id: actorB }, () => database.edit(
      'AuditDetailedRecord',
      { field: 'id', operator: '$eq', value: created.id },
      { detail: 'second', title: 'Second' },
    ))

    const edited = await auditRow(database, created.id)
    expect(edited).toEqual({
      createdAt: initial.createdAt,
      createdBy: actorA,
      lastUpdatedAt: expect.any(String),
      lastUpdatedBy: actorB,
    })
    expect(edited.lastUpdatedAt > initial.lastUpdatedAt).toBe(true)
  }, { actor: actorA })

  e2e('leaves unchanged members of a mixed bulk edit untouched', async ({ database }) => {
    const unchanged = await database.create('AuditItem', { name: 'Same', title: 'Same' })
    const changed = await database.create('AuditItem', { name: 'Other', title: 'Other' })
    await ageAudit('Entity', 'id', changed.id)
    const before = await Promise.all([
      auditRow(database, unchanged.id),
      auditRow(database, changed.id),
    ])

    expect(await runAsRequestActor({ id: actorB }, () => database.edit(
      'AuditItem',
      { field: 'title', operator: '$in', value: ['Same', 'Other'] },
      { title: 'Same' },
    ))).toMatchObject({ edited: 2 })

    const after = await Promise.all([
      auditRow(database, unchanged.id),
      auditRow(database, changed.id),
    ])
    expect(after[0]).toEqual(before[0])
    expect(after[1]).toEqual({
      createdAt: before[1]?.createdAt,
      createdBy: actorA,
      lastUpdatedAt: expect.any(String),
      lastUpdatedBy: actorB,
    })
    expect(after[1]?.lastUpdatedAt > (before[1]?.lastUpdatedAt ?? '')).toBe(true)
  }, { actor: actorA })

  e2e('leaves an unchanged upsert edit untouched', async ({ database }) => {
    const created = await database.create('AuditItem', { name: 'Upsert', title: 'Upsert' })
    const initial = await auditRow(database, created.id)

    expect(await runAsRequestActor({ id: actorB }, () => database.upsert(
      'AuditItem',
      'title == \'Upsert\'',
      { title: 'Upsert' },
    ))).toMatchObject({ created: 0, edited: 1 })

    expect(await auditRow(database, created.id)).toEqual(initial)
  }, { actor: actorA })

  e2e('maintains relationship edge metadata without touching surrounding entities', async ({ database }) => {
    const item = await database.create('AuditItem', { name: 'Edge item', title: 'Edge item' })
    const itemAudit = await auditRow(database, item.id)
    await database.create('AuditMembership', { item: item.id, role: 'owner', user: actorA })
    const initial = await membershipAudit(database, item.id)

    expect(initial).toMatchObject({ createdBy: actorA, lastUpdatedBy: actorA })
    expect(await database.sql<{ createdAt: unknown, role: string }[]>`
      SELECT "createdAt"::TEXT AS "createdAt", "role"
      FROM "AuditMembership"
      WHERE "item.id" = ${item.id}
    `).toEqual([{ createdAt: expect.any(String), role: 'owner' }])

    await ageAudit('AuditMembership', 'item.id', item.id)
    await runAsRequestActor({ id: actorB }, () => database.edit(
      'AuditMembership',
      { field: 'item', operator: '$eq', value: item.id },
      { role: 'editor' },
    ))
    const edited = await membershipAudit(database, item.id)
    expect(edited).toMatchObject({
      createdAt: initial?.createdAt,
      createdBy: actorA,
      lastUpdatedBy: actorB,
    })
    expect(edited?.lastUpdatedAt > (initial?.lastUpdatedAt ?? '')).toBe(true)
    expect(await auditRow(database, item.id)).toEqual(itemAudit)

    await runAsRequestActor({ id: actorB }, () => database.edit(
      'AuditMembership',
      { field: 'item', operator: '$eq', value: item.id },
      { role: 'editor' },
    ))
    expect(await membershipAudit(database, item.id)).toEqual(edited)

    expect(await runAsRequestActor({ id: actorB }, () => database.edit(
      'AuditMembership',
      { field: 'item', operator: '$eq', value: item.id },
      { user: actorC },
    ))).toMatchObject({
      edited: 1,
      record: { item: item.id, role: 'editor', user: actorC },
    })
    expect(await membershipAudit(database, item.id)).toMatchObject({
      createdAt: edited?.createdAt,
      createdBy: actorA,
      lastUpdatedBy: actorB,
    })
    expect(await auditRow(database, item.id)).toEqual(itemAudit)

    expect(await runAsRequestActor({ id: actorB }, () => database.delete(
      'AuditMembership',
      { field: 'item', operator: '$eq', value: item.id },
    ))).toMatchObject({ deleted: 1 })
    expect(await membershipAudit(database, item.id)).toBeNull()
    expect(await auditRow(database, item.id)).toEqual(itemAudit)
  }, { actor: actorA })

  e2e('leaves anonymous actor references null', async ({ database }) => {
    const created = await database.create('AuditItem', { name: 'Anonymous', title: 'Anonymous' })
    const audit = await auditRow(database, created.id)

    expect(audit).toEqual({
      createdAt: expect.any(String),
      createdBy: null,
      lastUpdatedAt: expect.any(String),
      lastUpdatedBy: null,
    })
  }, {})

  e2e('rolls audit metadata back with the row change', async ({ database }) => {
    const created = await database.create('AuditItem', { name: 'Rollback', title: 'Rollback' })
    const before = await auditRow(database, created.id)

    const rollback = new Error('rollback audit')
    await database.tx(async sql => {
      await sql.edit('AuditItem', { field: 'id', operator: '$eq', value: created.id }, {
        title: 'Discarded',
      })
      throw rollback
    }).catch(error => {
      if (error !== rollback) throw error
    })

    expect(await auditRow(database, created.id)).toEqual(before)
  }, { actor: actorA })

  e2e('enforces the User identity lifecycle inside the transaction', async ({ database }) => {
    const item = await database.create('AuditItem', { name: 'Lifecycle', title: 'Lifecycle' })
    await runAsRequestActor({ id: actorB }, () => database.edit(
      'AuditItem',
      { field: 'id', operator: '$eq', value: item.id },
      { title: 'Edited' },
    ))
    const attributed = await auditRow(database, item.id)

    await expect(runAsRequestActor({ id: actorB }, () => preparedE2E().database.asOwner(owner => owner.tx(
      tx => tx.delete('User', { field: 'id', operator: '$eq', value: actorA }),
    )))).rejects.toThrow('Only the User or an administrator can delete a User')
    await expect(runAsRequestActor({ id: actorC }, () => database.delete(
      'User',
      { field: 'id', operator: '$eq', value: actorA },
    ))).rejects.toThrow('explicit owner-scoped transaction')

    expect(await runAsRequestActor({ id: actorA }, () => preparedE2E().database.asOwner(owner => owner.tx(
      tx => tx.delete('User', { field: 'id', operator: '$eq', value: actorA }),
    )))).toMatchObject({ deleted: 1 })
    const [deleted] = await database.sql<{ deletedAt: string | null }[]>`
      SELECT "deletedAt"::TEXT AS "deletedAt"
      FROM "User"
      WHERE "id" = ${actorA}
    `
    expect(await auditRow(database, item.id)).toEqual(attributed)
    const softAudit = await auditRow(database, actorA)
    expect(softAudit).toMatchObject({ lastUpdatedBy: actorA })
    expect(softAudit.lastUpdatedAt).not.toBeNull()

    expect(await runAsRequestActor({ id: actorC }, () => preparedE2E().database.asOwner(owner => owner.tx(
      tx => tx.delete('User', { field: 'id', operator: '$eq', value: actorA }),
    )))).toMatchObject({ deleted: 1 })
    expect(await auditRow(database, actorA)).toEqual(softAudit)
    expect(await database.sql<{ deletedAt: string | null }[]>`
      SELECT "deletedAt"::TEXT AS "deletedAt"
      FROM "User"
      WHERE "id" = ${actorA}
    `).toEqual([{ deletedAt: deleted?.deletedAt ?? null }])
    expect(await database.sql<{ id: string | null }[]>`
      SELECT basis.resolve_identity(${FIXTURE_SCHEMA}, ${actorA}) AS "id"
    `).toEqual([{ id: null }])

    const direct = await runAsRequestActor({ id: actorC }, () => preparedE2E().database.asOwner(owner => owner.tx(
      tx => tx.create('MemberUser', { email: 'direct@example.com', label: 'Direct', name: 'Direct' }),
    )))
    expect(await runAsRequestActor({ id: actorC }, () => preparedE2E().database.asOwner(owner => owner.delete(
      'User',
      { field: 'id', operator: '$eq', value: direct.id },
    )))).toMatchObject({ deleted: 1 })

    const blocked = await runAsRequestActor({ id: actorC }, () => preparedE2E().database.asOwner(owner => owner.tx(
      tx => tx.create('MemberUser', { email: 'blocked@example.com', label: 'Blocked', name: 'Blocked' }),
    )))
    let blockedError: unknown
    try {
      await runAsRequestActor({ id: actorC }, () => preparedE2E().database.asOwner(owner => owner.tx(
        tx => tx.delete('User', { field: 'id', operator: '$eq', value: blocked.id }),
      )))
    } catch (error) {
      blockedError = error
    }
    expect(blockedError).toMatchObject({ code: 'constraint' })
    expect(await database.sql<{ deletedAt: string | null }[]>`
      SELECT "deletedAt"::TEXT AS "deletedAt"
      FROM "User"
      WHERE "id" = ${blocked.id}
    `).toEqual([{ deletedAt: null }])

    const hard = await runAsRequestActor({ id: actorC }, () => preparedE2E().database.asOwner(owner => owner.tx(
      tx => tx.create('MemberUser', { email: 'hard-delete@example.com', label: 'Hard delete', name: 'Hard delete' }),
    )))
    await expect(runAsRequestActor({ id: actorB }, () => preparedE2E().database.asOwner(owner => owner.tx(
      tx => tx.delete(
        'User',
        { field: 'id', operator: '$eq', value: hard.id },
        { hard: true },
      ),
    )))).rejects.toThrow('Administrator required to hard-delete a User')
    expect(await runAsRequestActor({ id: actorC }, () => preparedE2E().database.asOwner(owner => owner.tx(
      tx => tx.delete(
        'User',
        { field: 'id', operator: '$eq', value: hard.id },
        { hard: true },
      ),
    )))).toMatchObject({ deleted: 1 })
    expect(await database.sql<{ count: number }[]>`
      SELECT COUNT(*)::INT AS "count"
      FROM "User"
      WHERE "id" = ${hard.id}
    `).toEqual([{ count: 0 }])
  }, { actor: actorA })

  e2e('hard-deletes non-User entities', async ({ database }) => {
    const item = await database.create('AuditItem', { name: 'Hard delete', title: 'Hard delete' })
    expect(await database.delete('AuditItem', { field: 'id', operator: '$eq', value: item.id }))
      .toMatchObject({ deleted: 1 })
    expect(await database.sql<{ count: number }[]>`
      SELECT count(*)::INT AS "count"
      FROM "AuditItem"
      WHERE "id" = ${item.id}
    `).toEqual([{ count: 0 }])
  }, { actor: actorA })

  e2e('installs no audit trigger or function machinery', async ({ database }) => {
    expect(await database.sql<{ count: number }[]>`
      SELECT count(*)::INT AS "count"
      FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = current_schema() AND t.tgname LIKE '%audit%'
    `).toEqual([{ count: 0 }])
    expect(await database.sql<{ count: number }[]>`
      SELECT count(*)::INT AS "count"
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = current_schema() AND p.proname LIKE '%audit%'
    `).toEqual([{ count: 0 }])
  }, { actor: actorA })
})
