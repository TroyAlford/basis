import { expect, test } from 'bun:test'
import { preparedE2E } from '../../testing/e2eEnvironment'
import { quoteIdentifier } from './PostgresTypes'
import { DDL, physicalHash } from './Schema'

// Concurrent index creation must run outside the E2E rollback transaction.
test('verifies transactional rollback and concurrent index outcomes against one catalog', async () => {
  const { artifact, ownerDatabase } = preparedE2E()
  const { sql } = ownerDatabase
  const { expected, schema } = artifact
  if (!expected || !schema) throw new Error('Expected the fixture application schema')
  const review = { appRole: artifact.appRole, schema, superuser: artifact.superuser }
  try {
    const snapshot = () => sql.begin(async tx => {
      await tx.unsafe(`SET LOCAL search_path TO ${quoteIdentifier(schema)}`).simple()
      return DDL.introspect(tx)
    })
    const desired = {
      ...expected,
      tables: expected.tables.map(table => (table.name !== 'Label' ? table : {
        ...table,
        indexes: [...table.indexes, {
          columns: ['sortOrder'],
          name: 'probe_item',
          sql: 'CREATE INDEX probe_item ON "Label" ("sortOrder")',
          table: 'Label',
        }],
      })),
    }
    const plan = DDL.plan({
      actual: await snapshot(),
      appRole: artifact.appRole,
      desired: { physicalSchema: () => desired },
      previousPhysical: expected,
      superuser: artifact.superuser,
    })
    const index = plan.operations.find(operation => operation.kind === 'index')
    if (!index) throw new Error('Missing index operation')
    const transactional = DDL.review({
      ...plan,
      operations: [{ ...index, sql: 'ALTER TABLE "Label" ADD COLUMN extra integer' }],
    }, { ...review, version: 'probe-transaction' })
    const before = await DDL.readiness(sql, transactional)
    expect(before.ready).toBe(false)
    await expect(DDL.compact(sql, transactional)).rejects.toMatchObject({ code: 'MIGRATION_VERIFICATION' })
    await expect(DDL.apply(sql, transactional)).rejects.toMatchObject({ code: 'MIGRATION_VERIFICATION' })
    expect(await DDL.readiness(sql, transactional)).toEqual(before)
    expect(await sql<{ status: string }[]>`
      SELECT status
      FROM basis.schema_migration
      WHERE version = ${transactional.version}
    `).toEqual([])

    const concurrent = DDL.review({
      ...plan,
      operations: [{ ...index, sql: 'CREATE INDEX CONCURRENTLY probe_item ON "Label" ("sortOrder")' }],
    }, { ...review, version: 'probe-concurrent' })
    expect(await DDL.apply(sql, concurrent)).toEqual({
      applied: true,
      checksum: concurrent.checksum,
      operationCount: concurrent.operations.length,
      targetHash: concurrent.targetHash,
      version: concurrent.version,
    })
    expect((await DDL.readiness(sql, concurrent)).ready).toBe(true)
    await expect(DDL.apply(sql, concurrent)).rejects.toMatchObject({ code: 'MIGRATION_DUPLICATE' })

    const compact = await DDL.compact(sql, concurrent)
    expect(compact.expected).toBeUndefined()
    expect(compact.legacyChecksum).toBe(concurrent.checksum)
    expect((await DDL.readiness(sql, compact)).ready).toBe(true)
    expect(await DDL.readiness(sql, artifact)).toMatchObject({
      discrepancies: expect.arrayContaining(['catalog hash mismatch: ' + artifact.version]),
      ready: false,
    })
    const current = await snapshot()
    const failed = DDL.review({
      ...plan,
      actual: current,
      actualHash: physicalHash(current, true),
      operations: [
        { ...index, sql: 'CREATE INDEX CONCURRENTLY IF NOT EXISTS probe_item ON "Label" ("sortOrder")' },
        { ...index, id: 'failure', sql: 'SELECT 1 / 0' },
      ],
    }, { ...review, version: 'probe-failed' })
    const compactFailure = await DDL.compact(sql, failed)
    await expect(DDL.apply(sql, failed)).rejects.toThrow('division by zero')
    for (const revision of [failed, compactFailure]) {
      expect(await DDL.readiness(sql, revision)).toEqual({
        discrepancies: ['failed migration: probe-failed'],
        ready: false,
        targetHash: failed.targetHash,
      })
    }
    expect(await sql<{ status: string, version: string }[]>`
      SELECT version, status
      FROM basis.schema_migration
      WHERE version IN ('probe-concurrent', 'probe-failed')
      ORDER BY version
    `).toEqual([
      { status: 'applied', version: concurrent.version },
      { status: 'failed', version: failed.version },
    ])
  } finally {
    await sql`
      DELETE FROM basis.schema_migration
      WHERE version IN ('probe-concurrent', 'probe-failed')
    `
    await sql.unsafe(`DROP INDEX IF EXISTS ${quoteIdentifier(schema)}.probe_item`).simple()
  }
})
