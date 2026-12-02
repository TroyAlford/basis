import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { Logger } from 'basis/logger'
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import type { Page } from 'playwright'
import type { Database } from '../server/source/Database'
import { PostgresDatabase } from '../server/source/Database'
import type { Graph } from '../server/source/Graph'
import { Graph as GraphModel } from '../server/source/Graph'
import type { Server } from '../server/source/Server'
import { TEST_DATABASE, TEST_SCOPE } from '../server/source/Server'
import { registerDatabaseCleanup, useDatabaseFixture } from '../server/testing/DatabaseFixture'
import type { VisitOptions } from './application'
import { createVisit } from './application'
import type { WithDatabaseContext, WithDatabaseOptions } from './withDatabase'
import { withDatabase } from './withDatabase'

/** One unstarted server factory receiving the installed Graph. */
export type ServerFactory = (installedGraph: Graph) => Server

/** Options for one database-backed server test. */
export interface WithServerOptions extends Omit<WithDatabaseOptions, 'actor'> {
  /** Verified actor identity, or null for anonymous. */
  readonly actor?: string | null,
  /** Graph installed for the fixture database; must match the server factory. */
  readonly graph: Graph,
}

/** Services supplied to one server test callback. */
export interface WithServerServices {
  /** The scoped fixture database backing the running server. */
  readonly db: WithDatabaseContext,
  /** Dispatch one request through the real server routing stack. */
  readonly request: (path: string, init?: RequestInit) => Promise<Response>,
  /** Exact loopback origin of the shared server. */
  readonly url: string,
  /** Visit one path with the shared deterministic browser fixture. */
  readonly visit: {
    <T>(path: string, work: (page: Page) => Promise<T> | T): Promise<T>,
    <T>(path: string, options: VisitOptions, work: (page: Page) => Promise<T> | T): Promise<T>,
  },
}

/** The restricted fixture role installed by the shared database fixture. */
const FIXTURE_APP_ROLE = 'basis_app'

/** The test scope active in the current async call tree. */
const activeScope = new AsyncLocalStorage<TestScope>()

/** One active per-test scope bound to a shared server. */
class TestScope {
  #active = true
  #inflight = 0
  readonly database: PostgresDatabase
  readonly token = randomUUID()

  /**
   * Create one test scope.
   * @param database - The scoped fixture database capability.
   */
  constructor(database: PostgresDatabase) {
    this.database = database
  }

  /**
   * Whether this scope still accepts work.
   * @returns `true` until the scope closes.
   */
  get active(): boolean {
    return this.#active
  }

  /**
   * Run work under this scope, counting the request until it settles.
   * @param work - Request work.
   * @returns The work result.
   */
  async run<T>(work: () => T | Promise<T>): Promise<T> {
    if (!this.#active) throw new Error('Test database scope is missing or expired')
    this.#inflight += 1
    try {
      return await activeScope.run(this, work)
    } finally {
      this.#inflight -= 1
    }
  }

  /** Mark the scope closed so late work fails closed. */
  close(): void {
    this.#active = false
  }

  /**
   * Wait for every request already inside the scope to settle.
   * @returns A promise that resolves once no work remains.
   * @throws {Error} When work is still running after the drain timeout.
   */
  async drained(): Promise<void> {
    const deadline = Date.now() + 5_000
    while (this.#inflight > 0) {
      if (Date.now() > deadline) throw new Error('withServer: test scope did not drain')
      await Bun.sleep(5)
    }
  }
}

/** Scopes and request binding for one running server. */
class ServerScopes {
  readonly #scopes = new Map<string, TestScope>()
  readonly origin: string

  /**
   * Create the request scope registry for one server.
   * @param origin - Exact server origin allowed to carry scope tokens.
   */
  constructor(origin: string) {
    this.origin = origin
  }

  /**
   * Register one test scope on this server.
   * @param database - Scoped fixture database capability.
   * @returns The registered scope.
   */
  create(database: PostgresDatabase): TestScope {
    const scope = new TestScope(database)
    this.#scopes.set(scope.token, scope)
    return scope
  }

  /**
   * Remove one completed scope.
   * @param scope - Completed scope.
   */
  delete(scope: TestScope): void {
    this.#scopes.delete(scope.token)
  }

  /**
   * Bind one request to its active fixture scope.
   * @param request - Incoming request.
   * @param work - Dispatch work.
   * @returns The dispatch result.
   */
  run = async <T>(request: Request, work: () => T | Promise<T>): Promise<T> => {
    try {
      const current = activeScope.getStore()
      if (current) {
        if (!current.active) throw new Error('Test database scope is missing or expired')
        return await work()
      }
      const token = request.headers.get('x-basis-test-scope')
      if (!token) throw new Error('Database-backed server request requires an active test scope')
      let origin: string
      try {
        origin = new URL(request.url).origin
      } catch {
        throw new Error('Database-backed server request has an invalid origin')
      }
      if (origin !== this.origin) {
        throw new Error('Test database scope token is only valid on the fixture origin')
      }
      const scope = this.#scopes.get(token)
      if (!scope || !scope.active) throw new Error('Test database scope is missing or expired')
      return await scope.run(work)
    } catch (error) {
      return new Response(error instanceof Error ? error.message : String(error), {
        status: 500,
      }) as T
    }
  }
}

/** One started server shared by a factory for the run. */
interface RunningServer {
  graph: Graph,
  queue: Promise<void>,
  scopes: ServerScopes,
  server: Server,
  url: string,
}

const servers = new WeakMap<ServerFactory, Map<string, Promise<RunningServer>>>()

/**
 * Run one database-backed test against a real server and the shared fixture transaction.
 * @param label - Fixture acquisition label.
 * @param factory - Stable module-level unstarted server factory.
 * @param work - Work receiving the scoped database and real request helpers.
 * @param options - Graph, actor, and owner-run setup.
 * @returns The callback result after rollback.
 */
export async function withServer<T>(
  label: string,
  factory: ServerFactory,
  work: (services: WithServerServices) => Promise<T>,
  options: WithServerOptions,
): Promise<T> {
  const fixture = await useDatabaseFixture(label)
  const schema = await fixture.schemaFor(options.graph.definitions, {
    appRole: FIXTURE_APP_ROLE,
    graph: options.graph,
  })
  const installedGraph = new GraphModel({ ...options.graph.toJSON(), schema })
  GlobalRegistrator.unregister()
  try {
    const running = await serverFor(factory, fixture.database, installedGraph, schema)
    const previous = running.queue
    let release!: () => void
    running.queue = new Promise(resolve => {
      release = resolve
    })
    await previous
    try {
      return await withDatabase(label, async db => {
        const scope = running.scopes.create(db as PostgresDatabase)
        const token = scope.token
        const visit = createVisit(running.url, {
          headers: { 'x-basis-test-scope': token },
          origin: running.url,
        })
        try {
          return await work({
            db,
            request: async (path, init) => {
              const target = new URL(path, running.url)
              if (target.origin !== running.url) {
                throw new Error('withServer: request path must stay on the fixture origin')
              }
              return await scope.run(async () => await loopbackRequest(target, init, token))
            },
            url: running.url,
            visit,
          })
        } finally {
          scope.close()
          await scope.drained()
          running.scopes.delete(scope)
        }
      }, {
        actor: options.actor ?? null,
        graph: options.graph,
        ...(options.setup === undefined ? {} : { setup: options.setup }),
      })
    } finally {
      release()
    }
  } finally {
    GlobalRegistrator.register()
  }
}

/**
 * Send one real loopback HTTP request with the test token.
 * @param url - Exact target URL.
 * @param init - Request initialization.
 * @param token - Test scope token.
 * @returns The response.
 */
async function loopbackRequest(url: URL, init: RequestInit | undefined, token: string): Promise<Response> {
  const request = new Request(url, { ...init, headers: { ...init?.headers, 'x-basis-test-scope': token } })
  const body = request.body === null ? null : Buffer.from(await request.arrayBuffer())
  const headers: Record<string, string> = {}
  request.headers.forEach((value, name) => {
    headers[name] = value
  })
  return await new Promise((resolve, reject) => {
    const outgoing = httpRequest(url, {
      headers,
      method: request.method,
    }, incoming => {
      const chunks: Buffer[] = []
      incoming.on('data', chunk => chunks.push(chunk as Buffer))
      incoming.on('end', () => resolve(new Response(Buffer.concat(chunks), {
        headers: incoming.headers as Record<string, string>,
        status: incoming.statusCode,
      })))
      incoming.on('error', reject)
    })
    outgoing.on('error', reject)
    if (body) outgoing.write(body)
    outgoing.end()
  })
}

/**
 * Start one real server for an exact factory and Graph, once per run.
 * @param factory - Stable module-level unstarted server factory.
 * @param database - Connected fixture pool used for startup readiness.
 * @param graph - Installed Graph passed to the factory.
 * @param schema - Installed schema name.
 * @returns The running server handle.
 */
async function serverFor(
  factory: ServerFactory,
  database: Database,
  graph: Graph,
  schema: string,
): Promise<RunningServer> {
  let byGraph = servers.get(factory)
  if (!byGraph) {
    byGraph = new Map()
    servers.set(factory, byGraph)
  }
  const key = schema
  let pending = byGraph.get(key)
  if (!pending) {
    pending = startServer(factory, database, graph)
    byGraph.set(key, pending)
    void pending.catch(() => byGraph?.delete(key))
  }
  return await pending
}

/**
 * Start and register cleanup for one shared server.
 * @param factory - Stable module-level unstarted server factory.
 * @param database - Connected fixture pool used for startup readiness.
 * @param graph - Installed Graph passed to the factory.
 * @returns The running server handle.
 */
async function startServer(
  factory: ServerFactory,
  database: Database,
  graph: Graph,
): Promise<RunningServer> {
  const scoped = PostgresDatabase.dynamic(() => activeScope.getStore()?.database, database as PostgresDatabase)
  const server = factory(graph)[TEST_DATABASE](scoped)
  server.start({
    hmr: false,
    hostname: '127.0.0.1',
    logger: new Logger({ silent: true }),
    port: 0,
  })
  await server.ready()
  const url = `http://127.0.0.1:${server.port ?? 0}`
  const scopes = new ServerScopes(url)
  server[TEST_SCOPE](scopes.run)
  registerDatabaseCleanup(() => server.shutdown())
  return {
    graph,
    queue: Promise.resolve(),
    scopes,
    server,
    url,
  }
}
