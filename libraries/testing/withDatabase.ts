import type { Graph } from '../server/source/Graph'
import type { DatabaseContext, DatabaseTestOptions } from '../server/testing/DatabaseFixture'
import { withDatabase as withInternalDatabase } from '../server/testing/DatabaseFixture'

/** The public database context, including explicit owner elevation. */
export type WithDatabaseContext = Omit<DatabaseContext, 'captureError' | 'schema' | 'use'>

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
 * @param callback - Work using the app-role transaction.
 * @param options - Consumer Graph, actor, and owner-run setup.
 * @returns The callback result after rollback.
 */
export function withDatabase<T>(
  label: string,
  callback: WithDatabaseCallback<T>,
  options?: WithDatabaseOptions,
): Promise<T>
/**
 * Run one consumer database test as a verified actor.
 * @param label - Fixture acquisition label.
 * @param actor - Verified actor identity, or null for anonymous.
 * @param callback - Work using the app-role transaction.
 * @param options - Consumer Graph and owner-run setup.
 * @returns The callback result after rollback.
 */
export function withDatabase<T>(
  label: string,
  actor: string | null,
  callback: WithDatabaseCallback<T>,
  options?: Omit<WithDatabaseOptions, 'actor'>,
): Promise<T>
export function withDatabase<T>(
  label: string,
  actorOrCallback: string | null | WithDatabaseCallback<T>,
  callbackOrOptions?: WithDatabaseCallback<T> | WithDatabaseOptions,
  maybeOptions: Omit<WithDatabaseOptions, 'actor'> = {},
): Promise<T> {
  const callbackOnly = typeof actorOrCallback === 'function'
  const actor = callbackOnly ? null : actorOrCallback
  const callback = callbackOnly ? actorOrCallback : callbackOrOptions as WithDatabaseCallback<T>
  const options = callbackOnly
    ? (callbackOrOptions as WithDatabaseOptions | undefined) ?? {}
    : { ...maybeOptions, ...(actor === undefined ? {} : { actor }) }
  const testOptions: DatabaseTestOptions = {
    ...(options.graph === undefined ? {} : { graph: options.graph }),
    ...(options.setup === undefined ? {} : { setup: options.setup }),
  }
  return withInternalDatabase(label, actor, callback, testOptions)
}
