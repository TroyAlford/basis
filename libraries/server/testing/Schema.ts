import type { SQL as BunSQL } from 'bun'
import { randomUUID } from 'node:crypto'
import type { MigrationResolution, PhysicalModel, PhysicalSchema } from '../source/Schema'
import { DDL } from '../source/Schema'

/** Options for installing a canonical model through the reviewed DDL path. */
export interface InstallSchemaOptions {
  /** Restricted application role used by graph security objects. */
  readonly appRole?: string,
  /** Previous model represented by the live schema, when upgrading. */
  readonly previous?: PhysicalModel,
  /** Previous compiled physical artifact, when available. */
  readonly previousPhysical?: PhysicalSchema,
  /** Explicit resolutions required by review. */
  readonly resolutions?: readonly MigrationResolution[],
  /** Schema selected for the migration artifact. */
  readonly schema?: string,
  /** Whether provisioning can force owner RLS. */
  readonly superuser?: boolean,
  /** Unique artifact version; generated when omitted. */
  readonly version?: string,
}

let installSavepoint = 0

/**
 * Serialize test-schema planning and application against the migration substrate.
 * @param sql - Caller SQL capability, possibly already inside a transaction.
 * @param work - Work to run while the migration lock is held.
 * @returns The callback result.
 */
async function withMigrationLock<T>(sql: BunSQL, work: (tx: BunSQL) => Promise<T>): Promise<T> {
  const savepoint = `basis_test_install_${installSavepoint += 1}`
  try {
    await sql.unsafe(`SAVEPOINT ${savepoint}`).simple()
  } catch (error) {
    if (!/transaction/i.test(error instanceof Error ? error.message : String(error))) throw error
    return await sql.begin(async tx => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended('basis.schema_migration', 0))`
      return await work(tx)
    })
  }
  try {
    await sql`
      SELECT pg_advisory_xact_lock(hashtextextended('basis.schema_migration', 0))
    `
    const result = await work(sql)
    await sql.unsafe(`RELEASE SAVEPOINT ${savepoint}`).simple()
    return result
  } catch (error) {
    await sql.unsafe(`ROLLBACK TO SAVEPOINT ${savepoint}`).simple()
    throw error
  }
}

/**
 * Install or upgrade a canonical model through the one reviewed DDL path.
 *
 * This is test and fixture support only; application installation must call
 * the same `DDL.plan`, `DDL.review`, and `DDL.apply` operations explicitly.
 * @param sql - Trusted SQL connection with schema privileges.
 * @param desired - Model to install.
 * @param options - Install options.
 * @returns The reviewed artifact.
 */
export async function installSchema(
  sql: BunSQL,
  desired: PhysicalModel,
  options: InstallSchemaOptions = {},
): Promise<ReturnType<typeof DDL.review>> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await withMigrationLock(sql, async tx => {
        const actual = await DDL.introspect(tx)
        const plan = DDL.plan({
          actual,
          appRole: options.appRole,
          desired,
          previous: options.previous,
          previousPhysical: options.previousPhysical,
          superuser: options.superuser,
        })
        const artifact = DDL.review(plan, {
          appRole: options.appRole,
          resolutions: options.resolutions,
          schema: options.schema,
          superuser: options.superuser,
          version: options.version ?? `test-${randomUUID()}`,
        })
        if (artifact.operations.length > 0) await DDL.apply(tx, artifact)
        return artifact
      })
    } catch (error) {
      const starting = typeof error === 'object' && error !== null
        && (error as { errno?: string }).errno === '57P03'
      if (!starting || attempt >= 3) throw error
      await new Promise(resolve => setTimeout(resolve, 1_000))
    }
  }
}
