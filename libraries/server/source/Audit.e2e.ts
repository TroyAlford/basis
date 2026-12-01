import { describe, expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import type { DatabaseContext } from '../testing/DatabaseFixture'
import { withDatabase } from '../testing/DatabaseFixture'
import { currentActor, runAsActor } from './ActorContext'
import { Action, ADMIN_ROLE_ID, Graph, Security } from './Graph'
import { installBasis } from './Schema'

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
      fields: [
        { field: 'id', format: 'UUID' },
        { field: 'label', type: 'String' },
      ],
      name: 'User',
      security: {
        [Action.Read]: Security.Public,
        [Action.Update]: [
          { role: 'admin' },
          { where: 'id = $me' },
        ],
      },
    },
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
 * Run one audit proof with three seeded actors.
 * @param label - Fixture acquisition label.
 * @param actor - Initial verified actor id.
 * @param callback - Work to run as the restricted app role.
 * @returns The callback result.
 */
function withAuditDatabase<T>(
  label: string,
  actor: string | null,
  callback: (database: DatabaseContext) => Promise<T>,
): Promise<T> {
  return withDatabase(label, actor, callback, {
    graph,
    setup: async database => {
      await database.sql`
        SELECT set_config('actor.id', '', TRUE)
      `
      await database.sql`
        INSERT INTO "Entity" ("id", "name", "entity")
        VALUES
          (${actorA}, 'Actor A', 'User'),
          (${actorB}, 'Actor B', 'User'),
          (${actorC}, 'Actor C', 'User')
      `
      await database.sql`
        INSERT INTO "User" ("id", "label")
        VALUES
          (${actorA}, 'Actor A'),
          (${actorB}, 'Actor B'),
          (${actorC}, 'Actor C')
      `
      await database.sql`
        INSERT INTO "UserRole" ("user.id", "role.id")
        VALUES (${actorC}, ${ADMIN_ROLE_ID})
      `
      const identities = [randomUUID(), randomUUID(), randomUUID()]
      await database.sql`
        INSERT INTO "Entity" ("id", "name", "entity")
        VALUES
          (${identities[0]}, 'test:actor-a', 'ExternalIdentity'),
          (${identities[1]}, 'test:actor-b', 'ExternalIdentity'),
          (${identities[2]}, 'test:actor-c', 'ExternalIdentity')
      `
      await database.sql`
        INSERT INTO "ExternalIdentity" ("id", "provider", "subject", "revoked", "user.id")
        VALUES
          (${identities[0]}, 'test', 'actor-a', FALSE, ${actorA}),
          (${identities[1]}, 'test', 'actor-b', FALSE, ${actorB}),
          (${identities[2]}, 'test', 'actor-c', FALSE, ${actorC})
      `
    },
  })
}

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
 * Resolve one actor's identity and administrator role.
 * @param database - Active fixture context.
 * @param actor - Candidate actor id.
 * @returns The resolved identity and role result.
 */
async function identity(
  database: DatabaseContext,
  actor: string,
): Promise<{ readonly admin: boolean, readonly id: string | null } | undefined> {
  await database.sql`
    SELECT set_config('actor.id', ${actor}, TRUE)
  `
  const [row] = await database.sql<{ admin: boolean, id: string | null }[]>`
    SELECT
      basis.resolve_identity(${database.schema}, ${actor}) AS "id",
      basis.has_role(${database.schema}, ${ADMIN_ROLE_ID}) AS "admin"
  `
  return row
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
    await withAuditDatabase('audit-graph', actorA, async database => {
      expect(currentActor()?.id).toBe(actorA)
      const created = await database.create('Item', { name: 'First', title: 'First' })
      const initial = await auditRow(database, created.id)

      expect(initial.createdBy).toBe(actorA)
      expect(initial.lastUpdatedAt).toBe(initial.createdAt)
      expect(initial.lastUpdatedBy).toBe(actorA)

      await Bun.sleep(5)
      await asActor(database, actorB, () => database.edit(
        'Item',
        { field: 'id', operator: '$eq', value: created.id },
        { title: 'Edited' },
      ))

      const edited = await auditRow(database, created.id)
      expect(edited.createdAt).toBe(initial.createdAt)
      expect(edited.createdBy).toBe(actorA)
      expect(edited.lastUpdatedAt > initial.lastUpdatedAt).toBe(true)
      expect(edited.lastUpdatedBy).toBe(actorB)
    })
  })

  test('maintains one root metadata pair for an inherited multi-table edit', async () => {
    await withAuditDatabase('audit-inherited', actorA, async database => {
      const created = await database.create('DetailedRecord', {
        detail: 'first',
        name: 'Detailed',
        title: 'First',
      })
      const initial = await auditRow(database, created.id)

      await Bun.sleep(5)
      await asActor(database, actorB, () => database.edit(
        'DetailedRecord',
        { field: 'id', operator: '$eq', value: created.id },
        { detail: 'second', title: 'Second' },
      ))

      const edited = await auditRow(database, created.id)
      expect(edited.createdAt).toBe(initial.createdAt)
      expect(edited.createdBy).toBe(actorA)
      expect(edited.lastUpdatedAt > initial.lastUpdatedAt).toBe(true)
      expect(edited.lastUpdatedBy).toBe(actorB)
    })
  })

  test('leaves unchanged members of a mixed bulk edit untouched', async () => {
    await withAuditDatabase('audit-bulk', actorA, async database => {
      const unchanged = await database.create('Item', { name: 'Same', title: 'Same' })
      const changed = await database.create('Item', { name: 'Other', title: 'Other' })
      const before = await Promise.all([
        auditRow(database, unchanged.id),
        auditRow(database, changed.id),
      ])

      await Bun.sleep(5)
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
      expect(after[1]?.createdAt).toBe(before[1]?.createdAt)
      expect(after[1]?.lastUpdatedAt > (before[1]?.lastUpdatedAt ?? '')).toBe(true)
      expect(after[1]?.lastUpdatedBy).toBe(actorB)
    })
  })

  test('leaves an unchanged upsert edit untouched', async () => {
    await withAuditDatabase('audit-upsert', actorA, async database => {
      const created = await database.create('Item', { name: 'Upsert', title: 'Upsert' })
      const initial = await auditRow(database, created.id)

      await Bun.sleep(5)
      expect(await asActor(database, actorB, () => database.upsert(
        'Item',
        'title == \'Upsert\'',
        { title: 'Upsert' },
      ))).toMatchObject({ created: 0, edited: 1 })

      expect(await auditRow(database, created.id)).toEqual(initial)
    })
  })

  test('maintains relationship edge metadata without touching surrounding entities', async () => {
    await withAuditDatabase('audit-relationship', actorA, async database => {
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

      await Bun.sleep(5)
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

      await Bun.sleep(5)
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
    })
  })

  test('leaves anonymous actor references null', async () => {
    await withAuditDatabase('audit-anonymous', null, async database => {
      const created = await database.create('Item', { name: 'Anonymous', title: 'Anonymous' })
      const audit = await auditRow(database, created.id)

      expect(audit.createdAt).not.toBe('')
      expect(audit.createdBy).toBeNull()
      expect(audit.lastUpdatedBy).toBeNull()
    })
  })

  test('rolls audit metadata back with the row change', async () => {
    await withAuditDatabase('audit-rollback', actorA, async database => {
      const created = await database.create('Item', { name: 'Rollback', title: 'Rollback' })
      const before = await auditRow(database, created.id)

      await Bun.sleep(5)
      await database.sql.unsafe('SAVEPOINT audit_rollback')
      try {
        await database.edit('Item', { field: 'id', operator: '$eq', value: created.id }, {
          title: 'Discarded',
        })
      } finally {
        await database.sql.unsafe('ROLLBACK TO SAVEPOINT audit_rollback')
        await database.sql.unsafe('RELEASE SAVEPOINT audit_rollback')
      }

      expect(await auditRow(database, created.id)).toEqual(before)
    })
  })

  test('soft-deletes Users while retaining audit references and denying authorization', async () => {
    await withAuditDatabase('audit-user-soft-delete', actorA, async database => {
      const item = await database.create('Item', { name: 'Attributed', title: 'Attributed' })
      await Bun.sleep(5)
      await asActor(database, actorB, () => database.edit(
        'Item',
        { field: 'id', operator: '$eq', value: item.id },
        { title: 'Edited' },
      ))
      const attributed = await auditRow(database, item.id)
      expect(attributed).toMatchObject({ createdBy: actorA, lastUpdatedBy: actorB })

      expect(await identity(database, actorC)).toEqual({ admin: true, id: actorC })
      expect(await identity(database, actorA)).toEqual({ admin: false, id: actorA })

      await expect(asActor(database, actorB, () => database.delete(
        'User',
        { field: 'id', operator: '$eq', value: actorA },
      ))).rejects.toThrow('Only the User or an administrator can delete a User')

      expect({
        audit: await auditRow(database, item.id),
        deleted: (await asActor(database, actorA, () => database.delete(
          'User',
          { field: 'id', operator: '$eq', value: actorA },
        ))).deleted,
      }).toMatchObject({ audit: attributed, deleted: 1 })

      const [deletedA] = await database.sql<{ deletedAt: string | null }[]>`
        SELECT "deletedAt"::TEXT AS "deletedAt"
        FROM "User"
        WHERE "id" = ${actorA}
      `
      expect({
        audit: await auditRow(database, item.id),
        deleted: (await asActor(database, actorC, () => database.delete(
          'User',
          { field: 'id', operator: '$eq', value: actorA },
        ))).deleted,
        deletedAt: (await database.sql<{ deletedAt: string | null }[]>`
          SELECT "deletedAt"::TEXT AS "deletedAt"
          FROM "User"
          WHERE "id" = ${actorA}
        `)[0]?.deletedAt,
      }).toEqual({ audit: attributed, deleted: 1, deletedAt: deletedA?.deletedAt ?? null })

      expect({
        audit: await auditRow(database, item.id),
        deleted: (await asActor(database, actorC, () => database.delete(
          'User',
          { field: 'id', operator: '$eq', value: actorB },
        ))).deleted,
      }).toMatchObject({ audit: attributed, deleted: 1 })

      const login = await database.asOwner(async owner => owner.sql<{
        deletedAt: string | null,
      }[]>`
        SELECT u."deletedAt"::TEXT AS "deletedAt"
        FROM "ExternalIdentity" e
        JOIN "User" u ON u."id" = e."user.id"
        WHERE e."provider" = 'test' AND e."subject" = 'actor-a'
      `)
      expect({
        identity: await identity(database, actorA),
        login: login[0]?.deletedAt != null,
        users: await database.query<{ id: string }>('User', {
          fields: ['id'],
          orderBy: 'id',
          where: { field: 'id', operator: '$in', value: [actorA, actorB] },
        }),
      }).toEqual({
        identity: { admin: false, id: null },
        login: true,
        users: [{ id: actorA }, { id: actorB }],
      })
    })
  })

  test('hard-deletes non-User entities', async () => {
    await withAuditDatabase('audit-hard-delete', actorA, async database => {
      const item = await database.create('Item', { name: 'Hard delete', title: 'Hard delete' })
      expect(await database.delete('Item', { field: 'id', operator: '$eq', value: item.id }))
        .toMatchObject({ deleted: 1 })
      expect(await database.sql<{ count: number }[]>`
        SELECT count(*)::INT AS "count"
        FROM "Item"
        WHERE "id" = ${item.id}
      `).toEqual([{ count: 0 }])
    })
  })

  test('refreshes substrate identity and role denial during installation', async () => {
    await withAuditDatabase('audit-upgrade', actorA, async database => {
      await database.asOwner(owner => owner.sql`
        UPDATE "User"
        SET "deletedAt" = statement_timestamp()
        WHERE "id" = ${actorC}
      `)
      await database.asOwner(owner => owner.sql.unsafe(`
        CREATE OR REPLACE FUNCTION basis.resolve_identity(target_schema text, candidate text)
        RETURNS text
        LANGUAGE plpgsql STABLE SECURITY DEFINER AS $$
        DECLARE
          present text;
        BEGIN
          EXECUTE format(
            'SELECT u."id" FROM %I.%I u ' ||
              'WHERE u."id" = $1 AND EXISTS (' ||
                'SELECT 1 FROM %I.%I e ' ||
                'WHERE e."user.id" = u."id" AND e."revoked" = false' ||
              ') LIMIT 1',
            target_schema, 'User', target_schema, 'ExternalIdentity'
          ) INTO present USING candidate;
          RETURN present;
        END $$;

        CREATE OR REPLACE FUNCTION basis.has_role(target_schema text, role_id text)
        RETURNS boolean
        LANGUAGE plpgsql STABLE SECURITY DEFINER AS $$
        DECLARE
          present boolean;
        BEGIN
          EXECUTE format(
            'SELECT EXISTS (SELECT 1 FROM %I.%I ur ' ||
              'JOIN %I.%I u ON u."id" = ur."user.id" WHERE ur."role.id" = $1 ' ||
              'AND ur."user.id" = current_setting(%L, true))',
            target_schema, 'UserRole', target_schema, 'User', 'actor.id'
          ) INTO present USING role_id;
          RETURN present;
        END $$;
      `).simple())

      expect(await identity(database, actorC)).toEqual({ admin: true, id: actorC })
      await database.asOwner(owner => installBasis(owner.sql))
      expect(await identity(database, actorC)).toEqual({ admin: false, id: null })
    })
  })

  test('installs no audit trigger or function machinery', async () => {
    await withAuditDatabase('audit-introspection', actorA, async database => {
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
    })
  })
})
