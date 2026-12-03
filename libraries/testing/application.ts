import { Logger } from 'basis/logger'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { get } from 'node:http'
import { join, resolve as resolvePath } from 'node:path'
import type { Page } from 'playwright'
import type { DatabaseTransactionScope, OperationalDatabase } from '../server/source/Database'
import { PostgresDatabase } from '../server/source/Database'
import type { Graph } from '../server/source/Graph'
import { Graph as GraphModel } from '../server/source/Graph'
import type { MigrationArtifact } from '../server/source/Schema'
import type { Server } from '../server/source/Server'
import { TEST_DATABASE, TEST_SCOPE } from '../server/source/Server'
import type { DatabaseFixture } from '../server/testing/DatabaseFixture'
import { useDatabaseFixture } from '../server/testing/DatabaseFixture'
import type { Viewport } from './browser'
import { withPage } from './browser'
import type { NetworkOptions } from './network'
import { installNetwork } from './network'
import type { WithDatabaseOptions } from './withDatabase'
import { withDatabase } from './withDatabase'

/** Options for {@link startApplication}. */
export interface StartApplicationOptions {
  /** Working directory for the server process. Defaults to `process.cwd()`. */
  cwd?: string,
  /** Run the development server so Bun owns HMR. Defaults to `false`. */
  development?: boolean,
  /** Path to the server entry module, relative to `cwd`. */
  entry: string,
  /** Extra environment for the server process. */
  env?: Record<string, string>,
  /** HTTP path polled for readiness. Defaults to `/api/health`. */
  readyPath?: string,
  /**
   * Decide whether a probed HTTP status means the application is ready.
   * Defaults to any 2xx or 3xx response. Error-state fixtures can accept a
   * known 5xx readiness response without bypassing the fixture lifecycle.
   */
  readyStatus?: (status: number) => boolean,
  /** Readiness timeout in milliseconds. Defaults to `30000`. */
  timeoutMs?: number,
}

/** Options for {@link ApplicationHandle.visit}. */
export interface VisitOptions extends NetworkOptions {
  /** Runs before navigation, for page setup such as `page.addInitScript(...)`. */
  init?: (page: Page) => unknown,
  /** Viewport override. */
  viewport?: Viewport,
}

/** A visit callback receiving the navigated page. */
export type VisitCallback<T> = (page: Page) => Promise<T> | T

/** A running application under test. */
export interface ApplicationHandle {
  /** Stop the application and return its child exit code; idempotent. */
  stop: () => Promise<number>,
  /** The base URL of the running application. */
  url: string,
  /**
   * Open a deterministic page at `path`, run a callback, then dispose it.
   *
   * Non-loopback requests are blocked unless allowed or stubbed, so a snapshot
   * cannot silently depend on a CDN. `options.init` runs before navigation.
   */
  visit: {
    <T>(path: string, fn: VisitCallback<T>): Promise<T>,
    <T>(path: string, options: VisitOptions, fn: VisitCallback<T>): Promise<T>,
  },
}

/** A reserved loopback port that must be released when its server stops. */
export interface PortReservation {
  /** The reserved port. */
  port: number,
  /** Release the reservation. */
  release: () => void,
}

/** Directory containing cross-process port reservations for this test host. */
const portLocks = join(process.cwd(), '.basis', 'test-ports')

/**
 * Whether a lock belongs to a process that has already exited.
 * @param file - The lock file.
 * @returns Whether the lock is stale.
 */
function stalePortLock(file: string): boolean {
  let pid: number
  try {
    pid = Number(readFileSync(file, 'utf8'))
  } catch {
    return true
  }
  if (!Number.isInteger(pid) || pid <= 0) return true
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH'
  }
}

/**
 * Reserve a free loopback port across test processes.
 * @returns The port and its release callback.
 */
export function reservePort(): PortReservation {
  mkdirSync(portLocks, { recursive: true })
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const probe = Bun.serve({
      fetch: () => new Response(null, { status: 204 }),
      hostname: '127.0.0.1',
      port: 0,
    })
    const { port } = probe
    probe.stop(true)
    const lock = join(portLocks, `${port}.lock`)
    try {
      const descriptor = openSync(lock, 'wx')
      writeFileSync(descriptor, String(process.pid))
      closeSync(descriptor)
      return {
        port,
        release: () => {
          try {
            unlinkSync(lock)
          } catch {
            // Another owner may already have removed a stale lock.
          }
        },
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'EEXIST') throw error
      if (stalePortLock(lock)) {
        try {
          unlinkSync(lock)
        } catch {
          // A concurrent process won the stale-lock cleanup race.
        }
      }
    }
  }
  throw new Error('unable to reserve a free loopback port')
}

/**
 * Probe a URL for an HTTP status, bypassing any test-global `fetch` shim.
 * @param url - URL to probe.
 * @returns The response status, or a rejection when the request fails.
 */
function httpStatus(url: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const request = get(url, response => {
      response.resume()
      resolve(response.statusCode ?? 0)
    })
    request.setTimeout(2_000, () => request.destroy(new Error('probe timeout')))
    request.on('error', reject)
  })
}

/**
 * Poll a URL until it answers successfully.
 * @param url - URL to poll.
 * @param timeoutMs - Readiness timeout.
 * @param output - Captured process output, included in the failure message.
 * @param ready - Predicate for an acceptable readiness status.
 */
async function waitForReady(
  url: string,
  timeoutMs: number,
  output: () => string,
  ready: (status: number) => boolean,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  let lastError = 'no response'

  while (Date.now() < deadline) {
    try {
      const status = await httpStatus(url)
      if (ready(status)) return
      lastError = `HTTP ${status}`
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error)
    }
    await Bun.sleep(100)
  }

  const tail = output().trim().split('\n').slice(-20).join('\n')
  throw new Error(
    `startApplication: ${url} was not ready within ${timeoutMs}ms (${lastError})` +
      (tail ? `\n--- server output ---\n${tail}` : ''),
  )
}

/**
 * Boot the application's server entry on an ephemeral loopback port.
 *
 * The entry is spawned as a child process (the same shape as a managed
 * deployment), so it can be the consumer's real server module. `HOST` and a
 * free `PORT` are injected; `NODE_ENV` defaults to `production` for
 * deterministic output and can be overridden through `env`.
 * @param options - Startup options.
 * @returns A handle with the base URL, an idempotent stop, and `visit`.
 */
export async function startApplication(
  options: StartApplicationOptions,
): Promise<ApplicationHandle> {
  let lastError: unknown
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await startApplicationOnce(options)
    } catch (error) {
      lastError = error
      const message = error instanceof Error ? error.message : String(error)
      if (!message.includes('exited before ready')) throw error
      await Bun.sleep(50)
    }
  }
  throw lastError
}

/**
 * Boot one application attempt.
 * @param options - Startup options.
 * @returns A handle with the base URL, an idempotent stop, and `visit`.
 */
async function startApplicationOnce(
  options: StartApplicationOptions,
): Promise<ApplicationHandle> {
  const {
    cwd = process.cwd(),
    development = false,
    entry,
    env = {},
    readyPath = '/api/health',
    readyStatus = status => status >= 200 && status < 400,
    timeoutMs = 30_000,
  } = options
  const reservation = reservePort()
  const { port } = reservation
  const proc = Bun.spawn([process.execPath, entry], {
    cwd,
    env: {
      ...process.env,
      ...env,
      HOST: '127.0.0.1',
      NODE_ENV: env.NODE_ENV ?? (development ? 'development' : 'production'),
      PORT: String(port),
    },
    stderr: 'pipe',
    stdout: 'pipe',
  })

  const decoder = new TextDecoder()
  let output = ''
  const drain = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
    for await (const chunk of stream) output += decoder.decode(chunk)
  }
  void drain(proc.stdout)
  void drain(proc.stderr)

  const url = `http://127.0.0.1:${port}`
  let exitCode: number | null = null
  let exit: Promise<number> | null = null
  const exited = proc.exited.then(code => {
    exitCode = code
    return code
  })
  const stop = async (): Promise<number> => {
    if (exit) return exit
    proc.kill()
    exit = exited
    const code = await exit
    reservation.release()
    return code
  }

  try {
    const ready = waitForReady(`${url}${readyPath}`, timeoutMs, () => output, readyStatus)
    void ready.catch(() => undefined)
    await Promise.race([
      ready,
      exited.then(code => {
        throw new Error(
          `startApplication: ${url} exited before ready (code ${code})` +
            (output.trim() ? `\n--- server output ---\n${output.trim()}` : ''),
        )
      }),
    ])
    /*
     * A different process can win the free port after the probe releases it.
     * If this child lost that race it exits immediately; retry with a new port
     * instead of handing the caller a dead URL.
     */
    await Bun.sleep(20)
    if (exitCode !== null) {
      throw new Error(
        `startApplication: ${url} exited before ready (code ${exitCode})` +
          (output.trim() ? `\n--- server output ---\n${output.trim()}` : ''),
      )
    }
  } catch (error) {
    await stop()
    throw error
  }

  return { stop, url, visit: createVisit(url) }
}

/**
 * Build the deterministic page visitor for one running application.
 * @param url - Base application URL.
 * @param scope - Optional fixture scope token bound to the exact origin.
 * @param scope.token - Fixture scope token.
 * @returns The visit function.
 */
function createVisit(
  url: string,
  scope: { readonly token: string } | null = null,
): ApplicationHandle['visit'] {
  return async <T>(
    path: string,
    optionsOrFn: VisitOptions | VisitCallback<T>,
    maybeFn?: VisitCallback<T>,
  ): Promise<T> => {
    const visitOptions: VisitOptions = typeof optionsOrFn === 'function' ? {} : optionsOrFn
    const callback = (typeof optionsOrFn === 'function' ? optionsOrFn : maybeFn) as VisitCallback<T>

    return await withPage(async page => {
      await installNetwork(page, {
        ...visitOptions,
        ...(scope === null ? {} : { scopeOrigin: url, scopeToken: scope.token }),
      })
      if (visitOptions.init) await visitOptions.init(page)
      await page.goto(`${url}${path}`, { waitUntil: 'load' })
      return await callback(page)
    }, { viewport: visitOptions.viewport })
  }
}

/** The normalized identity of one application fixture. */
interface ApplicationIdentity {
  /** Resolved application working directory. */
  readonly cwd: string,
  /** Effective server development mode. */
  readonly development: boolean,
  /** Resolved application entry. */
  readonly entry: string,
  /** Effective child environment. */
  readonly env: Readonly<Record<string, string>>,
}

/**
 * Build the normalized identity for one application.
 * @param options - Startup options.
 * @param cwd - Resolved working directory.
 * @param entry - Resolved entry.
 * @returns The normalized identity.
 */
function applicationIdentity(
  options: StartApplicationOptions,
  cwd: string,
  entry: string,
): ApplicationIdentity {
  return {
    cwd,
    development: options.development ?? false,
    entry,
    env: options.env ?? {},
  }
}

/**
 * Hash one normalized application identity.
 * @param identity - Normalized identity.
 * @returns A stable key.
 */
function applicationIdentityKey(identity: ApplicationIdentity): string {
  return createHash('sha256').update(JSON.stringify(identity)).digest('hex')
}

/*
 * Run-scoped application fixture.
 *
 * `startApplication` is the low-level primitive. `acquireApplication` memoises one
 * handle per application identity for the whole Bun test process; the testing
 * preload stops every handle at teardown, including after failures and
 * `SIGINT`/`SIGTERM`. No application server outlives the run.
 */

/** The `globalThis` property that holds the process-wide application registry. */
const REGISTRY_PROPERTY = '__basisTestingApplications'

/** One stable unstarted application factory receiving the installed Graph. */
export type ApplicationFactory<AppContext extends object = Record<string, never>> = (
  installedGraph: Graph,
) => Server<AppContext>

/** Options for one database-backed application test. */
export interface WithApplicationDatabaseOptions<
  AppContext extends object = Record<string, never>,
> extends Omit<WithDatabaseOptions, 'actor'> {
  /** Verified actor identity for direct database access, or null for anonymous. */
  readonly actor?: string | null,
  /** Stable module-level application factory. */
  readonly factory: ApplicationFactory<AppContext>,
  /** Graph installed for the fixture database and application. */
  readonly graph: Graph,
}

/** Options for one process-backed application test. */
export type WithApplicationProcessOptions = StartApplicationOptions

/** One of the two withApplication option shapes. */
export type WithApplicationOptions<AppContext extends object = Record<string, never>> =
  | WithApplicationDatabaseOptions<AppContext>
  | WithApplicationProcessOptions

/** Services supplied to one process-backed application callback. */
export interface WithApplicationProcessServices {
  /** Dispatch one request through the real application listener. */
  readonly request: (path: string, init?: RequestInit) => Promise<Response>,
  /** Base URL of the running application. */
  readonly url: string,
  /** Visit one path with the shared deterministic browser fixture. */
  readonly visit: WithApplicationServices['visit'],
}

/** Services supplied to one application test callback. */
export interface WithApplicationServices<AppContext extends object = Record<string, never>> {
  /** The scoped fixture database backing the running application. */
  readonly db: OperationalDatabase,
  /** Dispatch one request through the real application listener. */
  readonly request: (path: string, init?: RequestInit) => Promise<Response>,
  /** The running application server. */
  readonly server: Server<AppContext>,
  /** Base URL of the running application. */
  readonly url: string,
  /** Visit one path with the shared deterministic browser fixture. */
  readonly visit: {
    <T>(path: string, work: (page: Page) => Promise<T> | T): Promise<T>,
    <T>(path: string, options: VisitOptions, work: (page: Page) => Promise<T> | T): Promise<T>,
  },
}

/** One immutable per-test application scope record. */
interface ApplicationScopeRecord {
  /** Whether this record still accepts work. */
  active: boolean,
  /** Scoped database capability for the test. */
  readonly database: PostgresDatabase,
  /** Work currently in flight. */
  readonly pending: Set<Promise<unknown>>,
  /** Opaque listener token. */
  readonly token: string,
}

/** Per-server binding for the active application test scope. */
class ApplicationScope {
  readonly #als = new AsyncLocalStorage<ApplicationScopeRecord>()
  #record: ApplicationScopeRecord | null = null
  origin: string

  /**
   * Create the request binding for one application listener.
   * @param origin - Exact application origin.
   */
  constructor(origin: string) {
    this.origin = origin
  }

  /**
   * Begin one immutable application test scope.
   * @param database - Scoped fixture database capability.
   * @returns The scope record.
   */
  begin(database: PostgresDatabase): ApplicationScopeRecord {
    if (this.#record?.active) throw new Error('withApplication: the previous scope is still active')
    const record: ApplicationScopeRecord = {
      active: true,
      database,
      pending: new Set(),
      token: randomUUID(),
    }
    this.#record = record
    return record
  }

  /**
   * The root for the exact live record in this application's call tree.
   * @param record - Expected record.
   * @returns The root, or undefined when the record is not current and live.
   */
  rootFor(record: ApplicationScopeRecord): DatabaseTransactionScope | undefined {
    const current = this.#als.getStore()
    return current === record && record === this.#record && record.active
      ? record.database.scope
      : undefined
  }

  /**
   * The root of the current live record.
   * @returns The root, or undefined outside the callback.
   */
  currentRoot(): DatabaseTransactionScope | undefined {
    const record = this.#als.getStore()
    return record && record === this.#record && record.active ? record.database.scope : undefined
  }

  /**
   * Mark one record closed so late work fails closed.
   * @param record - Record to close.
   */
  close(record: ApplicationScopeRecord): void {
    if (record === this.#record) record.active = false
  }

  /**
   * Wait for every owned unit in one record to settle.
   * @param record - Record to drain.
   * @returns A promise that resolves once no work remains.
   */
  async drained(record: ApplicationScopeRecord): Promise<void> {
    const timeout = Bun.sleep(5_000).then(() => {
      throw new Error('withApplication: request did not drain')
    })
    await Promise.race([
      Promise.allSettled([...record.pending]),
      timeout,
    ])
  }

  /**
   * Run work under one exact live record.
   * @param record - Expected record.
   * @param work - Request work.
   * @returns The work result.
   */
  async run<T>(record: ApplicationScopeRecord, work: () => T | Promise<T>): Promise<T> {
    if (record !== this.#record || !record.active) {
      throw new Error('Test application scope is missing or expired')
    }
    const pending = this.#als.run(record, async () => await work()) as Promise<T>
    record.pending.add(pending)
    try {
      return await pending
    } finally {
      record.pending.delete(pending)
    }
  }

  /**
   * Bind one listener request to the active scope.
   * @param request - Incoming request.
   * @param work - Dispatch work.
   * @returns The dispatch result.
   */
  runRequest = async <T>(request: Request, work: () => T | Promise<T>): Promise<T> => {
    try {
      const record = this.#als.getStore()
      if (record && record === this.#record && record.active) return await work()
      const token = request.headers.get('x-basis-test-scope')
      if (!token) throw new Error('Database-backed application request requires an active test scope')
      if (new URL(request.url).origin !== this.origin) {
        throw new Error('Test application scope token is only valid on the fixture origin')
      }
      const current = this.#record
      if (!current || !current.active || token !== current.token) {
        throw new Error('Test application scope is missing or expired')
      }
      return await this.run(current, work)
    } catch (error) {
      return new Response(error instanceof Error ? error.message : String(error), {
        status: 500,
      }) as T
    }
  }
}

/** One cached in-process database-backed application. */
interface InProcessApplication {
  /** Stable factory identity. */
  readonly factory: ApplicationFactory,
  /** Serialize callbacks against this shared application. */
  queue: Promise<void>,
  /** The active request scope. */
  readonly scope: ApplicationScope,
  /** The application listener. */
  readonly server: Server,
  /** Stop the application. */
  readonly stop: () => Promise<void>,
  /** Base URL of the running application. */
  readonly url: string,
}

/** One cached application handle. */
type CachedApplication = ApplicationHandle | InProcessApplication

/**
 * Run one database-backed application test against the shared fixture transaction.
 * @param options - Factory, Graph, actor, and setup.
 * @param work - Work receiving the database, request, and browser helpers.
 * @returns The callback result after rollback.
 */
/**
 * Run one application callback against a process-backed or database-backed app.
 * @param options - Process entry or database-backed factory options.
 * @param work - Callback receiving the shared services.
 * @returns The callback result.
 */
export function withApplication<T>(
  options: WithApplicationProcessOptions,
  work: (services: WithApplicationProcessServices) => Promise<T>,
): Promise<T>
export function withApplication<T, AppContext extends object = Record<string, never>>(
  options: WithApplicationDatabaseOptions<AppContext>,
  work: (services: WithApplicationServices<AppContext>) => Promise<T>,
): Promise<T>
export async function withApplication<T, AppContext extends object = Record<string, never>>(
  options: WithApplicationOptions<AppContext>,
  work: ((services: WithApplicationServices<AppContext>) => Promise<T>)
    | ((services: WithApplicationProcessServices) => Promise<T>),
): Promise<T> {
  if ('entry' in options) {
    const app = await acquireApplication(options)
    return await (work as (services: WithApplicationProcessServices) => Promise<T>)({
      request: async (path, init) => {
        const target = new URL(path, app.url)
        if (target.origin !== app.url) {
          throw new Error('withApplication: request path must stay on the fixture origin')
        }
        return await fetch(target, init)
      },
      url: app.url,
      visit: app.visit,
    })
  }
  return await withApplicationDatabase(options, work as (services: WithApplicationServices<AppContext>) => Promise<T>)
}

/**
 * Run one database-backed application callback.
 * @param options - Factory, Graph, actor, and setup.
 * @param work - Callback receiving the shared services.
 * @returns The callback result.
 */
async function withApplicationDatabase<T, AppContext extends object = Record<string, never>>(
  options: WithApplicationDatabaseOptions<AppContext>,
  work: (services: WithApplicationServices<AppContext>) => Promise<T>,
): Promise<T> {
  const fixture = await useDatabaseFixture('application')
  const info = await fixture.schemaInfo(options.graph.definitions, {
    appRole: 'basis_app',
    graph: options.graph,
  })
  const { artifact, schema } = info
  const installedGraph = info.graph ?? new GraphModel({ ...options.graph.toJSON(), schema })
  if (!artifact) throw new Error('withApplication: the installed schema has no reviewed artifact')
  const app = await applicationFor(
    options.factory as unknown as ApplicationFactory,
    installedGraph,
    schema,
    fixture,
    artifact,
  )
  const previous = app.queue
  let release!: () => void
  app.queue = new Promise<void>(resolve => {
    release = () => resolve()
  })
  await previous
  try {
    return await withDatabase(`application:${schema}`, async db => {
      const record = app.scope.begin(db as PostgresDatabase)
      const token = record.token
      try {
        const visit = createVisit(app.url, { token })
        return await app.scope.run(record, async () => await work({
          db,
          request: async (path, init) => {
            const target = new URL(path, app.url)
            if (target.origin !== app.url) {
              throw new Error('withApplication: request path must stay on the fixture origin')
            }
            return await app.scope.run(record, () => fetchScoped(target, init, app.url, token))
          },
          server: app.server as Server<AppContext>,
          url: app.url,
          visit: (async (path: string, optionsOrFn: unknown, maybeFn?: unknown) => (
            await app.scope.run(record, async () => {
              if (typeof optionsOrFn === 'function') return await visit(path, optionsOrFn as never)
              return await visit(path, optionsOrFn as never, maybeFn as never)
            })
          )) as WithApplicationServices<AppContext>['visit'],
        }))
      } finally {
        app.scope.close(record)
        await app.scope.drained(record)
      }
    }, {
      actor: options.actor ?? null,
      graph: options.graph,
      ...(options.setup === undefined ? {} : { setup: options.setup }),
    })
  } finally {
    release()
  }
}

/**
 * Fetch one URL with the fixture token only on the exact fixture origin.
 * @param url - Target URL.
 * @param init - Request initialization.
 * @param origin - Exact fixture origin.
 * @param token - Fixture token.
 * @returns The final response.
 */
async function fetchScoped(
  url: URL,
  init: RequestInit | undefined,
  origin: string,
  token: string,
): Promise<Response> {
  const headers = new Headers(init?.headers)
  const manual = init?.redirect === 'manual'
  let target = url
  for (let hop = 0; hop < 5; hop += 1) {
    if (target.origin !== origin) {
      throw new Error('withApplication: redirect left the fixture origin')
    }
    headers.set('x-basis-test-scope', token)
    const response = await fetch(target, {
      ...init,
      headers,
      redirect: 'manual',
    })
    if (manual) return response
    const location = response.headers.get('location')
    if (!location || response.status < 300 || response.status >= 400) return response
    target = new URL(location, target)
  }
  throw new Error('withApplication: too many redirects')
}

/**
 * Acquire one cached in-process application.
 * @param factory - Stable application factory.
 * @param graph - Installed Graph.
 * @param schema - Installed schema name.
 * @param fixture - Shared database fixture.
 * @param artifact - Reviewed migration artifact.
 * @returns The cached application.
 */
async function applicationFor(
  factory: ApplicationFactory,
  graph: Graph,
  schema: string,
  fixture: DatabaseFixture,
  artifact: MigrationArtifact,
): Promise<InProcessApplication> {
  const { inProcess, stopped } = registry()
  if (stopped) throw new Error('withApplication cannot start after applications were stopped')
  let byGraph = inProcess.get(factory)
  if (!byGraph) {
    byGraph = new Map()
    inProcess.set(factory, byGraph)
  }
  const existing = byGraph.get(schema)
  if (existing) return await existing
  const booting = startInProcessApplication(factory, graph, schema, fixture, artifact)
  byGraph.set(schema, booting)
  void booting.catch(() => byGraph?.delete(schema))
  return await booting
}

/**
 * Start one in-process application against the fixture transaction resolver.
 * @param factory - Stable application factory.
 * @param graph - Installed Graph.
 * @param schema - Installed schema name.
 * @param fixture - Shared database fixture.
 * @param artifact - Reviewed migration artifact.
 * @returns The running application.
 */
async function startInProcessApplication(
  factory: ApplicationFactory,
  graph: Graph,
  schema: string,
  fixture: DatabaseFixture,
  artifact: MigrationArtifact,
): Promise<InProcessApplication> {
  let lifecycleRoot: DatabaseTransactionScope | null = null
  const scope = new ApplicationScope('')
  const database = PostgresDatabase.scoped(
    () => {
      const root = scope.currentRoot() ?? lifecycleRoot
      if (!root) throw new Error('Database-backed application request requires an active test scope')
      return root
    },
    graph.definitions,
    schema,
  )
  const server = factory(graph)
    .migration(artifact)[TEST_DATABASE](database)
  server[TEST_SCOPE](scope.runRequest)
  await fixture.database.tx(async root => {
    lifecycleRoot = root as DatabaseTransactionScope
    try {
      server.start({
        hmr: false,
        hostname: '127.0.0.1',
        logger: new Logger({ silent: true }),
        port: 0,
      })
      await server.ready()
    } finally {
      lifecycleRoot = null
    }
  })
  const url = `http://127.0.0.1:${server.port ?? 0}`
  scope.origin = url
  return {
    factory,
    queue: Promise.resolve(),
    scope,
    server,
    stop: async () => {
      await fixture.database.tx(async root => {
        lifecycleRoot = root as DatabaseTransactionScope
        try {
          await server.shutdown()
        } finally {
          lifecycleRoot = null
        }
      })
    },
    url,
  }
}

interface ApplicationRegistry {
  /** Handles being booted or already running, keyed by application identity. */
  handles: Map<string, Promise<CachedApplication>>,
  /** In-process applications grouped by stable factory identity. */
  inProcess: Map<ApplicationFactory, Map<string, Promise<InProcessApplication>>>,
  /** Whether teardown has run; guards the idempotent stop and post-stop boots. */
  stopped: boolean,
}

/**
 * The process-wide registry, created on first use.
 * @returns The shared registry.
 */
function registry(): ApplicationRegistry {
  const scope = globalThis as unknown as Record<string, unknown>
  const existing = scope[REGISTRY_PROPERTY] as ApplicationRegistry | undefined
  if (existing) return existing

  const created: ApplicationRegistry = { handles: new Map(), inProcess: new Map(), stopped: false }
  scope[REGISTRY_PROPERTY] = created
  return created
}

/**
 * Boot one application for this test run.
 *
 * Every test file in the run shares the process-local handle; the testing
 * preload stops it at teardown, including after failures and `SIGINT`/`SIGTERM`.
 *
 * The identity is the **resolved** `(cwd, entry)` plus the environment and
 * development mode, so equivalent entry spellings address one application.
 * @param options - Startup options; `cwd` and `entry` identify the application.
 * @returns The shared application handle.
 * @throws {Error} When called after the process-local applications have been
 *   stopped, so a post-teardown caller cannot create a server the preload will
 *   not own.
 */
export async function acquireApplication(
  options: StartApplicationOptions,
): Promise<ApplicationHandle> {
  const { handles, stopped } = registry()
  if (stopped) {
    throw new Error(
      'acquireApplication cannot boot after the process-local applications were stopped',
    )
  }

  const cwd = resolvePath(options.cwd ?? process.cwd())
  const entry = resolvePath(cwd, options.entry)
  const identity = applicationIdentity(options, cwd, entry)
  const key = applicationIdentityKey(identity)
  const existing = handles.get(key)
  if (existing) return await existing as ApplicationHandle

  const booting = startApplication({
    ...options,
    cwd,
    development: identity.development,
    entry,
  }).then(handle => {
    const stop = handle.stop
    handle.stop = async () => {
      const code = await stop()
      /*
       * A stopped handle must not satisfy a later acquireApplication call. Test
       * files commonly share one application identity and can stop it before
       * another file asks for it in the same process.
       */
      if (handles.get(key) === booting) handles.delete(key)
      return code
    }
    return handle
  })
  handles.set(key, booting)

  try {
    return await booting
  } catch (error) {
    handles.delete(key)
    throw error
  }
}

/**
 * Stop every process-local application. Idempotent, so normal end-of-run
 * teardown and interruption handlers cannot double-stop.
 */
export async function stopApplications(): Promise<void> {
  const scope = registry()
  if (scope.stopped) return
  scope.stopped = true

  const pending: Promise<CachedApplication>[] = [...scope.handles.values()]
  for (const byGraph of scope.inProcess.values()) pending.push(...byGraph.values())
  scope.handles.clear()
  scope.inProcess.clear()
  await Promise.allSettled(pending.map(handle => handle.then(async app => {
    await app.stop()
  }, () => undefined)))
}
