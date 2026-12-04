import { describe, expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import type { DatabaseContext } from '../testing/DatabaseFixture'
import { withDatabase } from '../testing/DatabaseFixture'
import { currentActor, runAsActor } from './ActorContext'
import { Constraint } from './EntityDefinitions'
import { Action, ADMIN_ROLE_ID, Graph, Security } from './Graph'

const actorA = '00000000-0000-4000-8000-000000000201'
const actorB = '00000000-0000-4000-8000-000000000202'
const actorC = '00000000-0000-4000-8000-000000000203'

const publicActions = {
  [Action.Create]: Security.Public,
  [Action.Delete]: Security.Public,
  [Action.Read]: Security.Public,
  [Action.Update]: Security.Public,
}

const graph = new Graph({
  entities: [
    {
      constraints: [{
        description: 'Blocked identities cannot be deactivated.',
        name: 'activeBlocked',
        type: Constraint.Validation,
        where: "deletedAt = null or label != 'Blocked'",
      }],
      fields: [
        { field: 'id', format: 'UUID' },
        { field: 'label', type: 'String' },
      ],
      name: 'User',
      security: {
        [Action.Delete]: Security.Public,
        [Action.Read]: Security.Public,
      },
    },
    { extends: 'User', fields: [], name: 'MemberUser' },
    {
      fields: [
        { field: 'id', format: 'UUID' },
        { field: 'title', type: 'String' },
      ],
      name: 'Item',
      security: publicActions,
    },
    {
      fields: [
        { field: 'id', format: 'UUID' },
        { field: 'title', type: 'String' },
      ],
      name: 'BaseRecord',
      security: publicActions,
    },
    {
      extends: 'BaseRecord',
      fields: [{ field: 'detail', type: 'String' }],
      name: 'DetailedRecord',
    },
  ],
  relationships: [{
    between: [
      { field: 'user', target: 'User' },
      { field: 'item', target: 'Item' },
    ],
    fields: [{ field: 'role', type: 'String' }],
    name: 'Membership',
  }],
  security: { Membership: publicActions },
})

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
 * Seed the audit fixture actors and identity rows.
 * @param database - Active fixture context.
 */
async function seedAudit(database: DatabaseContext): Promise<void> {
  await database.sql`
    SELECT set_config('actor.id', '', TRUE)
  `
  await database.sql`
    INSERT INTO "Entity" ("id", "name", "entity")
    VALUES
      (${actorA}, 'Actor A', 'MemberUser'),
      (${actorB}, 'Actor B', 'MemberUser'),
      (${actorC}, 'Actor C', 'MemberUser')
  `
  await database.sql`
    INSERT INTO "User" ("id", "label")
    VALUES
      (${actorA}, 'Actor A'),
      (${actorB}, 'Actor B'),
      (${actorC}, 'Actor C')
  `
  await database.sql`
    INSERT INTO "MemberUser" ("id")
    VALUES (${actorA}), (${actorB}), (${actorC})
  `
  await database.sql`
    INSERT INTO "UserRole" ("user.id", "role.id")
    VALUES (${actorC}, ${ADMIN_ROLE_ID})
  `
  const identity = randomUUID()
  await database.sql`
    INSERT INTO "Entity" ("id", "name", "entity")
    VALUES (${identity}, 'test:actor-a', 'ExternalIdentity')
  `
  await database.sql`
    INSERT INTO "ExternalIdentity" ("id", "provider", "subject", "revoked", "user.id")
    VALUES (${identity}, 'test', 'actor-a', FALSE, ${actorA})
  `
}

/** Canonical audit fixture options. */
const auditFixture = { graph, setup: seedAudit }

/**
 * Run work as one actor with matching database actor context.
 * @param database - Active fixture context.
 * @param actor - Actor id, or null for anonymous.
 * @param work - Work to run.
 * @returns The work result.
 */
async function asActor<T>(
  database: DatabaseContext,
  actor: string | null,
  work: () => Promise<T>,
): Promise<T> {
  await database.sql`
    SELECT set_config('actor.id', ${actor ?? ''}, TRUE)
  `
  return runAsActor({ id: actor }, work)
}

/**
 * Read one entity's audit metadata.
 * @param database - Active fixture context.
 * @param id - Entity id.
 * @returns The audit projection.
 */
async function auditRow(database: DatabaseContext, id: string): Promise<AuditRow> {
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
 * @param database - Active fixture context.
 * @param table - Physical table that owns the audit columns.
 * @param column - Column that identifies the row.
 * @param value - Row identifier.
 */
async function ageAudit(
  database: DatabaseContext,
  table: 'Entity' | 'Membership',
  column: 'id' | 'item.id',
  value: string,
): Promise<void> {
  await database.sql.unsafe(
    `UPDATE "${table}" SET "lastUpdatedAt" = '2000-01-01T00:00:00Z' WHERE "${column}" = $1`,
    [value],
  )
}

/**
 * Read one relationship edge's audit metadata.
 * @param database - Active fixture context.
 * @param item - Item endpoint id.
 * @returns The audit projection, or null when the edge is gone.
 */
async function membershipAudit(
  database: DatabaseContext,
  item: string,
): Promise<AuditRow | null> {
  const [row] = await database.sql<AuditRow[]>`
    SELECT
      m."createdAt"::TEXT AS "createdAt",
      m."createdBy.id" AS "createdBy",
      m."lastUpdatedAt"::TEXT AS "lastUpdatedAt",
      m."lastUpdatedBy.id" AS "lastUpdatedBy"
    FROM "Membership" m
    WHERE m."item.id" = ${item}
  `
  return row ?? null
}

describe('Automatic entity audit metadata', () => {
  test('populates creation and last-update metadata through Graph mutations', async () => {
    await withDatabase('audit-graph', actorA, async database => {
      expect(currentActor()?.id).toBe(actorA)
      const created = await database.create('Item', { name: 'First', title: 'First' })
      const initial = await auditRow(database, created.id)

      expect(initial).toEqual({
        createdAt: expect.any(String),
        createdBy: actorA,
        lastUpdatedAt: expect.any(String),
        lastUpdatedBy: actorA,
      })
      expect(initial.lastUpdatedAt).toBe(initial.createdAt)

      await ageAudit(database, 'Entity', 'id', created.id)
      await asActor(database, actorB, () => database.edit(
        'Item',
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
    }, auditFixture)
  })

  test('maintains one root metadata pair for an inherited multi-table edit', async () => {
    await withDatabase('audit-inherited', actorA, async database => {
      const created = await database.create('DetailedRecord', {
        detail: 'first',
        name: 'Detailed',
        title: 'First',
      })
      const initial = await auditRow(database, created.id)

      await ageAudit(database, 'Entity', 'id', created.id)
      await asActor(database, actorB, () => database.edit(
        'DetailedRecord',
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
    }, auditFixture)
  })

  test('leaves unchanged members of a mixed bulk edit untouched', async () => {
    await withDatabase('audit-bulk', actorA, async database => {
      const unchanged = await database.create('Item', { name: 'Same', title: 'Same' })
      const changed = await database.create('Item', { name: 'Other', title: 'Other' })
      await ageAudit(database, 'Entity', 'id', changed.id)
      const before = await Promise.all([
        auditRow(database, unchanged.id),
        auditRow(database, changed.id),
      ])

      expect(await asActor(database, actorB, () => database.edit(
        'Item',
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
    }, auditFixture)
  })

  test('leaves an unchanged upsert edit untouched', async () => {
    await withDatabase('audit-upsert', actorA, async database => {
      const created = await database.create('Item', { name: 'Upsert', title: 'Upsert' })
      const initial = await auditRow(database, created.id)

      expect(await asActor(database, actorB, () => database.upsert(
        'Item',
        'title == \'Upsert\'',
        { title: 'Upsert' },
      ))).toMatchObject({ created: 0, edited: 1 })

      expect(await auditRow(database, created.id)).toEqual(initial)
    }, auditFixture)
  })

  test('maintains relationship edge metadata without touching surrounding entities', async () => {
    await withDatabase('audit-relationship', actorA, async database => {
      const item = await database.create('Item', { name: 'Edge item', title: 'Edge item' })
      const itemAudit = await auditRow(database, item.id)
      await database.create('Membership', { item: item.id, role: 'owner', user: actorA })
      const initial = await membershipAudit(database, item.id)

      expect(initial).toMatchObject({ createdBy: actorA, lastUpdatedBy: actorA })
      expect(await database.sql<{ createdAt: unknown, role: string }[]>`
        SELECT "createdAt"::TEXT AS "createdAt", "role"
        FROM "Membership"
        WHERE "item.id" = ${item.id}
      `).toEqual([{ createdAt: expect.any(String), role: 'owner' }])

      await ageAudit(database, 'Membership', 'item.id', item.id)
      await asActor(database, actorB, () => database.edit(
        'Membership',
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

      await asActor(database, actorB, () => database.edit(
        'Membership',
        { field: 'item', operator: '$eq', value: item.id },
        { role: 'editor' },
      ))
      expect(await membershipAudit(database, item.id)).toEqual(edited)

      expect(await asActor(database, actorB, () => database.edit(
        'Membership',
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

      expect(await asActor(database, actorB, () => database.delete(
        'Membership',
        { field: 'item', operator: '$eq', value: item.id },
      ))).toMatchObject({ deleted: 1 })
      expect(await membershipAudit(database, item.id)).toBeNull()
      expect(await auditRow(database, item.id)).toEqual(itemAudit)
    }, auditFixture)
  })

  test('leaves anonymous actor references null', async () => {
    await withDatabase('audit-anonymous', null, async database => {
      const created = await database.create('Item', { name: 'Anonymous', title: 'Anonymous' })
      const audit = await auditRow(database, created.id)

      expect(audit).toEqual({
        createdAt: expect.any(String),
        createdBy: null,
        lastUpdatedAt: expect.any(String),
        lastUpdatedBy: null,
      })
    }, auditFixture)
  })

  test('rolls audit metadata back with the row change', async () => {
    await withDatabase('audit-rollback', actorA, async database => {
      const created = await database.create('Item', { name: 'Rollback', title: 'Rollback' })
      const before = await auditRow(database, created.id)

      const rollback = new Error('rollback audit')
      await database.sql.savepoint(async () => {
        await database.edit('Item', { field: 'id', operator: '$eq', value: created.id }, {
          title: 'Discarded',
        })
        throw rollback
      }).catch(error => {
        if (error !== rollback) throw error
      })

      expect(await auditRow(database, created.id)).toEqual(before)
    }, auditFixture)
  })

  test('enforces the User identity lifecycle inside the transaction', async () => {
    await withDatabase('audit-user-lifecycle', actorA, async database => {
      const item = await database.create('Item', { name: 'Lifecycle', title: 'Lifecycle' })
      await asActor(database, actorB, () => database.edit(
        'Item',
        { field: 'id', operator: '$eq', value: item.id },
        { title: 'Edited' },
      ))
      const attributed = await auditRow(database, item.id)

      await expect(asActor(database, actorB, () => database.asOwner(owner => owner.tx(
        tx => tx.delete('User', { field: 'id', operator: '$eq', value: actorA }),
      )))).rejects.toThrow('Only the User or an administrator can delete a User')
      await expect(asActor(database, actorC, () => database.delete(
        'User',
        { field: 'id', operator: '$eq', value: actorA },
      ))).rejects.toThrow('explicit owner-scoped transaction')

      expect(await asActor(database, actorA, () => database.asOwner(owner => owner.tx(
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

      expect(await asActor(database, actorC, () => database.asOwner(owner => owner.tx(
        tx => tx.delete('User', { field: 'id', operator: '$eq', value: actorA }),
      )))).toMatchObject({ deleted: 1 })
      expect(await auditRow(database, actorA)).toEqual(softAudit)
      expect(await database.sql<{ deletedAt: string | null }[]>`
        SELECT "deletedAt"::TEXT AS "deletedAt"
        FROM "User"
        WHERE "id" = ${actorA}
      `).toEqual([{ deletedAt: deleted?.deletedAt ?? null }])
      expect(await database.sql<{ id: string | null }[]>`
        SELECT basis.resolve_identity(${database.schema}, ${actorA}) AS "id"
      `).toEqual([{ id: null }])

      const direct = await asActor(database, actorC, () => database.asOwner(owner => owner.tx(
        tx => tx.create('MemberUser', { label: 'Direct', name: 'Direct' }),
      )))
      expect(await asActor(database, actorC, () => database.asOwner(owner => owner.delete(
        'User',
        { field: 'id', operator: '$eq', value: direct.id },
      )))).toMatchObject({ deleted: 1 })

      const blocked = await asActor(database, actorC, () => database.asOwner(owner => owner.tx(
        tx => tx.create('MemberUser', { label: 'Blocked', name: 'Blocked' }),
      )))
      let blockedError: unknown
      try {
        await asActor(database, actorC, () => database.asOwner(owner => owner.tx(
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

      const hard = await asActor(database, actorC, () => database.asOwner(owner => owner.tx(
        tx => tx.create('MemberUser', { label: 'Hard delete', name: 'Hard delete' }),
      )))
      await expect(asActor(database, actorB, () => database.asOwner(owner => owner.tx(
        tx => tx.delete(
          'User',
          { field: 'id', operator: '$eq', value: hard.id },
          { hard: true },
        ),
      )))).rejects.toThrow('Administrator required to hard-delete a User')
      expect(await asActor(database, actorC, () => database.asOwner(owner => owner.tx(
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
    }, auditFixture)
  })

  test('hard-deletes non-User entities', async () => {
    await withDatabase('audit-hard-delete', actorA, async database => {
      const item = await database.create('Item', { name: 'Hard delete', title: 'Hard delete' })
      expect(await database.delete('Item', { field: 'id', operator: '$eq', value: item.id }))
        .toMatchObject({ deleted: 1 })
      expect(await database.sql<{ count: number }[]>`
        SELECT count(*)::INT AS "count"
        FROM "Item"
        WHERE "id" = ${item.id}
      `).toEqual([{ count: 0 }])
    }, auditFixture)
  })

  test('installs no audit trigger or function machinery', async () => {
    await withDatabase('audit-introspection', actorA, async database => {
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
    }, auditFixture)
  })
})
