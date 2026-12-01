import { describe, expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import type { DatabaseContext } from '../testing/DatabaseFixture'
import { withDatabase } from '../testing/DatabaseFixture'
import { Action, Graph, Security } from './Graph'

const actorA = '00000000-0000-4000-8000-000000000201'
const actorB = '00000000-0000-4000-8000-000000000202'

const graph = new Graph({
  entities: [
    {
      fields: [
        { field: 'id', format: 'UUID' },
        { field: 'label', type: 'String' },
      ],
      name: 'User',
      security: { [Action.Read]: Security.Public },
    },
    {
      fields: [
        { field: 'id', format: 'UUID' },
        { field: 'title', type: 'String' },
      ],
      name: 'Item',
      security: {
        [Action.Create]: Security.Public,
        [Action.Delete]: Security.Public,
        [Action.Read]: Security.Public,
        [Action.Update]: Security.Public,
      },
    },
  ],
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
 * Run one audit proof with two seeded actors.
 * @param label - Fixture acquisition label.
 * @param actor - Initial verified actor id.
 * @param callback - Work to run as the restricted app role.
 * @returns The callback result.
 */
function withAuditDatabase<T>(
  label: string,
  actor: string,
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
        VALUES (${actorA}, 'Actor A', 'User'), (${actorB}, 'Actor B', 'User')
      `
      await database.sql`
        INSERT INTO "User" ("id", "label")
        VALUES (${actorA}, 'Actor A'), (${actorB}, 'Actor B')
      `
    },
  })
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

describe('Automatic entity audit metadata', () => {
  test('populates creation and last-update metadata through Graph mutations', async () => {
    await withAuditDatabase('audit-graph', actorA, async database => {
      const created = await database.create('Item', { name: 'First', title: 'First' })
      const initial = await auditRow(database, created.id)

      expect(initial.createdAt).not.toBe('')
      expect(initial.createdBy).toBe(actorA)
      expect(initial.lastUpdatedAt).toBe(initial.createdAt)
      expect(initial.lastUpdatedBy).toBe(actorA)

      await Bun.sleep(5)
      await database.sql`
        SELECT set_config('actor.id', ${actorB}, TRUE)
      `
      expect(await database.edit('Item', { field: 'id', operator: '$eq', value: created.id }, {
        title: 'Edited',
      })).toMatchObject({ edited: 1 })

      const edited = await auditRow(database, created.id)
      expect(edited.createdAt).toBe(initial.createdAt)
      expect(edited.createdBy).toBe(actorA)
      expect(edited.lastUpdatedAt > initial.lastUpdatedAt).toBe(true)
      expect(edited.lastUpdatedBy).toBe(actorB)
    })
  })

  test('updates bulk edits and upsert branches without moving creation metadata', async () => {
    await withAuditDatabase('audit-bulk', actorA, async database => {
      const first = await database.create('Item', { name: 'Bulk', title: 'Bulk' })
      const second = await database.create('Item', { name: 'Bulk', title: 'Bulk' })
      const before = await Promise.all([
        auditRow(database, first.id),
        auditRow(database, second.id),
      ])

      await Bun.sleep(5)
      expect(await database.edit('Item', 'title == \'Bulk\'', { title: 'Bulk edited' }))
        .toMatchObject({ edited: 2 })
      const after = await Promise.all([
        auditRow(database, first.id),
        auditRow(database, second.id),
      ])
      for (let index = 0; index < after.length; index += 1) {
        expect(after[index]?.createdAt).toBe(before[index]?.createdAt)
        expect(after[index]?.lastUpdatedAt > (before[index]?.lastUpdatedAt ?? '')).toBe(true)
      }

      const upsertCreated = await database.upsert('Item', 'title == \'Upsert\'', { name: 'Upsert', title: 'Upsert' })
      expect(upsertCreated.created).toBe(1)
      const createdAudit = await auditRow(database, upsertCreated.record.id)
      expect(createdAudit.createdBy).toBe(actorA)

      await Bun.sleep(5)
      const upsertEdited = await database.upsert('Item', 'title == \'Upsert\'', { title: 'Upsert edited' })
      expect(upsertEdited).toMatchObject({ created: 0, edited: 1 })
      const editedAudit = await auditRow(database, upsertCreated.record.id)
      expect(editedAudit.createdAt).toBe(createdAudit.createdAt)
      expect(editedAudit.createdBy).toBe(actorA)
      expect(editedAudit.lastUpdatedAt > createdAudit.lastUpdatedAt).toBe(true)
    })
  })

  test('maintains audit metadata for direct SQL and ignores supplied values', async () => {
    await withAuditDatabase('audit-direct', actorA, async database => {
      const id = randomUUID()
      await database.sql`
        INSERT INTO "Entity" (
          "id",
          "name",
          "entity",
          "createdAt",
          "createdBy.id",
          "lastUpdatedAt",
          "lastUpdatedBy.id"
        )
        VALUES (
          ${id},
          'Direct',
          'Item',
          '2000-01-01T00:00:00Z',
          NULL,
          '2000-01-01T00:00:00Z',
          NULL
        )
      `
      await database.sql`
        INSERT INTO "Item" ("id", "title")
        VALUES (${id}, 'Direct')
      `

      const created = await auditRow(database, id)
      expect(created.createdAt.startsWith('2000-')).toBe(false)
      expect(created.createdBy).toBe(actorA)
      expect(created.lastUpdatedAt.startsWith('2000-')).toBe(false)
      expect(created.lastUpdatedBy).toBe(actorA)

      await Bun.sleep(5)
      await database.sql`
        UPDATE "Item"
        SET "title" = 'Direct edited'
        WHERE "id" = ${id}
      `
      const edited = await auditRow(database, id)
      expect(edited.createdAt).toBe(created.createdAt)
      expect(edited.createdBy).toBe(actorA)
      expect(edited.lastUpdatedAt > created.lastUpdatedAt).toBe(true)
      expect(edited.lastUpdatedBy).toBe(actorA)

      await database.sql`
        UPDATE "Entity"
        SET
          "createdAt" = '2000-01-01T00:00:00Z',
          "createdBy.id" = NULL,
          "lastUpdatedAt" = '2000-01-01T00:00:00Z',
          "lastUpdatedBy.id" = NULL
        WHERE "id" = ${id}
      `
      const overridden = await auditRow(database, id)
      expect(overridden.createdAt).toBe(created.createdAt)
      expect(overridden.createdBy).toBe(actorA)
      expect(overridden.lastUpdatedAt.startsWith('2000-')).toBe(false)
      expect(overridden.lastUpdatedBy).toBe(actorA)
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
})
