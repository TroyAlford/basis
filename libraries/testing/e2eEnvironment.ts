import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadApplicationModel } from '../server/source/ApplicationModel'
import type { Database } from '../server/source/Database'
import { createDatabase, PostgresDatabase } from '../server/source/Database'
import type { Graph } from '../server/source/Graph'
import { ManagedPostgresService } from '../server/source/ManagedPostgresService'
import type { MigrationArtifact } from '../server/source/Schema'
import { DDL } from '../server/source/Schema'
import type { Server } from '../server/source/Server'
import { bindServerDatabase } from '../server/source/Server'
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
  /** The in-process application server. */
  readonly server: Server,
  /** The application's loopback origin. */
  readonly url: string,
}

interface E2EState {
  database: Database | null,
  readonly installation: string,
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
 * Prepare the one run-owned E2E environment.
 * @returns The prepared environment.
 */
async function prepare(): Promise<E2EEnvironment> {
  const installation = tempDirectory(`e2e-${process.pid}-${randomUUID()}`)
  const current: E2EState = {
    database: null,
    installation,
    server: null,
    service: null,
  }
  state = current
  assertNotDisposed()

  const root = process.cwd()
  const model = await loadApplicationModel(root)
  assertNotDisposed()

  const service = new ManagedPostgresService({ installation })
  current.service = service
  const connection = await service.ensure(true)
  const ownerDatabase = new PostgresDatabase(connection.ownerUrl)
  try {
    await ownerDatabase.connect()
    const appRole = model.artifact.appRole
    const schema = model.artifact.schema
    if (appRole !== undefined && schema !== undefined) {
      const quotedRole = `"${appRole.replaceAll('"', '""')}"`
      const quotedSchema = `"${schema.replaceAll('"', '""')}"`
      // The single E2E preload owns the canonical application schema search path.
      // eslint-disable-next-line @basis/no-test-database-isolation-framework
      await ownerDatabase.sql.unsafe(
        `ALTER ROLE ${quotedRole} SET search_path TO ${quotedSchema}, public, basis, pg_temp`,
      ).simple()
    }
  } finally {
    await ownerDatabase.close()
  }
  const database = createDatabase({
    authorization: true,
    entities: model.graph.definitions,
    service,
  })
  current.database = database
  await database.connect()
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
  bindServerDatabase(server, {
    artifact: model.artifact,
    database,
    graph: model.graph,
  })
  server.start({ hmr: false, hostname: '127.0.0.1', port: 0, signals: false })
  assertNotDisposed()
  await server.ready()
  await prepareBrowser()

  const url = `http://127.0.0.1:${server.port ?? 0}`
  environment = {
    artifact: model.artifact,
    database,
    graph: model.graph,
    server,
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
  if (preparing === null) {
    preparing = prepare()
    void preparing.catch(() => {
      preparing = null
    })
  }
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
    if (current.server !== null) {
      await cleanupStep('server shutdown', () => current.server?.shutdown(), errors)
    } else if (current.database !== null) {
      await cleanupStep('database shutdown', () => current.database?.close(), errors)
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
