import { Logger } from 'basis/logger'
import { randomUUID } from 'node:crypto'
import type { Page } from 'playwright'
import type { Database, DatabaseTransaction, OwnerDatabase, QueryOptions } from '../server/source/Database'
import type { Graph } from '../server/source/Graph'
import type { CreateResult, DeleteOptions, DeleteResult, EditResult, MutationFilter, MutationRecord, MutationValues, UpsertResult } from '../server/source/Mutation'
import type { Server } from '../server/source/Server'
import { currentTestScope, registerTestScope, runTestScope } from '../server/source/TestScope'
import type { VisitOptions } from './application'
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
  readonly visit: {
    <T>(path: string, work: (page: Page) => Promise<T> | T): Promise<T>,
    <T>(path: string, options: VisitOptions, work: (page: Page) => Promise<T> | T): Promise<T>,
  },
}

/** One started server shared by a factory for the run. */
interface RunningServer {
  queue: Promise<void>,
  server: Server,
  url: string,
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
      const token = randomUUID()
      const unregister = registerTestScope(token, db)
      const visit = createVisit(running.url, { 'x-basis-test-scope': token })
      try {
        return await runTestScope(token, () => work({
          db,
          request: (path, init) => runTestScope(token, () => running.server.handle(
            new Request(new URL(path, running.url), init),
          ) as Promise<Response>),
          visit,
        }))
      } finally {
        unregister()
      }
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
  const database = new ServerDatabase()
  const server = factory().testDatabase(database).start({
    hostname: '127.0.0.1',
    logger: new Logger({ silent: true }),
    port: 0,
  })
  await server.ready()
  const url = `http://127.0.0.1:${server.port ?? 0}`
  registerRunCleanup(() => server.shutdown())
  return {
    queue: Promise.resolve(),
    server,
    url,
  }
}

/** Stable server database identity delegating to the active per-test scope. */
class ServerDatabase implements Database {
  get closed(): boolean {
    return false
  }

  get sql(): Database['sql'] {
    return this.#current().sql
  }

  asOwner<T>(work: (owner: OwnerDatabase) => Promise<T>): Promise<T> {
    return (this.#current() as unknown as Database).asOwner(work)
  }

  close(): Promise<void> {
    return Promise.resolve()
  }

  connect(): Promise<void> {
    return Promise.resolve()
  }

  create<RecordShape extends MutationRecord = MutationRecord>(
    target: string,
    values: MutationValues | Iterable<MutationValues>,
  ): Promise<RecordShape | CreateResult> {
    return this.#current().create(target, values as MutationValues) as Promise<RecordShape | CreateResult>
  }

  delete(entity: string, filter: MutationFilter, options?: DeleteOptions): Promise<DeleteResult> {
    return this.#current().delete(entity, filter, options)
  }

  edit(entity: string, filter: MutationFilter, changes: MutationValues): Promise<EditResult> {
    return this.#current().edit(entity, filter, changes)
  }

  query<T = Record<string, unknown>>(entity: string, options: QueryOptions): Promise<T[]> {
    return this.#current().query<T>(entity, options)
  }

  tx<T>(callback: (tx: DatabaseTransaction) => T | Promise<T>): Promise<T> {
    return this.#current().tx(callback)
  }

  upsert(entity: string, filter: MutationFilter, values: MutationValues): Promise<UpsertResult> {
    return this.#current().upsert(entity, filter, values)
  }

  #current(): OwnerDatabase {
    const database = currentTestScope()
    if (!database) throw new Error('Database-backed server request requires an active test scope')
    return database
  }
}
