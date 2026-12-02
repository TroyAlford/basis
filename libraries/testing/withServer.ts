import { Logger } from 'basis/logger'
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import type { OperationalDatabase } from '../server/source/Database'
import { PostgresDatabase } from '../server/source/Database'
import type { Graph } from '../server/source/Graph'
import { Graph as GraphModel } from '../server/source/Graph'
import type { Server } from '../server/source/Server'
import { TEST_DATABASE, TEST_SCOPE } from '../server/source/Server'
import { useDatabaseFixture } from '../server/testing/DatabaseFixture'
import { registerRunCleanup } from './lifecycle'
import type { WithDatabaseOptions } from './withDatabase'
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
  readonly db: OperationalDatabase,
  /** Dispatch one request through the real server routing stack. */
  readonly request: (path: string, init?: RequestInit) => Promise<Response>,
}

/** The restricted fixture role installed by the shared database fixture. */
const FIXTURE_APP_ROLE = 'basis_app'

/** The active fixture scope in the current async call tree. */
const activeScope = new AsyncLocalStorage<ServerScope>()

/** One server's active test scope and request binding. */
class ServerScope {
  #active = false
  #database: PostgresDatabase | null = null
  #inflight = 0
  #token: string | null = null
  readonly origin: string

  /**
   * Create the request scope for one server.
   * @param origin - Exact server origin allowed to carry scope tokens.
   */
  constructor(origin: string) {
    this.origin = origin
  }

  /**
   * The scoped database capability.
   * @returns The active fixture database.
   */
  get database(): PostgresDatabase {
    if (!this.#database) throw new Error('Test database scope is missing or expired')
    return this.#database
  }

  /**
   * Begin one test scope.
   * @param database - Scoped fixture database capability.
   * @returns The opaque test token.
   */
  begin(database: PostgresDatabase): string {
    if (this.#active) throw new Error('withServer: the previous test scope is still active')
    this.#active = true
    this.#database = database
    this.#inflight = 0
    this.#token = randomUUID()
    return this.#token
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

  /**
   * Bind one request to the active fixture scope.
   * @param request - Incoming request.
   * @param work - Dispatch work.
   * @returns The dispatch result.
   */
  runRequest = async <T>(request: Request, work: () => T | Promise<T>): Promise<T> => {
    try {
      const current = activeScope.getStore()
      if (current) {
        if (!current.#active) throw new Error('Test database scope is missing or expired')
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
      if (token !== this.#token || !this.#active) {
        throw new Error('Test database scope is missing or expired')
      }
      return await this.run(work)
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
  scope: ServerScope,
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
  const running = await serverFor(factory, installedGraph, schema)
  const previous = running.queue
  let release!: () => void
  running.queue = new Promise(resolve => {
    release = resolve
  })
  await previous
  try {
    return await withDatabase(label, async db => {
      running.scope.begin(db as PostgresDatabase)
      try {
        return await work({
          db,
          request: async (path, init) => {
            const target = new URL(path, running.url)
            if (target.origin !== running.url) {
              throw new Error('withServer: request path must stay on the fixture origin')
            }
            return await running.scope.run(() => running.server.handle(
              new Request(target, init),
            ) as Promise<Response>)
          },
        })
      } finally {
        running.scope.close()
        await running.scope.drained()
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
 * Start one real server for an exact factory and Graph, once per run.
 * @param factory - Stable module-level unstarted server factory.
 * @param graph - Installed Graph passed to the factory.
 * @param schema - Installed schema name.
 * @returns The running server handle.
 */
async function serverFor(
  factory: ServerFactory,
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
    pending = startServer(factory, graph, schema)
    byGraph.set(key, pending)
    void pending.catch(() => byGraph?.delete(key))
  }
  return await pending
}

/**
 * Start and register cleanup for one shared server.
 * @param factory - Stable module-level unstarted server factory.
 * @param graph - Installed Graph passed to the factory.
 * @param schema - Installed schema name.
 * @returns The running server handle.
 */
async function startServer(
  factory: ServerFactory,
  graph: Graph,
  schema: string,
): Promise<RunningServer> {
  const database = PostgresDatabase.scoped(
    () => {
      const current = activeScope.getStore()
      if (!current) throw new Error('Database-backed server request requires an active test scope')
      return current.database.scope
    },
    graph.definitions,
    schema,
  )
  const server = factory(graph)[TEST_DATABASE](database)
  server.start({
    hmr: false,
    hostname: '127.0.0.1',
    logger: new Logger({ silent: true }),
    port: 0,
  })
  await server.ready()
  const url = `http://127.0.0.1:${server.port ?? 0}`
  const scope = new ServerScope(url)
  server[TEST_SCOPE](scope.runRequest)
  registerRunCleanup(() => server.shutdown())
  return {
    graph,
    queue: Promise.resolve(),
    scope,
    server,
    url,
  }
}
