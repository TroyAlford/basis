import { Logger } from 'basis/logger'
import type { Graph } from '../server/source/Graph'
import type { Server } from '../server/source/Server'
import type { ApplicationHandle } from './application'
import { createVisit } from './application'
import { registerRunCleanup } from './lifecycle'
import type { WithDatabaseContext, WithDatabaseOptions } from './withDatabase'
import { withDatabase } from './withDatabase'

/** One unstarted server factory. */
export type ServerFactory = () => Server

/** Options for one database-backed server test. */
export interface WithServerOptions extends Omit<WithDatabaseOptions, 'actor'> {
  /** Verified actor identity, or null for anonymous. */
  readonly actor?: string | null,
  /** Graph installed for the fixture database; must match the server factory. */
  readonly graph?: Graph,
}

/** Services supplied to one server test callback. */
export interface WithServerServices {
  /** The scoped fixture database backing the running server. */
  readonly db: WithDatabaseContext,
  /** Dispatch one request through the real server routing stack. */
  readonly request: (path: string, init?: RequestInit) => Promise<Response>,
  /** Visit one path with the shared deterministic browser fixture. */
  readonly visit: ApplicationHandle['visit'],
}

/** One started server shared by a factory for the run. */
interface RunningServer {
  queue: Promise<void>,
  server: Server,
  url: string,
  visit: ApplicationHandle['visit'],
}

const servers = new WeakMap<ServerFactory, Promise<RunningServer>>()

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
  options: WithServerOptions = {},
): Promise<T> {
  const running = await serverFor(factory)
  const previous = running.queue
  let release!: () => void
  running.queue = new Promise(resolve => {
    release = resolve
  })
  await previous
  try {
    return await withDatabase(label, async db => {
      running.server.testDatabase(db)
      return work({
        db,
        request: async (path, init) => running.server.handle(
          new Request(new URL(path, running.url), init),
        ) as Promise<Response>,
        visit: running.visit,
      })
    }, options)
  } finally {
    release()
  }
}

/**
 * Start one real server for an exact factory, once per run.
 * @param factory - Stable module-level unstarted server factory.
 * @returns The running server handle.
 */
async function serverFor(factory: ServerFactory): Promise<RunningServer> {
  let pending = servers.get(factory)
  if (!pending) {
    pending = startServer(factory)
    servers.set(factory, pending)
  }
  return pending
}

/**
 * Start and register cleanup for one shared server.
 * @param factory - Stable module-level unstarted server factory.
 * @returns The running server handle.
 */
async function startServer(factory: ServerFactory): Promise<RunningServer> {
  const server = factory().start({
    hostname: '127.0.0.1',
    logger: new Logger({ silent: true }),
    port: 0,
  })
  const running: RunningServer = {
    queue: Promise.resolve(),
    server,
    url: `http://127.0.0.1:${server.port ?? 0}`,
    visit: createVisit(`http://127.0.0.1:${server.port ?? 0}`),
  }
  registerRunCleanup(() => server.shutdown())
  return running
}
