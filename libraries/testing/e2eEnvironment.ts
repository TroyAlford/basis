import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadApplicationGraph, loadApplicationModel } from '../server/source/ApplicationModel'
import type { Database, OwnerDatabase } from '../server/source/Database'
import { createDatabase, PostgresDatabase } from '../server/source/Database'
import type { Graph } from '../server/source/Graph'
import { ManagedPostgresService } from '../server/source/ManagedPostgresService'
import type { MigrationArtifact } from '../server/source/Schema'
import { DDL } from '../server/source/Schema'
import type { Server } from '../server/source/Server'
import { prepareBrowser } from './browser'
import { cleanupStep } from './lifecycle'
import { tempDirectory } from './tempDirectory'

/** The prepared E2E environment shared by every E2E test in the run. */
export interface E2EEnvironment {
  /** The final reviewed artifact used for readiness and application binding. */
  readonly artifact: MigrationArtifact,
  /** The canonical database capability bound to the server. */
  readonly database: Database,
  /** The canonical application Graph. */
  readonly graph: Graph,
  /** The owner-role pool used to open one rollback transaction per E2E test. */
  readonly ownerDatabase: PostgresDatabase,
  /** The in-process application server. */
  readonly server: Server,
  /** The one managed service instance owned by this run. */
  readonly service: ManagedPostgresService,
  /** The application's loopback origin. */
  readonly url: string,
}

interface E2EState {
  database: Database | null,
  ownerDatabase: PostgresDatabase | null,
  server: Server | null,
  service: ManagedPostgresService | null,
}

let environment: E2EEnvironment | null = null
let preparing: Promise<E2EEnvironment> | null = null
let disposing: Promise<void> | null = null
let disposed = false
let state: E2EState | null = null

/** Stop further acquisition after teardown begins. */
function assertNotDisposed(): void {
  if (disposed) throw new Error('Basis: E2E environment was disposed during preparation')
}

/**
 * Resolve the reviewed migration directory for one E2E application.
 *
 * A present committed manifest always wins. Only when it is absent does the
 * disposable E2E application get to provide a root `release.ts` preparation
 * function; generated artifacts are serialized into a run-scoped temp directory.
 * @param root - Application project root.
 * @param owner - Prepared owner capability.
 * @returns The migration directory for the pure application-model loader.
 */
async function resolveMigrations(root: string, owner: OwnerDatabase): Promise<string> {
  const committed = join(root, 'migrations')
  if (existsSync(join(committed, 'manifest.json'))) return committed

  const releasePath = join(root, 'release.ts')
  if (!existsSync(releasePath)) {
    throw new Error(
      `Basis: expected ${join(committed, 'manifest.json')} or ${releasePath} for the E2E application`,
    )
  }
  const module = await import(pathToFileURL(releasePath).href) as {
    prepareMigrations?: (directory: string, owner: OwnerDatabase) => Promise<void> | void,
  }
  if (typeof module.prepareMigrations !== 'function') {
    throw new Error(`Basis: expected ${releasePath} to export prepareMigrations(directory, owner)`)
  }
  const directory = tempDirectory('e2e-migrations')
  await module.prepareMigrations(directory, owner)
  return directory
}

/**
 * Prepare the one run-owned E2E environment.
 * @returns The prepared environment.
 */
async function prepare(): Promise<E2EEnvironment> {
  const installation = tempDirectory('e2e')
  const current: E2EState = {
    database: null,
    ownerDatabase: null,
    server: null,
    service: null,
  }
  state = current
  assertNotDisposed()

  const root = process.cwd()
  const graph = await loadApplicationGraph(root)
  assertNotDisposed()

  const service = new ManagedPostgresService({ installation })
  current.service = service
  const database = createDatabase({
    authorization: true,
    entities: graph.definitions,
    schema: graph.schema,
    service,
  })
  current.database = database
  await database.connect()
  const ownerDatabase = new PostgresDatabase(await service.ownerUrl(), graph.definitions)
  current.ownerDatabase = ownerDatabase
  await ownerDatabase.connect()
  assertNotDisposed()

  const model = await loadApplicationModel(root, {
    graph,
    migrations: await resolveMigrations(root, ownerDatabase),
  })
  assertNotDisposed()

  await database.asOwner(async owner => {
    for (const artifact of model.release.migrations) {
      await DDL.apply(owner.sql, artifact)
      const readiness = await DDL.readiness(owner.sql, artifact)
      if (!readiness.ready) {
        throw new Error(
          `Basis: E2E schema readiness failed for ${artifact.version}: ` +
            readiness.discrepancies.join('; '),
        )
      }
    }
  })
  assertNotDisposed()

  const module = await import(pathToFileURL(join(root, 'src', 'serve.ts')).href) as {
    server?: Server,
  }
  if (module.server === undefined) {
    throw new Error(`Basis: expected ${join(root, 'src', 'serve.ts')} to export a Server`)
  }

  const server = module.server
  current.server = server
  server.start(
    { hmr: false, hostname: '127.0.0.1', port: 0, signals: false },
    { artifact: model.artifact, database, execution: true },
  )
  assertNotDisposed()
  await server.ready()
  await prepareBrowser()

  const url = `http://127.0.0.1:${server.port ?? 0}`
  environment = {
    artifact: model.artifact,
    database,
    graph,
    ownerDatabase,
    server,
    service,
    url,
  }
  return environment
}

/**
 * Prepare the run-owned E2E environment exactly once.
 * @returns The prepared environment.
 */
export async function prepareE2E(): Promise<E2EEnvironment> {
  if (environment !== null) return environment
  if (disposed) throw new Error('Basis: E2E environment was already disposed')
  if (preparing === null) preparing = prepare()
  return await preparing
}

/**
 * Dispose the run-owned E2E environment exactly once.
 *
 * Preparation is allowed to settle before disposal so a partial server is
 * recorded and stopped. Every cleanup operation is attempted; the exact
 * service instance, container, and volume are removed even after failures.
 * Temp-directory ownership removes the installation files.
 * @returns A promise that settles when disposal finishes.
 */
export function disposeE2E(): Promise<void> {
  if (disposing !== null) return disposing
  disposed = true
  disposing = (async () => {
    const pending = preparing
    if (pending !== null) await pending.catch(() => undefined)
    const current = state
    if (current === null) return

    const errors: Error[] = []
    const ownsDatabase = current.server !== null && current.server.db === current.database
    if (current.server !== null) {
      await cleanupStep('server shutdown', () => current.server?.shutdown(), errors)
    }
    if (current.database !== null && !ownsDatabase) {
      await cleanupStep('database shutdown', () => current.database?.close(), errors)
    }
    if (current.ownerDatabase !== null) {
      await cleanupStep('owner database shutdown', () => current.ownerDatabase?.close(), errors)
    }
    if (current.service !== null) {
      await cleanupStep(
        'managed PostgreSQL container removal',
        () => current.service?.removeContainer(),
        errors,
      )
      await cleanupStep(
        'managed PostgreSQL volume removal',
        () => current.service?.removeVolume(),
        errors,
      )
    }

    environment = null
    state = null
    if (errors.length > 0) {
      throw new AggregateError(errors, `Basis: ${errors.length} E2E cleanup operation(s) failed`)
    }
  })()
  return disposing
}

/**
 * Read the already-prepared E2E environment.
 * @returns The prepared environment.
 * @throws {Error} When the E2E lane did not prepare the environment.
 */
export function preparedE2E(): E2EEnvironment {
  if (environment === null) {
    throw new Error(
      'Basis: the E2E environment is not prepared. Run E2E tests with bun basis test e2e.',
    )
  }
  return environment
}
