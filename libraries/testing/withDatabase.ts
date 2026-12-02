import type { OperationalDatabase } from '../server/source/Database'
import type { Graph } from '../server/source/Graph'
import type { DatabaseTestOptions } from '../server/testing/DatabaseFixture'
import { withDatabase as withInternalDatabase } from '../server/testing/DatabaseFixture'

/** The public database context, including explicit owner elevation. */
export type WithDatabaseContext = OperationalDatabase

/** Public options for a consumer database test. */
export interface WithDatabaseOptions {
  /** Verified actor identity, or null for anonymous. */
  readonly actor?: string | null,
  /** Consumer Graph to install with the shared restricted role. */
  readonly graph?: Graph,
  /** Seed or prepare data as the trusted owner before entering the app role. */
  readonly setup?: (database: WithDatabaseContext) => Promise<void>,
}

/** Public database test callback. */
type WithDatabaseCallback<T> = (database: WithDatabaseContext) => Promise<T>

/**
 * Run one consumer database test in an app-role transaction that always rolls back.
 * @param label - Fixture acquisition label.
 * @param work - Work using the scoped database capability.
 * @param options - Graph, actor, and owner-run setup.
 * @returns The callback result after rollback.
 */
export function withDatabase<T>(
  label: string,
  work: WithDatabaseCallback<T>,
  options: WithDatabaseOptions = {},
): Promise<T> {
  const testOptions: DatabaseTestOptions = {
    actor: options.actor ?? null,
    ...(options.graph === undefined ? {} : { graph: options.graph }),
    ...(options.setup === undefined ? {} : { setup: options.setup }),
  }
  return withInternalDatabase(label, work, testOptions)
}
