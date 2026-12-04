import { describe, expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { useDatabaseFixture, withDatabase } from '../testing/DatabaseFixture'
import { EntityDefinitions } from './EntityDefinitions'
import { Action, ADMIN_ROLE_ID, Graph, Security } from './Graph'
import { DDL } from './Schema'

/**
 * Load one small ordinary schema.
 * @param names - Entity names.
 * @returns Validated definitions.
 */
function model(...names: string[]): EntityDefinitions {
  return EntityDefinitions.load(JSON.stringify({
    entities: names.map(name => ({
      fields: [{ field: 'title', type: 'String' }],
      name,
    })),
  }))
}

/**
 * Create a unique version label for one test run.
 * @param label - Stable version prefix.
 * @returns The unique version.
 */
function migrationVersion(label: string): string {
  return `${label}-${randomUUID().slice(0, 8)}`
}

describe('Reviewed schema evolution', () => {
  test('applies a reviewed artifact, records it once, verifies readiness, and rejects drift', async () => {
    const desired = model('Note')
    await withDatabase('migration-apply', null, async database => {
      const actual = await DDL.introspect(database.sql)
      const plan = DDL.plan({ actual, desired })
      const attemptVersion = migrationVersion('001-note')
      const artifact = DDL.review(plan, { schema: database.schema, version: attemptVersion })
      const identical = DDL.review(plan, { schema: database.schema, version: attemptVersion })
      expect(identical.checksum).toBe(artifact.checksum)
      expect(artifact.operations.length).toBeGreaterThan(0)

      const applied = await DDL.apply(database.sql, artifact)
      expect(applied.applied).toBe(true)
      expect(applied.version).toBe(attemptVersion)

      const [ledger] = await database.sql<{ count: number }[]>`
        SELECT COUNT(*)::INT AS count
        FROM basis.schema_migration
        WHERE checksum = ${artifact.checksum}
      `
      expect(ledger?.count).toBe(1)

      const readiness = await DDL.readiness(database.sql, artifact)
      expect(readiness.ready).toBe(true)
      expect(readiness.discrepancies).toEqual([])
      const [afterApply] = await database.sql<{ present: boolean }[]>`
        SELECT TO_REGCLASS(${`"${database.schema}"."Note"`}) IS NOT NULL AS present
      `
      expect(afterApply?.present).toBe(true)
      const noopPlan = DDL.plan({
        actual: await DDL.introspect(database.sql),
        desired,
        previousPhysical: desired.physicalSchema(),
      })
      const duplicateVersion = DDL.review(noopPlan, {
        schema: database.schema,
        version: attemptVersion,
      })
      expect(duplicateVersion.checksum).not.toBe(artifact.checksum)
      await expect(DDL.apply(database.sql, duplicateVersion)).rejects.toThrow('already applied')
      await expect(DDL.apply(database.sql, artifact)).rejects.toThrow('already applied')
      const tampered = {
        ...artifact,
        operations: [...artifact.operations, {
          dependsOn: [],
          id: 'tampered',
          kind: 'table' as const,
          risk: 'review' as const,
          sql: 'SELECT 1',
          target: 'tampered',
        }],
      }
      await expect(DDL.apply(database.sql, tampered)).rejects.toThrow('checksum')
      await expect(DDL.apply(database.sql, { ...artifact, planHash: 'tampered' }))
        .rejects.toThrow('checksum')
      await database.sql.unsafe('ALTER TABLE "Note" ADD COLUMN "extra" text').simple()
      const drifted = await DDL.readiness(database.sql, artifact)
      expect(drifted.ready).toBe(false)
      expect(drifted.discrepancies.length).toBeGreaterThan(0)
    }, { fresh: true, owner: true })
  })

  test('requires an explicit approved resolution for a rename ambiguity', async () => {
    const previous = EntityDefinitions.load(JSON.stringify({
      entities: [{ fields: [{ field: 'title', type: 'String' }], name: 'OldNote' }],
    }))
    const desired = EntityDefinitions.load(JSON.stringify({
      entities: [{ fields: [{ field: 'title', type: 'String' }], name: 'NewNote' }],
    }))
    await withDatabase('migration-rename', null, async database => {
      const empty = await DDL.introspect(database.sql)
      const first = DDL.review(DDL.plan({ actual: empty, desired: previous }), {
        schema: database.schema,
        version: migrationVersion('001-old'),
      })
      await DDL.apply(database.sql, first)
      const actual = await DDL.introspect(database.sql)
      const plan = DDL.plan({
        actual,
        desired,
        previous,
        previousPhysical: previous.physicalSchema(),
      })
      expect(plan.ambiguities).toContain('OldNote -> NewNote')
      expect(() => DDL.review(plan, { schema: database.schema, version: migrationVersion('002-new') }))
        .toThrow('requires an explicit approved rename SQL resolution')
      const artifact = DDL.review(plan, {
        resolutions: [{
          approved: true,
          operationId: 'rename:OldNote -> NewNote',
          sql: 'ALTER TABLE "OldNote" RENAME TO "NewNote"',
        }],
        schema: database.schema,
        version: migrationVersion('002-new'),
      })
      expect(artifact.operations.some(operation => operation.id === 'rename:OldNote -> NewNote'))
        .toBe(true)
    }, { fresh: true, owner: true })
  })

  test('applies an additive transition from a reviewed previous artifact', async () => {
    const previous = model('Note')
    const desired = model('Note', 'Tag')
    await withDatabase('migration-additive', null, async database => {
      const empty = await DDL.introspect(database.sql)
      const first = DDL.review(DDL.plan({ actual: empty, desired: previous }), {
        schema: database.schema,
        version: migrationVersion('001-note'),
      })
      await DDL.apply(database.sql, first)

      const actual = await DDL.introspect(database.sql)
      const previousPhysical = previous.physicalSchema()
      const plan = DDL.plan({
        actual,
        desired,
        previous,
        previousPhysical,
      })
      expect(plan.blocked).toBe(false)
      const second = DDL.review(plan, { schema: database.schema, version: migrationVersion('002-tag') })
      await DDL.apply(database.sql, second)
      expect((await DDL.readiness(database.sql, second)).ready).toBe(true)
    }, { fresh: true, owner: true })
  })

  test('applies and verifies a Graph security schema', async () => {
    await withDatabase('migration-graph', null, async database => {
      const appRole = `basis_graph_app_${randomUUID().replaceAll('-', '').slice(0, 12)}`
      await database.sql.unsafe(`CREATE ROLE "${appRole}" NOLOGIN`).simple()
      const graph = new Graph({
        entities: [{
          fields: [{ field: 'title', type: 'String' }],
          name: 'Note',
          security: { [Action.Read]: Security.Public },
        }],
        schema: database.schema,
      })
      const empty = await DDL.introspect(database.sql)
      const expected = graph.physicalSchema(appRole, false)
      const plan = DDL.plan({
        actual: empty,
        appRole,
        desired: { physicalSchema: () => expected },
      })
      const artifact = DDL.review(plan, {
        appRole,
        schema: database.schema,
        version: migrationVersion('001-graph'),
      })
      await DDL.apply(database.sql, artifact)
      const readiness = await DDL.readiness(database.sql, artifact)
      expect(readiness.ready).toBe(true)
      expect(readiness.discrepancies).toEqual([])
    }, { fresh: true, owner: true })
  })

  test('refreshes substrate identity denials through a reviewed upgrade', async () => {
    const appRole = `basis_identity_app_${randomUUID().replaceAll('-', '').slice(0, 12)}`
    await withDatabase('migration-identity-upgrade', null, async database => {
      await database.sql.unsafe(`CREATE ROLE "${appRole}" NOLOGIN`).simple()
      const firstGraph = new Graph({
        entities: [{ fields: [{ field: 'email', type: 'String' }], name: 'User' }],
        schema: database.schema,
      })
      const first = DDL.review(DDL.plan({
        actual: await DDL.introspect(database.sql),
        appRole,
        desired: { physicalSchema: () => firstGraph.physicalSchema(appRole, false) },
      }), {
        appRole,
        schema: database.schema,
        version: migrationVersion('001-identity'),
      })
      await DDL.apply(database.sql, first)

      const user = randomUUID()
      const external = randomUUID()
      await database.sql`
        INSERT INTO "Entity" ("id", "name", "entity")
        VALUES
          (${user}, 'Deleted user', 'User'),
          (${ADMIN_ROLE_ID}, 'Administrator', 'Role'),
          (${external}, 'test:deleted', 'ExternalIdentity')
        ON CONFLICT DO NOTHING
      `
      await database.sql`
        INSERT INTO "User" ("id", "email")
        VALUES (${user}, 'deleted@example.com')
      `
      await database.sql`
        INSERT INTO "Role" ("id", "description")
        VALUES (${ADMIN_ROLE_ID}, 'Administrator')
        ON CONFLICT DO NOTHING
      `
      await database.sql`
        INSERT INTO "ExternalIdentity" ("id", "provider", "subject", "revoked", "user.id")
        VALUES (${external}, 'test', 'deleted', FALSE, ${user})
      `
      await database.sql`
        INSERT INTO "UserRole" ("user.id", "role.id")
        VALUES (${user}, ${ADMIN_ROLE_ID})
      `
      await database.sql`
        UPDATE "User"
        SET "deletedAt" = statement_timestamp()
        WHERE "id" = ${user}
      `
      await database.sql.unsafe(`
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
      `).simple()
      await database.sql`
        SELECT set_config('actor.id', ${user}, TRUE)
      `
      expect(await database.sql<{ id: string | null, role: boolean }[]>`
        SELECT
          basis.resolve_identity(${database.schema}, ${user}) AS "id",
          basis.has_role(${database.schema}, ${ADMIN_ROLE_ID}) AS "role"
      `).toEqual([{ id: user, role: true }])

      const secondGraph = new Graph({
        entities: [
          { fields: [{ field: 'email', type: 'String' }], name: 'User' },
          { fields: [{ field: 'title', type: 'String' }], name: 'Tag' },
        ],
        schema: database.schema,
      })
      const second = DDL.review(DDL.plan({
        actual: await DDL.introspect(database.sql),
        appRole,
        desired: { physicalSchema: () => secondGraph.physicalSchema(appRole, false) },
        previous: firstGraph.definitions,
        previousPhysical: firstGraph.physicalSchema(appRole, false),
      }), {
        appRole,
        schema: database.schema,
        version: migrationVersion('002-tag'),
      })
      await DDL.apply(database.sql, second)
      expect(await database.sql<{ id: string | null, role: boolean }[]>`
        SELECT
          basis.resolve_identity(${database.schema}, ${user}) AS "id",
          basis.has_role(${database.schema}, ${ADMIN_ROLE_ID}) AS "role"
      `).toEqual([{ id: null, role: false }])
    }, { fresh: true, owner: true })
  })

  test('applies and verifies an MTI transition', async () => {
    const desired = EntityDefinitions.load(JSON.stringify({
      entities: [
        { fields: [{ field: 'email', type: 'String' }], name: 'Profile' },
        { extends: 'Profile', fields: [], name: 'Employee' },
      ],
    }))
    await withDatabase('migration-mti', null, async database => {
      const empty = await DDL.introspect(database.sql)
      const artifact = DDL.review(DDL.plan({ actual: empty, desired }), {
        schema: database.schema,
        version: migrationVersion('001-mti'),
      })
      await DDL.apply(database.sql, artifact)
      expect((await DDL.readiness(database.sql, artifact)).ready).toBe(true)
    }, { fresh: true, owner: true })
  })

  test('requires an explicit approved SQL resolution for a data operation', async () => {
    const previous = EntityDefinitions.load(JSON.stringify({
      entities: [{ fields: [{ field: 'amount', type: 'String' }], name: 'Note' }],
    }))
    const desired = EntityDefinitions.load(JSON.stringify({
      entities: [{ fields: [{ field: 'amount', type: 'Number' }], name: 'Note' }],
    }))
    await withDatabase('migration-data', null, async database => {
      const empty = await DDL.introspect(database.sql)
      const first = DDL.review(DDL.plan({ actual: empty, desired: previous }), {
        schema: database.schema,
        version: migrationVersion('001-note'),
      })
      await DDL.apply(database.sql, first)

      const actual = await DDL.introspect(database.sql)
      const plan = DDL.plan({
        actual,
        desired,
        previous,
        previousPhysical: previous.physicalSchema(),
      })
      expect(plan.operations.some(operation => (
        operation.kind === 'alter-column' && operation.risk === 'data'
      ))).toBe(true)
      expect(() => DDL.review(plan, { schema: database.schema, version: migrationVersion('002-number') }))
        .toThrow('explicit approved SQL resolution')

      const artifact = DDL.review(plan, {
        resolutions: [{
          approved: true,
          operationId: plan.operations.find(operation => operation.kind === 'alter-column')?.id,
          sql: 'ALTER TABLE "Note" ALTER COLUMN "amount" TYPE double precision ' +
            'USING "amount"::double precision',
        }],
        schema: database.schema,
        version: migrationVersion('002-number'),
      })
      await DDL.apply(database.sql, artifact)
      expect((await DDL.readiness(database.sql, artifact)).ready).toBe(true)
    }, { fresh: true, owner: true })
  })

  test('rolls back an interrupted migration before writing the ledger', async () => {
    const desired = model('Note')
    await withDatabase('migration-interrupted', null, async database => {
      const empty = await DDL.introspect(database.sql)
      const plan = DDL.plan({ actual: empty, desired })
      const failing = plan.operations.find(operation => (
        operation.kind === 'constraint' || operation.kind === 'trigger'
      ))
      if (!failing) throw new Error('migration plan did not contain a later operation')
      const artifact = DDL.review(plan, {
        resolutions: [{
          approved: true,
          operationId: failing.id,
          sql: 'SELECT * FROM "does_not_exist"',
        }],
        schema: database.schema,
        version: migrationVersion('001-note'),
      })
      await expect(DDL.apply(database.sql, artifact)).rejects.toThrow()
      const [ledgerTable] = await database.sql<{ present: boolean }[]>`
        SELECT TO_REGCLASS('basis.schema_migration') IS NOT NULL AS present
      `
      let ledgerCount = 0
      if (ledgerTable?.present) {
        const [ledger] = await database.sql<{ count: number }[]>`
          SELECT COUNT(*)::INT AS count
          FROM basis.schema_migration
          WHERE checksum = ${artifact.checksum}
        `
        ledgerCount = ledger?.count ?? 0
      }
      expect(ledgerCount).toBe(0)
      const [table] = await database.sql<{ present: boolean }[]>`
        SELECT TO_REGCLASS(${`"${database.schema}"."Note"`}) IS NOT NULL AS present
      `
      expect(table?.present).toBe(false)
    }, { fresh: true, owner: true })
  })

  test('applies a CONCURRENTLY operation through a reserved pooled session', async () => {
    const fixture = await useDatabaseFixture('migration-concurrent')
    const schema = `migration_concurrent_${randomUUID().replaceAll('-', '').slice(0, 12)}`
    const admin = fixture.database.sql
    await admin.unsafe(`CREATE SCHEMA "${schema}"`).simple()
    try {
      const reserved = await admin.reserve()
      let actual: Awaited<ReturnType<typeof DDL.introspect>>
      try {
        await reserved.unsafe(`SET search_path TO "${schema}"`).simple()
        actual = await DDL.introspect(reserved)
      } finally {
        await reserved.unsafe('RESET search_path').simple()
        reserved.release()
      }
      const desired = model('Note')
      const plan = DDL.plan({ actual, desired })
      const index = plan.operations.find(operation => operation.kind === 'index')
      if (!index) throw new Error('migration plan did not contain an index')
      const artifact = DDL.review(plan, {
        resolutions: [{
          approved: true,
          operationId: index.id,
          sql: index.sql.replace(/^CREATE INDEX/u, 'CREATE INDEX CONCURRENTLY'),
        }],
        schema,
        version: migrationVersion('001-concurrent'),
      })
      const applied = await DDL.apply(admin, artifact)
      expect(applied.applied).toBe(true)
      expect((await DDL.readiness(admin, artifact)).ready).toBe(true)
    } finally {
      await admin.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).simple()
    }
  })

  test('records a failed nontransactional migration without claiming readiness', async () => {
    const fixture = await useDatabaseFixture('migration-concurrent-failure')
    const schema = `migration_concurrent_fail_${randomUUID().replaceAll('-', '').slice(0, 12)}`
    const admin = fixture.database.sql
    await admin.unsafe(`CREATE SCHEMA "${schema}"`).simple()
    try {
      const reserved = await admin.reserve()
      let actual: Awaited<ReturnType<typeof DDL.introspect>>
      try {
        await reserved.unsafe(`SET search_path TO "${schema}"`).simple()
        actual = await DDL.introspect(reserved)
      } finally {
        await reserved.unsafe('RESET search_path').simple()
        reserved.release()
      }
      const plan = DDL.plan({ actual, desired: model('Note') })
      const index = plan.operations.find(operation => operation.kind === 'index')
      if (!index) throw new Error('migration plan did not contain an index')
      const artifact = DDL.review(plan, {
        resolutions: [{
          approved: true,
          operationId: index.id,
          sql: 'CREATE INDEX CONCURRENTLY "migration_missing_idx" ON "Missing" ("id")',
        }],
        schema,
        version: migrationVersion('001-concurrent-fail'),
      })
      await expect(DDL.apply(admin, artifact)).rejects.toThrow()
      const [ledger] = await admin<{ status: string }[]>`
        SELECT status FROM basis.schema_migration WHERE checksum = ${artifact.checksum}
      `
      expect(ledger?.status).toBe('failed')
      expect((await DDL.readiness(admin, artifact)).ready).toBe(false)
    } finally {
      await admin.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).simple()
    }
  })

  test('rejects application when the live source drifted from the approved plan', async () => {
    const desired = model('Note')
    await withDatabase('migration-drift', null, async database => {
      const empty = await DDL.introspect(database.sql)
      const artifact = DDL.review(DDL.plan({ actual: empty, desired }), {
        schema: database.schema,
        version: migrationVersion('001-note'),
      })
      await database.sql.unsafe('CREATE TABLE "Unapproved" ("id" text PRIMARY KEY)').simple()
      await expect(DDL.apply(database.sql, artifact)).rejects.toThrow('drifted')
    }, { fresh: true, owner: true })
  })
})
