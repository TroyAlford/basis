import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadApplicationModel } from '../server/source/ApplicationModel'
import type { Database } from '../server/source/Database'
import { createDatabase } from '../server/source/Database'
import type { Graph } from '../server/source/Graph'
import { ManagedPostgresService } from '../server/source/ManagedPostgresService'
import type { MigrationArtifact } from '../server/source/Schema'
import { DDL } from '../server/source/Schema'
import type { Server } from '../server/source/Server'
import { bindServerDatabase } from '../server/source/Server'
import { prepareBrowser } from './browser'
import { registerRunCleanup } from './lifecycle'
import { tempDirectory } from './tempDirectory'

/** The prepared E2E environment shared by every E2E test in the run. */
export interface E2EEnvironment {
  /** The reviewed artifact already applied to the disposable database. */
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
  database?: Database,
  readonly installation: string,
  server?: Server,
}

let environment: E2EEnvironment | null = null
let preparing: Promise<E2EEnvironment> | null = null

/**
 * Resolve the canonical application composition root.
 *
 * Basis's own E2E fixture lives at `testing/e2e`; a consumer application uses
 * its project root. The fixture path is detected by its canonical server
 * composition, never by source contents.
 * @returns The application root.
 */
function applicationRoot(): string {
  const fixture = join(process.cwd(), 'testing', 'e2e')
  return existsSync(join(fixture, 'src', 'serve.ts')) ? fixture : process.cwd()
}

/**
 * Collect cleanup failures without stopping later cleanup.
 * @param label - Operation label.
 * @param operation - Cleanup operation.
 * @param errors - Collected failures.
 */
async function cleanupStep(
  label: string,
  operation: () => void | Promise<void>,
  errors: Error[],
): Promise<void> {
  try {
    await operation()
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    errors.push(new Error(`Basis: ${label} failed during E2E cleanup: ${detail}`, { cause: error }))
  }
}

/**
 * Prepare the one run-owned E2E environment.
 * @returns The prepared environment.
 */
async function prepare(): Promise<E2EEnvironment> {
  const installation = tempDirectory('e2e-')
  const state: E2EState = { installation }

  registerRunCleanup(async () => {
    const errors: Error[] = []
    await cleanupStep('server shutdown', async () => {
      state.server?.stop()
      await state.server?.shutdown()
    }, errors)
    await cleanupStep('database shutdown', async () => {
      await state.database?.close()
    }, errors)
    await cleanupStep('managed PostgreSQL container removal', async () => {
      const service = new ManagedPostgresService({ installation })
      await service.removeContainer()
    }, errors)
    await cleanupStep('managed PostgreSQL volume removal', async () => {
      const service = new ManagedPostgresService({ installation })
      await service.removeVolume()
    }, errors)
    await cleanupStep('installation removal', () => {
      rmSync(installation, { force: true, recursive: true })
    }, errors)
    if (errors.length > 0) {
      throw new AggregateError(errors, `Basis: ${errors.length} E2E cleanup operation(s) failed`)
    }
  })

  const root = applicationRoot()
  const model = await loadApplicationModel(root)
  const service = new ManagedPostgresService({ installation })
  const database = createDatabase({
    authorization: true,
    entities: model.graph.definitions,
    service,
  })
  state.database = database
  await database.connect()

  await database.asOwner(async owner => {
    const schema = model.artifact.schema
    if (schema !== undefined) {
      // The single E2E preload owns the canonical application schema from its reviewed artifact.
      // eslint-disable-next-line @basis/no-test-database-isolation-framework
      await owner.sql.unsafe(`CREATE SCHEMA IF NOT EXISTS "${schema.replaceAll('"', '""')}"`).simple()
    }
    await DDL.apply(owner.sql, model.artifact)
    const readiness = await DDL.readiness(owner.sql, model.artifact)
    if (!readiness.ready) {
      throw new Error(`Basis: E2E schema readiness failed: ${readiness.discrepancies.join('; ')}`)
    }
  })

  const module = await import(pathToFileURL(join(root, 'src', 'serve.ts')).href) as {
    server?: Server,
  }
  if (module.server === undefined) {
    throw new Error(`Basis: expected ${join(root, 'src', 'serve.ts')} to export a Server`)
  }
  const server = module.server
  bindServerDatabase(server, {
    artifact: model.artifact,
    database,
    graph: model.graph,
  })
  server.start({ hmr: false, hostname: '127.0.0.1', port: 0 })
  state.server = server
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
  if (preparing === null) {
    preparing = prepare()
    void preparing.catch(() => {
      preparing = null
    })
  }
  return await preparing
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
