import { runAsync } from 'basis/utilities'
import type { TransactionSQL } from 'bun'
import { SQL } from 'bun'
import { currentActor } from './ActorContext'
import type { EntityDefinitions } from './EntityDefinitions'
import { ManagedPostgresService } from './ManagedPostgresService'
import type { CreateResult, DeleteOptions, DeleteResult, EditResult, MutationDatabase, MutationFilter, MutationRecord, MutationTargetRecord, MutationValues, UpsertResult } from './Mutation'
import { MutationLifecycle, mutationRunner, snapshotWrittenSubjects, validateTransactionState } from './Mutation'
import { compilePolymorphicQuery } from './PolymorphicQuery'
import type { Filter } from './Predicate'
export { managedDatabaseIdentity } from './ManagedPostgresService'
import type { OrderBy } from './SQL'

/** A transaction-scoped SQL client with the Graph mutation vocabulary. */
export interface DatabaseTransactionExtensions {
  /** Query one canonical entity on this transaction's connection and actor. */
  query<T = Record<string, unknown>>(entity: string, options: QueryOptions): Promise<T[]>,
  /** Abort the transaction and resolve its `db.tx`/`test` wrapper without committing. */
  rollback(): never,
  /** Run work inside one savepoint, rolling it back and rethrowing on failure. */
  readonly savepoint: {
    <T>(work: (tx: DatabaseTransaction) => T | Promise<T>): Promise<T>,
    <T>(name: string, work: (tx: DatabaseTransaction) => T | Promise<T>): Promise<T>,
  },
  /** Run work and always roll back the enclosing transaction, returning its result. */
  test: <T>(work: (tx: DatabaseTransaction) => T | Promise<T>) => Promise<T>,
}

/** A transaction-scoped SQL client with the Graph mutation vocabulary. */
export type DatabaseTransaction = TransactionSQL & MutationDatabase & DatabaseTransactionExtensions

/** Internal signal used to roll back and return a caller result. */
export class RollbackSignal {
  /** Result to resolve the enclosing transaction wrapper with. */
  readonly value: unknown

  /**
   * Create one rollback signal.
   * @param value - Caller-visible result.
   */
  constructor(value?: unknown) {
    this.value = value
  }
}

/** The pool defaults used by the managed PostgreSQL connection. */
const POOL_DEFAULTS = {
  connectionTimeout: 10,
  idleTimeout: 30,
  max: 10,
}

/** How long to wait for the managed container to accept connections. */
const READY_TIMEOUT_MS = 60_000
/** How often to poll the managed container's readiness. */
const READY_POLL_MS = 200

/** One narrow privileged provisioning connection. */
export interface AdminConnection {
  /** Closes the privileged connection. */
  close(): Promise<void>,
  /** The privileged connection's SQL capability. */
  readonly sql: SQL,
}

/** Options for a server-owned database capability. */
export interface DatabaseOptions {
  /** Managed PostgreSQL image; defaults to `postgres:17-alpine`. */
  image?: string,
}

/** Internal options used only when the server wires a canonical Graph into the managed database. */
export interface ManagedDatabaseOptions extends DatabaseOptions {
  /** Enable restricted application-role provisioning and RLS-ready operation. */
  authorization?: boolean,
  /** Canonical entity definitions owned by the application Graph. */
  entities?: EntityDefinitions,
}

/** Options for a root entity query. */
export interface QueryOptions {
  /** Effective scalar, scalar-array, JSON, collection, or singular-reference paths to project. */
  fields: readonly string[],
  /** Maximum rows to return; defaults to 25, or `null` for unlimited. */
  limit?: number | null,
  /** Rows to skip; defaults to 0. */
  offset?: number,
  /** Explicit root-field ordering, single or multi-level. */
  orderBy?: OrderBy,
  /** Single-field equality shorthand, explicit filter tree, or string query expression. */
  where?: Filter | Readonly<Record<string, unknown>> | string,
}

/** A compiled entity query and its ordered parameter values. */
export interface CompiledEntityQuery {
  /** Convert one flat SQL row into the requested nested projection. */
  readonly hydrate: (row: Record<string, unknown>) => Record<string, unknown>,
  /** Complete SQL statement. */
  readonly sql: string,
  /** Values bound to `$1`, `$2`, … in order. */
  readonly values: readonly unknown[],
}

/** A prepared query. */
interface PreparedEntityQuery {
  /** Convert one flat SQL row into the requested nested projection. */
  readonly hydrate: (row: Record<string, unknown>) => Record<string, unknown>,
  /** Complete SQL statement and ordered bindings. */
  readonly query: Omit<CompiledEntityQuery, 'hydrate'>,
}

/**
 * Compile one entity query without executing it.
 * @param entities - Canonical entity definitions.
 * @param entity - Exact canonical entity name.
 * @param options - Query options.
 * @returns The complete SQL and ordered bindings.
 * @throws {Error} When the entity or query is invalid.
 */
export function compileEntityQuery(
  entities: EntityDefinitions,
  entity: string,
  options: QueryOptions,
): CompiledEntityQuery {
  const prepared = prepareEntityQuery(entities, entity, options)
  const compiled = { ...prepared.query } as CompiledEntityQuery
  Object.defineProperty(compiled, 'hydrate', { enumerable: false, value: prepared.hydrate })
  return compiled
}

/**
 * Prepare one entity query for execution.
 * @param entities - Canonical entity definitions.
 * @param entity - Exact canonical entity name.
 * @param options - Query options.
 * @returns The compiled query and hydration metadata.
 */
function prepareEntityQuery(
  entities: EntityDefinitions,
  entity: string,
  options: QueryOptions,
): PreparedEntityQuery {
  const definition = entities.entity(entity)
  if (!definition) throw new Error(`Unknown entity "${entity}"`)
  const compiled = compilePolymorphicQuery(entities, definition, options)
  return {
    hydrate: compiled.hydrate,
    query: { sql: compiled.sql, values: compiled.values },
  }
}

/**
 * Execute one entity query through a specific Bun SQL client.
 *
 * The caller owns connection lifecycle and transaction scope; this helper owns
 * model validation, SQL construction, execution, and hydration.
 * @param sql - Connected SQL client, including a transaction-scoped client.
 * @param entities - Canonical entity definitions.
 * @param entity - Exact canonical entity name.
 * @param options - Query options.
 * @returns The selected rows.
 * @throws {Error} When the entity or query is invalid.
 */
export async function queryEntity<T = Record<string, unknown>>(
  sql: SQL,
  entities: EntityDefinitions,
  entity: string,
  options: QueryOptions,
): Promise<T[]> {
  const prepared = prepareEntityQuery(entities, entity, options)
  const rows = await sql.unsafe<Record<string, unknown>[]>(
    prepared.query.sql,
    [...prepared.query.values],
  )
  return rows.map(row => prepared.hydrate(row)) as T[]
}

const ADMIN_CONNECTIONS = new WeakMap<object, () => Promise<AdminConnection>>()

/**
 * Open the explicit privileged provisioning connection registered for a database.
 * @param database - The restricted database capability.
 * @returns A short-lived administrative connection.
 * @throws {Error} When the database has no trusted provisioner.
 */
export async function openAdmin(database: Database): Promise<AdminConnection> {
  const opener = ADMIN_CONNECTIONS.get(database)
  if (!opener) throw new Error('No administrative database connection is configured')
  return opener()
}

/** The callback-facing database capability of one explicit owner scope. */
export type OwnerDatabase = Omit<Database, 'asOwner' | 'close' | 'closed' | 'connect'>

/** A server-owned database capability. */
export interface Database extends MutationDatabase {
  /** Run work through a short-lived owner-authorized connection. */
  asOwner<T>(work: (owner: OwnerDatabase) => Promise<T>): Promise<T>,
  /** Closes the database pool and releases its resources. */
  close(): Promise<void>,
  /** Whether the pool has been closed. */
  readonly closed: boolean,
  /** Establishes the database pool's connection. */
  connect(): Promise<void>,
  /**
   * Creates one entity, named relationship, or a finite batch atomically.
   * @param target - Exact concrete entity or relationship name.
   * @param values - One value object or finite iterable.
   * @returns The hydrated record for one object, or the created count for a batch.
   */
  create<Target extends string>(
    target: Target,
    values: MutationValues,
  ): Promise<MutationTargetRecord<Target>>,
  create<RecordShape extends MutationRecord = MutationRecord>(
    target: string,
    values: MutationValues,
  ): Promise<RecordShape>,
  create(target: string, values: Iterable<MutationValues>): Promise<CreateResult>,
  /**
   * Deletes every actor-authorized match.
   * @param entity - Entity or abstract ancestor name.
   * @param filter - Existing filter form.
   * @returns The deleted count.
   */
  delete(
    entity: string,
    filter: MutationFilter,
    options?: DeleteOptions,
  ): Promise<DeleteResult>,
  /**
   * Patches every actor-authorized match.
   * @param target - Entity, abstract ancestor, or relationship name.
   * @param filter - Existing filter form.
   * @param changes - Field values to patch.
   * @returns The edited count, plus the record when exactly one row matched.
   */
  edit<Target extends string>(
    target: Target,
    filter: MutationFilter,
    changes: MutationValues,
  ): Promise<EditResult<MutationTargetRecord<Target>>>,
  edit(entity: string, filter: MutationFilter, changes: MutationValues): Promise<EditResult>,
  /** Projects effective scalar and singular reference paths from one canonical entity. */
  query<T = Record<string, unknown>>(entity: string, options: QueryOptions): Promise<T[]>,
  /** The pooled Bun SQL tagged-template API. */
  readonly sql: SQL,
  /**
   * Runs a callback inside one pooled Bun transaction.
   * @param callback - Transaction-scoped work with native SQL and mutation verbs.
   * @returns The callback result after commit.
   */
  tx<T>(callback: (tx: DatabaseTransaction) => T | Promise<T>): Promise<T>,
  /**
   * Edits exactly one authorized match or creates one.
   * @param target - Exact concrete entity or relationship name.
   * @param filter - Existing filter form.
   * @param values - Values used by either branch.
   * @returns Which branch ran and the hydrated created or edited record.
   */
  upsert<Target extends string>(
    target: Target,
    filter: MutationFilter,
    values: MutationValues,
  ): Promise<UpsertResult<MutationTargetRecord<Target>>>,
  upsert(entity: string, filter: MutationFilter, values: MutationValues): Promise<UpsertResult>,
}

/** One borrowed pool whose owner keeps its connection lifecycle. */
export interface PostgresDatabasePoolSource {
  /** The already-created pool. */
  readonly sql: SQL,
}

/** One borrowed native transaction whose owner keeps its connection lifecycle. */
export interface PostgresDatabaseTransactionSource {
  /** Current canonical definitions, including definition switches over one transaction. */
  readonly entities?: () => EntityDefinitions | undefined,
  /** The already-active native transaction. */
  readonly transaction: TransactionSQL,
}

/** One way to acquire the native client behind a canonical database capability. */
export type PostgresDatabaseSource =
  | PostgresDatabasePoolSource
  | PostgresDatabaseTransactionSource
  | string
  | URL

/**
 * The one PostgreSQL Graph database implementation.
 *
 * A pooled instance owns its pool. A transaction instance borrows an
 * already-active native transaction and establishes savepoints inside it.
 * Production and the fixture therefore execute the same Graph verbs,
 * queries, transaction validation, and savepoint behavior.
 */
export class PostgresDatabase implements OwnerDatabase {
  #closed = false
  #closing: Promise<void> | null = null
  #entities: () => EntityDefinitions | undefined
  #ownsPool: boolean
  #sql: SQL
  #activeTransaction: DatabaseTransaction | null = null
  #activeLifecycle: MutationLifecycle | null = null

  /**
   * Create one canonical database over a pool URL, a borrowed pool, or an
   * already-active native transaction.
   * @param source - Pool URL, borrowed pool, or active native transaction.
   * @param entities - Canonical definitions used for entity queries.
   */
  constructor(source: PostgresDatabaseSource, entities?: EntityDefinitions) {
    if (typeof source === 'string' || source instanceof URL) {
      this.#entities = () => entities
      this.#ownsPool = true
      this.#sql = new SQL({ ...POOL_DEFAULTS, url: source })
      return
    }
    const entitySource = 'entities' in source ? source.entities : undefined
    this.#entities = entitySource ?? (() => entities)
    if ('transaction' in source) {
      this.#ownsPool = false
      this.#sql = source.transaction
      this.#activeLifecycle = new MutationLifecycle()
      this.#activeTransaction = transactionWithMutations(
        this.#entities,
        source.transaction,
        this.#activeLifecycle,
      )
      return
    }
    this.#ownsPool = false
    this.#sql = source.sql
  }

  /**
   * Whether the database capability has been closed.
   * @returns `true` once {@link close} has started.
   */
  get closed(): boolean {
    return this.#closed
  }

  /**
   * The pooled Bun SQL API or the active Graph transaction capability.
   * @returns The underlying SQL capability.
   */
  get sql(): SQL {
    return this.#activeTransaction ?? this.#sql
  }

  /**
   * Establishes a pool connection or binds the actor on an active transaction.
   * @returns A promise that resolves once the capability is ready.
   * @throws {Error} When the database is closed or unreachable.
   */
  async connect(): Promise<void> {
    if (this.#closed) throw new Error('Database is closed')
    if (this.#activeTransaction) {
      await this.#bindActor()
      return
    }
    await this.#sql.connect()
  }

  /**
   * Closes the pool or releases the borrowed transaction lifecycle exactly once.
   * @returns A promise that resolves when the capability is closed.
   */
  close(): Promise<void> {
    if (!this.#closing) {
      this.#closed = true
      this.#activeLifecycle?.close()
      this.#closing = this.#ownsPool ? this.#sql.close() : Promise.resolve()
    }
    return this.#closing
  }

  /**
   * Create one entity, named relationship, or a finite batch atomically.
   * @param target - Exact concrete entity or relationship name.
   * @param values - One value object or finite iterable.
   * @returns The hydrated record for one object, or the created count for a batch.
   */
  create<RecordShape extends MutationRecord = MutationRecord>(
    target: string,
    values: MutationValues | Iterable<MutationValues>,
  ): Promise<RecordShape | CreateResult> {
    return this.tx(transaction => (
      transaction.create(target, values as MutationValues)
    )) as Promise<RecordShape | CreateResult>
  }

  /**
   * Delete every actor-authorized match.
   * @param entity - Entity or abstract ancestor name.
   * @param filter - Existing filter form.
   * @param options - Identity deletion mode.
   * @returns The deleted count.
   */
  delete(
    entity: string,
    filter: MutationFilter,
    options?: DeleteOptions,
  ): Promise<DeleteResult> {
    return this.tx(transaction => transaction.delete(entity, filter, options))
  }

  /**
   * Patch every actor-authorized match.
   * @param entity - Entity or abstract ancestor name.
   * @param filter - Existing filter form.
   * @param changes - Field values to patch.
   * @returns The edited count.
   */
  edit(entity: string, filter: MutationFilter, changes: MutationValues): Promise<EditResult> {
    return this.tx(transaction => transaction.edit(entity, filter, changes))
  }

  /**
   * Project effective scalar and singular reference paths from one entity.
   * @param entity - Exact canonical entity name.
   * @param options - Scalar fields and singular reference paths to project.
   * @returns The selected rows.
   * @throws {Error} When no definitions are configured, the pool is closed, or the query is invalid.
   */
  query<T = Record<string, unknown>>(entity: string, options: QueryOptions): Promise<T[]> {
    return this.tx(transaction => transaction.query<T>(entity, options))
  }

  /**
   * Runs a callback inside the current transaction, or one transaction on the
   * pool. An already-active transaction receives a native savepoint.
   * @param callback - Transaction-scoped work with native SQL and mutation verbs.
   * @returns The callback result after commit, savepoint release, or rollback.
   * @throws {Error} When the database is closed or the callback fails.
   */
  tx<T>(callback: (tx: DatabaseTransaction) => T | Promise<T>): Promise<T> {
    if (this.#closed) return Promise.reject(new Error('Database is closed'))
    if (this.#activeTransaction) return this.#txWithinTransaction(callback)
    return this.#txOnPool(callback)
  }

  /**
   * Edit exactly one authorized match or create one.
   * @param entity - Exact concrete entity name.
   * @param filter - Existing filter form.
   * @param values - Values used by either branch.
   * @returns Which branch ran.
   */
  upsert(entity: string, filter: MutationFilter, values: MutationValues): Promise<UpsertResult> {
    return this.tx(transaction => transaction.upsert(entity, filter, values))
  }

  /**
   * Run a callback inside a savepoint on the borrowed transaction.
   * @param callback - Transaction-scoped work.
   * @returns The callback result after savepoint release.
   */
  #txWithinTransaction<T>(callback: (tx: DatabaseTransaction) => T | Promise<T>): Promise<T> {
    const transaction = this.#activeTransaction
    if (!transaction) return Promise.reject(new Error('No transaction is active'))
    const savepoint = transaction.savepoint as DatabaseTransactionExtensions['savepoint']
    return savepoint(async child => {
      const result = await callback(child)
      const entities = this.#entities()
      if (entities) await validateTransactionState(entities, this.#sql)
      return result
    })
  }

  /**
   * Run a callback inside a new native transaction on the owned pool.
   * @param callback - Transaction-scoped work.
   * @returns The callback result after commit or rollback.
   */
  #txOnPool<T>(callback: (tx: DatabaseTransaction) => T | Promise<T>): Promise<T> {
    return (this.#sql as SQL).begin(async tx => {
      const lifecycle = new MutationLifecycle()
      try {
        await this.#bindActor(tx)
        const result = await callback(transactionWithMutations(this.#entities, tx, lifecycle))
        const entities = this.#entities()
        if (entities) await validateTransactionState(entities, tx)
        return { result }
      } finally {
        lifecycle.close()
      }
    }).then(({ result }) => result).catch((error: unknown) => {
      if (error instanceof RollbackSignal) return error.value as T
      throw error
    })
  }

  /**
   * Bind the current actor on the active transaction.
   * @param sql - Active native transaction; defaults to this capability's client.
   */
  async #bindActor(sql: TransactionSQL = this.#sql as TransactionSQL): Promise<void> {
    const actor = currentActor()
    await sql`
      SELECT set_config('actor.id', ${actor?.id ?? ''}, TRUE)
    `
  }
}

/** One canonical definition source for a transaction facade. */
type TransactionEntities = EntityDefinitions | undefined | (() => EntityDefinitions | undefined)

/**
 * Attach the Graph mutation vocabulary to one native Bun transaction client.
 * @param source - Canonical definitions, or a live definition source.
 * @param tx - Bun transaction client.
 * @param lifecycle - Lifecycle shared by returned collection targets.
 * @returns The same transaction with mutation verbs.
 */
export function transactionWithMutations(
  source: TransactionEntities,
  tx: TransactionSQL,
  lifecycle: MutationLifecycle = new MutationLifecycle(),
): DatabaseTransaction {
  const getEntities = typeof source === 'function' ? source : () => source
  return createTransaction(getEntities, tx, lifecycle)
}

/**
 * Build one callable Graph transaction over an existing native client.
 * @param getEntities - Current canonical definitions.
 * @param tx - Bun transaction client.
 * @param lifecycle - Lifecycle shared by this transaction scope.
 * @returns The callable Graph transaction.
 */
function createTransaction(
  getEntities: () => EntityDefinitions | undefined,
  tx: TransactionSQL,
  lifecycle: MutationLifecycle,
): DatabaseTransaction {
  let cachedEntities: EntityDefinitions | undefined
  let cachedMutations: MutationDatabase | undefined
  const mutations = (): MutationDatabase | undefined => {
    const entities = getEntities()
    if (entities !== cachedEntities) {
      cachedEntities = entities
      cachedMutations = entities ? mutationRunner(entities, tx, lifecycle) : undefined
    }
    return cachedMutations
  }
  const mutation = (property: keyof MutationDatabase) => (
    (...args: readonly unknown[]) => {
      const available = mutations()
      if (!available) {
        return Promise.reject(new Error('No entity definitions are configured for this database'))
      }
      const member = available[property] as (...parameters: readonly unknown[]) => unknown
      return member(...args)
    }
  )
  const query = <T = Record<string, unknown>>(entity: string, options: QueryOptions): Promise<T[]> => {
    const entities = getEntities()
    return entities
      ? queryEntity<T>(tx, entities, entity, options)
      : Promise.reject(new Error('No entity definitions are configured for this database'))
  }
  let savepointIndex = 0
  // Assigned after the proxy exists because savepoint/test callbacks re-enter it.
  // eslint-disable-next-line prefer-const
  let self: DatabaseTransaction
  const control: DatabaseTransactionExtensions = {
    query,
    rollback: () => {
      throw new RollbackSignal()
    },
    savepoint: async <T>(
      nameOrWork: string | ((transaction: DatabaseTransaction) => T | Promise<T>),
      maybeWork?: (transaction: DatabaseTransaction) => T | Promise<T>,
    ) => {
      const work = typeof nameOrWork === 'string' ? maybeWork : nameOrWork
      if (!work) throw new Error('Savepoint requires a callback')
      const name = typeof nameOrWork === 'string'
        ? nameOrWork
        : `basis_savepoint_${savepointIndex++}`
      const restore = snapshotWrittenSubjects(tx)
      try {
        return await tx.savepoint(name, async () => {
          const childLifecycle = new MutationLifecycle()
          const child = createTransaction(getEntities, tx, childLifecycle)
          try {
            return await work(child)
          } finally {
            childLifecycle.close()
          }
        })
      } catch (error) {
        restore()
        throw error
      }
    },
    test: async <T>(work: (transaction: DatabaseTransaction) => T | Promise<T>) => {
      const result = await work(self)
      throw new RollbackSignal(result)
    },
  }
  const proxy = new Proxy(tx, {
    apply: (target, _thisArg, args) => Reflect.apply(target, target, args),
    get: (target, property) => {
      if (property === 'create') return mutation('create')
      if (property === 'delete') return mutation('delete')
      if (property === 'edit') return mutation('edit')
      if (property === 'upsert') return mutation('upsert')
      if (property === 'query') return query
      if (property === 'rollback' || property === 'savepoint' || property === 'test') {
        return control[property]
      }
      const value = Reflect.get(target, property, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  }) as DatabaseTransaction
  self = proxy
  return proxy
}

/** The database capability used when a server has no database configured. */
export class NullDatabase implements Database {
  #closed = false

  /**
   * Whether the capability has been closed.
   * @returns `true` once {@link close} has started.
   */
  get closed(): boolean {
    return this.#closed
  }

  /**
   * Throws because no database is configured.
   * @throws {Error} Always, naming the missing configuration.
   */
  get sql(): SQL {
    throw new Error('No database is configured for this server')
  }

  /**
   * Rejects because no database is configured.
   * @returns A rejected promise naming the missing configuration.
   */
  connect(): Promise<void> {
    return Promise.reject(new Error('No database is configured for this server'))
  }

  /**
   * Marks the capability closed.
   * @returns A promise that resolves immediately.
   */
  close(): Promise<void> {
    this.#closed = true
    return Promise.resolve()
  }

  /**
   * Rejects because no database is configured.
   * @param work - Owner connection work.
   * @returns A rejected promise naming the missing configuration.
   */
  asOwner<T>(work: (owner: OwnerDatabase) => Promise<T>): Promise<T> {
    void work
    return Promise.reject(new Error('No database is configured for this server'))
  }

  /**
   * Rejects because no database is configured.
   * @param target - Entity or relationship name; unused without a database.
   * @param values - Mutation values; unused without a database.
   * @returns A rejected promise naming the missing configuration.
   */
  create<RecordShape extends MutationRecord = MutationRecord>(
    target: string,
    values: MutationValues | Iterable<MutationValues>,
  ): Promise<RecordShape | CreateResult> {
    void target
    void values
    return Promise.reject(new Error('No database is configured for this server'))
  }

  /**
   * Rejects because no database is configured.
   * @param entity - Entity name; unused without a database.
   * @param filter - Mutation filter; unused without a database.
   * @param options - Identity deletion mode; unused without a database.
   * @returns A rejected promise naming the missing configuration.
   */
  delete(
    entity: string,
    filter: MutationFilter,
    options?: DeleteOptions,
  ): Promise<DeleteResult> {
    void entity
    void filter
    void options
    return Promise.reject(new Error('No database is configured for this server'))
  }

  /**
   * Rejects because no database is configured.
   * @param entity - Entity name; unused without a database.
   * @param filter - Mutation filter; unused without a database.
   * @param changes - Mutation changes; unused without a database.
   * @returns A rejected promise naming the missing configuration.
   */
  edit(entity: string, filter: MutationFilter, changes: MutationValues): Promise<EditResult> {
    void entity
    void filter
    void changes
    return Promise.reject(new Error('No database is configured for this server'))
  }

  /**
   * Rejects because no database is configured.
   * @param entity - Entity name; unused without a database.
   * @param options - Query options; unused without a database.
   * @returns A rejected promise naming the missing configuration.
   */
  query<T = Record<string, unknown>>(entity: string, options: QueryOptions): Promise<T[]> {
    void entity
    void options
    return Promise.reject(new Error('No database is configured for this server'))
  }

  /**
   * Rejects because no database is configured.
   * @param callback - Transaction-scoped work; unused without a database.
   * @returns A rejected promise naming the missing configuration.
   */
  tx<T>(callback: (tx: DatabaseTransaction) => T | Promise<T>): Promise<T> {
    void callback
    return Promise.reject(new Error('No database is configured for this server'))
  }

  /**
   * Rejects because no database is configured.
   * @param entity - Entity name; unused without a database.
   * @param filter - Mutation filter; unused without a database.
   * @param values - Mutation values; unused without a database.
   * @returns A rejected promise naming the missing configuration.
   */
  upsert(
    entity: string,
    filter: MutationFilter,
    values: MutationValues,
  ): Promise<UpsertResult> {
    void entity
    void filter
    void values
    return Promise.reject(new Error('No database is configured for this server'))
  }
}

/**
 * A managed local PostgreSQL service and its pool.
 *
 * Its container, data volume, and host-only password file persist
 * independently of the web server process: this capability only owns the Bun
 * pool, never the database service lifecycle.
 */
class ManagedDatabase implements Database {
  #closed = false
  #closing: Promise<void> | null = null
  #connecting: Promise<void> | null = null
  #authorization: boolean
  #database: PostgresDatabase | null = null
  #entities: EntityDefinitions | undefined
  #ownerUrl: string | null = null
  #service: ManagedPostgresService

  /**
   * Creates the managed database capability. The service starts on {@link connect}.
   * @param entities - Canonical definitions used for entity queries.
   * @param authorization - Whether to provision and use a restricted app role.
   * @param image - Managed PostgreSQL image.
   */
  constructor(entities?: EntityDefinitions, authorization = false, image?: string) {
    this.#authorization = authorization
    this.#entities = entities
    this.#service = new ManagedPostgresService({ image })
  }

  /**
   * Whether the pool has been closed.
   * @returns `true` once {@link close} has started.
   */
  get closed(): boolean {
    return this.#closed
  }

  /**
   * The pooled Bun SQL tagged-template API.
   * @returns The connected pool's Bun SQL instance.
   * @throws {Error} Before the managed database is connected or after close.
   */
  get sql(): SQL {
    if (!this.#database) throw new Error('Managed database is not connected')
    return this.#database.sql
  }

  /**
   * Create one entity, named relationship, or a finite batch atomically.
   * @param target - Exact concrete entity or relationship name.
   * @param values - One value object or finite iterable.
   * @returns The hydrated record for one object, or the created count for a batch.
   */
  create<RecordShape extends MutationRecord = MutationRecord>(
    target: string,
    values: MutationValues | Iterable<MutationValues>,
  ): Promise<RecordShape | CreateResult> {
    if (!this.#database) return Promise.reject(new Error('Managed database is not connected'))
    return this.#database.create(target, values)
  }

  /**
   * Delete every actor-authorized match.
   * @param entity - Entity or abstract ancestor name.
   * @param filter - Existing filter form.
   * @param options - Identity deletion mode.
   * @returns The deleted count.
   */
  delete(
    entity: string,
    filter: MutationFilter,
    options?: DeleteOptions,
  ): Promise<DeleteResult> {
    if (!this.#database) return Promise.reject(new Error('Managed database is not connected'))
    return this.#database.delete(entity, filter, options)
  }

  /**
   * Patch every actor-authorized match.
   * @param entity - Entity or abstract ancestor name.
   * @param filter - Existing filter form.
   * @param changes - Field values to patch.
   * @returns The edited count.
   */
  edit(entity: string, filter: MutationFilter, changes: MutationValues): Promise<EditResult> {
    if (!this.#database) return Promise.reject(new Error('Managed database is not connected'))
    return this.#database.edit(entity, filter, changes)
  }

  /**
   * Project effective scalar and singular reference paths from one entity.
   * @param entity - Exact canonical entity name.
   * @param options - Scalar fields and singular reference paths to project.
   * @returns The selected rows.
   * @throws {Error} When the managed pool is not connected or the query is invalid.
   */
  query<T = Record<string, unknown>>(entity: string, options: QueryOptions): Promise<T[]> {
    if (!this.#database) return Promise.reject(new Error('Managed database is not connected'))
    return this.#database.query<T>(entity, options)
  }

  /**
   * Runs a callback inside a pooled Bun transaction.
   * @param callback - Transaction-scoped work with native SQL and mutation verbs.
   * @returns The callback result after commit.
   * @throws {Error} When the managed pool is not connected or the callback fails.
   */
  tx<T>(callback: (tx: DatabaseTransaction) => T | Promise<T>): Promise<T> {
    if (!this.#database) return Promise.reject(new Error('Managed database is not connected'))
    return this.#database.tx(callback)
  }

  /**
   * Edit exactly one authorized match or create one.
   * @param entity - Exact concrete entity name.
   * @param filter - Existing filter form.
   * @param values - Values used by either branch.
   * @returns Which branch ran.
   */
  upsert(entity: string, filter: MutationFilter, values: MutationValues): Promise<UpsertResult> {
    if (!this.#database) return Promise.reject(new Error('Managed database is not connected'))
    return this.#database.upsert(entity, filter, values)
  }

  /**
   * Reconciles the managed service, then connects this process's pool.
   * @returns A promise that resolves once PostgreSQL is ready.
   * @throws {Error} When Docker is missing, the service fails, or the pool closes.
   */
  connect(): Promise<void> {
    if (this.#closed) return Promise.reject(new Error('Database is closed'))
    if (!this.#connecting) {
      const connecting = this.#start()
      this.#connecting = connecting
      void connecting.catch(() => {
        if (this.#connecting === connecting) this.#connecting = null
      })
    }
    return this.#connecting
  }

  /**
   * Closes only this process's pool. The managed service and its data persist.
   * @returns A promise that resolves when teardown finishes.
   */
  close(): Promise<void> {
    if (!this.#closing) {
      this.#closed = true
      this.#closing = this.#stop()
    }
    return this.#closing
  }

  /**
   * Run work through a short-lived owner-authorized connection.
   * @param work - Owner connection work.
   * @returns The callback result.
   */
  async asOwner<T>(work: (owner: OwnerDatabase) => Promise<T>): Promise<T> {
    if (!this.#database || this.#ownerUrl === null) {
      throw new Error('Managed database is not connected')
    }
    const owner = new PostgresDatabase(this.#ownerUrl, this.#entities)
    try {
      await owner.connect()
      return await work(owner)
    } finally {
      await owner.close()
    }
  }

  /** Reconciles the service, discovers its port, and connects the pool. */
  async #start(): Promise<void> {
    const { appUrl, ownerUrl } = await this.#service.ensure(this.#authorization)
    this.#ownerUrl = ownerUrl
    ADMIN_CONNECTIONS.set(this, async () => {
      const pool = new PostgresDatabase(ownerUrl)
      await pool.connect()
      return { close: () => pool.close(), sql: pool.sql }
    })
    await this.#connectWhenReady(this.#authorization ? appUrl as string : ownerUrl)
  }

  /**
   * Retry the real pool connection until PostgreSQL accepts it.
   * @param url - The managed PostgreSQL connection URL.
   */
  async #connectWhenReady(url: string): Promise<void> {
    const deadline = Date.now() + READY_TIMEOUT_MS
    let lastError: Error | null = null

    while (Date.now() < deadline) {
      if (this.#closed) throw new Error('Database is closed')

      const database = new PostgresDatabase(url, this.#entities)
      try {
        await database.connect()
        if (this.#closed) {
          await database.close()
          throw new Error('Database is closed')
        }
        this.#database = database
        return
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error))
        await database.close().catch(() => undefined)
      }

      await Bun.sleep(READY_POLL_MS)
    }

    const logs = await runAsync`docker logs ${this.#service.containerName}`
    throw new Error(
      `PostgreSQL did not accept connections within ${READY_TIMEOUT_MS}ms ` +
      `(${lastError?.message ?? 'no connection'}):\n${logs.stdout}${logs.stderr}`,
    )
  }

  /** Waits for in-flight startup, then closes only this process's pool. */
  async #stop(): Promise<void> {
    await this.#connecting?.catch(() => undefined)
    await this.#database?.close()
    this.#database = null
  }
}

/**
 * Create the one managed database capability for a server.
 * @param options - Internal Graph-derived configuration and optional image.
 * @returns The managed database capability.
 */
export function createDatabase(options: ManagedDatabaseOptions = {}): Database {
  return new ManagedDatabase(options.entities, options.authorization ?? false, options.image)
}
