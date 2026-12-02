import { Logger } from 'basis/logger'
import { AsyncLocalStorage } from 'node:async_hooks'
import type { DatabaseTransactionScope, OperationalDatabase } from '../server/source/Database'
import { PostgresDatabase } from '../server/source/Database'
import type { Graph } from '../server/source/Graph'
import { Graph as GraphModel } from '../server/source/Graph'
import type { Server } from '../server/source/Server'
import { TEST_DATABASE } from '../server/source/Server'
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

/** The fixture transaction active in the current async call tree. */
const activeScope = new AsyncLocalStorage<DatabaseTransactionScope>()

/** One started server shared by a factory for the run. */
interface RunningServer {
  graph: Graph,
  queue: Promise<void>,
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
      const scope = (db as PostgresDatabase).scope
      let pending = 0
      const drain = async (): Promise<void> => {
        const deadline = Date.now() + 5_000
        while (pending > 0) {
          if (Date.now() > deadline) throw new Error('withServer: request did not drain')
          await Bun.sleep(5)
        }
      }
      return await activeScope.run(scope, async () => {
        try {
          const result = await work({
            db,
            request: async (path, init) => {
              const target = new URL(path, running.url)
              if (target.origin !== running.url) {
                throw new Error('withServer: request path must stay on the fixture origin')
              }
              pending += 1
              try {
                return await running.server.handle(new Request(target, init)) as Response
              } finally {
                pending -= 1
              }
            },
          })
          await drain()
          return result
        } catch (error) {
          await drain().catch(() => undefined)
          throw error
        }
      })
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
      return current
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
  registerRunCleanup(() => server.shutdown())
  return {
    graph,
    queue: Promise.resolve(),
    server,
    url,
  }
}
