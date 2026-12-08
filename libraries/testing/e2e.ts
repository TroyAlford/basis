import type { TestOptions } from 'bun:test'
import { runAsActor } from '../server/source/ActorContext'
import type { Database } from '../server/source/Database'
import { PostgresDatabase, RollbackSignal } from '../server/source/Database'
import type { Graph } from '../server/source/Graph'
import type { MigrationArtifact } from '../server/source/Schema'
import { callerFile, testLane } from './caller'
import type { E2EEnvironment } from './e2eEnvironment'
import { preparedE2E } from './e2eEnvironment'
import { test } from './test'
import type { Visit } from './visit'
import { createVisit } from './visit'

/** The rollback-scoped database capability exposed to one E2E test. */
export type E2EDatabase = Pick<
  Database,
  'create' | 'delete' | 'edit' | 'query' | 'sql' | 'tx' | 'upsert'
>

/** The context for one transactionally registered E2E test. */
export interface E2EContext {
  /** The final reviewed migration artifact. */
  readonly artifact: MigrationArtifact,
  /** The app-role database bound to this test's rollback transaction. */
  readonly database: E2EDatabase,
  /** The canonical application Graph. */
  readonly graph: Graph,
  /** Request the shared application over HTTP. */
  readonly request: (path: string, init?: RequestInit) => Promise<Response>,
  /** The application's loopback origin. */
  readonly url: string,
  /** Visit the shared application in the run-scoped browser. */
  readonly visit: Visit,
}

/** Options for one E2E registration. */
export interface E2EOptions extends TestOptions {
  /** Verified actor bound to the test transaction, or null for anonymous. */
  readonly actor?: string | null,
}

/** The callback accepted by {@link e2e}. */
export type E2EBody = (context: E2EContext) => unknown

/** A transactional E2E registration function. */
export type E2ERegistration = (
  label: string,
  body: E2EBody,
  options?: E2EOptions,
) => void

/** The native Basis test registration shape wrapped by {@link e2e}. */
type NativeRegistration = (label: string, body: () => unknown, options?: number | TestOptions) => void

/**
 * Run one E2E callback in a transaction that always rolls back.
 * @param environment - The prepared shared environment.
 * @param actor - Verified actor bound to the transaction.
 * @param work - Callback using the transaction-bound database.
 * @returns The callback result after rollback.
 */
async function rollback<T>(
  environment: E2EEnvironment,
  actor: string | null,
  work: (database: E2EDatabase) => T | Promise<T>,
): Promise<T> {
  return await runAsActor({ id: actor }, async () => {
    try {
      await environment.database.sql.begin(async transaction => {
        const database = new PostgresDatabase({
          entities: environment.graph.definitions,
          transaction,
        })
        try {
          await database.connect()
          throw new RollbackSignal(await work(database))
        } finally {
          await database.close()
        }
      })
    } catch (error) {
      if (error instanceof RollbackSignal) return error.value as T
      throw error
    }
    throw new Error('Basis: E2E transaction completed without a rollback signal')
  })
}

/**
 * Wrap one native Basis registration with the transactional E2E context.
 * @param native - Native Basis registration or modifier.
 * @returns The E2E registration with the same modifier semantics.
 */
function registerE2E(native: NativeRegistration): E2ERegistration {
  return (label, body, options = {}): void => {
    const file = callerFile()
    if (!file || testLane(file) !== 'e2e') {
      throw new Error('Basis e2e() registration requires a .e2e test file')
    }
    const { actor = null, ...testOptions } = options
    native(label, async () => {
      const environment = preparedE2E()
      const visit = createVisit(environment.url)
      await rollback(environment, actor, database => body({
        artifact: environment.artifact,
        database,
        graph: environment.graph,
        request: async (path, init) => await fetch(new URL(path, environment.url), init),
        url: environment.url,
        visit,
      }))
    }, testOptions)
  }
}

/**
 * Register one E2E test with the shared application and one rollback transaction.
 *
 * Browser and HTTP requests see committed application state. Direct database
 * work in the callback runs on the restricted application role inside one
 * transaction that always rolls back.
 */
export const e2e = Object.assign(registerE2E(test), {
  concurrent: registerE2E(test.concurrent),
  only: registerE2E(test.only),
  serial: registerE2E(test.serial),
  skip: registerE2E(test.skip),
})
