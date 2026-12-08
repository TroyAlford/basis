import { runAsync } from 'basis/utilities'
import type { TransactionSQL } from 'bun'
import { SQL } from 'bun'
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { currentActor, runAsActor } from './ActorContext'
import type { EntityDefinitions } from './EntityDefinitions'
import type { ExecutionAssociation } from './ExecutionAssociation'
import { currentExecution, ExecutionAssociationError, registerExecution, removeExecution, runInExecution } from './ExecutionAssociation'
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
export type DatabaseTransaction = MutationDatabase & DatabaseTransactionExtensions & TransactionSQL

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
  /** Application schema used by the restricted role search path. */
  schema?: string,
  /** Already prepared managed service, supplied by the testing preload. */
  service?: ManagedPostgresService,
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

/**
 * Role-neutral database operations shared by owner and restricted database
 * scopes. Excludes owner elevation and connection lifecycle.
 */
type DatabaseOperationContract = Omit<Database, 'asOwner' | 'close' | 'closed' | 'connect'>

/** The public alias for one explicit owner scope's role-neutral operations. */
export type OwnerDatabase = DatabaseOperationContract

/**
 * Bind the canonical role-neutral database operations to one database
 * capability. The returned operations never expose owner elevation or
 * connection lifecycle.
 * @param database - Database capability to bind.
 * @returns Bound role-neutral operations over the same capability.
 */
export function databaseOperations(database: DatabaseOperationContract): DatabaseOperationContract {
  return {
    create: database.create.bind(database),
    delete: database.delete.bind(database),
    edit: database.edit.bind(database),
    query: database.query.bind(database),
    get sql() {
      return database.sql
    },
    tx: database.tx.bind(database),
    upsert: database.upsert.bind(database),
  }
}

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
  tx<T>(callback: (tx: DatabaseTransaction, native: TransactionSQL) => T | Promise<T>): Promise<T>,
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

/** One borrowed native transaction whose owner keeps its connection lifecycle. */
export interface PostgresDatabaseTransactionSource {
  /** Canonical definitions bound to the transaction scope. */
  readonly entities?: EntityDefinitions,
  /** Fixture-owned guard applied to every invocation in this scope. */
  readonly guard?: () => void,
  /** The already-active native transaction. */
  readonly transaction: TransactionSQL,
}

/** One way to acquire the native client behind a canonical database capability. */
export type PostgresDatabaseSource = PostgresDatabaseTransactionSource | string | URL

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
  readonly #entities: EntityDefinitions | undefined
  #guard: (() => void) | undefined
  #nativeTransaction: TransactionSQL | null = null
  #ownsPool: boolean
  #sql: SQL
  #activeTransaction: DatabaseTransaction | null = null
  #activeLifecycle: MutationLifecycle | null = null

  /**
   * Create one canonical database over a pool URL or an already-active native
   * transaction.
   * @param source - Pool URL or active native transaction.
   * @param entities - Canonical definitions used for entity queries.
   */
  constructor(source: PostgresDatabaseSource, entities?: EntityDefinitions) {
    if (typeof source === 'string' || source instanceof URL) {
      this.#entities = entities
      this.#ownsPool = true
      this.#sql = new SQL({ ...POOL_DEFAULTS, url: source })
      return
    }
    this.#ownsPool = false
    this.#entities = source.entities ?? entities
    this.#guard = source.guard
    this.#nativeTransaction = source.transaction
    this.#sql = source.transaction
    this.#activeLifecycle = new MutationLifecycle(this.#guard)
    this.#activeTransaction = transactionWithMutations(
      this.#entities,
      source.transaction,
      this.#activeLifecycle,
    )
  }

  /**
   * Whether the database capability has been closed.
   * @returns `true` once {@link close} has started.
   */
  get closed(): boolean {
    return this.#closed
  }

  /**
   * Canonical definitions bound to this capability at construction.
   * @returns The fixed definitions, or `undefined` when unconfigured.
   */
  get entities(): EntityDefinitions | undefined {
    return this.#entities
  }

  /**
   * The pooled Bun SQL API or the active Graph transaction capability.
   * @returns The underlying SQL capability.
   */
  get sql(): SQL {
    this.#assertUsable()
    return this.#activeTransaction ?? this.#sql
  }

  /**
   * Establishes a pool connection or binds the actor on an active transaction.
   * @returns A promise that resolves once the capability is ready.
   * @throws {Error} When the database is closed or unreachable.
   */
  async connect(): Promise<void> {
    this.#assertOpen()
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
  tx<T>(callback: (tx: DatabaseTransaction, native: TransactionSQL) => T | Promise<T>): Promise<T> {
    this.#assertUsable()
    const execute = async (
      transaction: DatabaseTransaction,
      native: TransactionSQL,
    ): Promise<T> => {
      const result = await callback(transaction, native)
      if (this.#entities) await validateTransactionState(this.#entities, native)
      return result
    }
    const active = this.#activeTransaction
    const native = this.#nativeTransaction
    let operation: Promise<T>
    if (active && native) {
      const savepoint = active.savepoint as DatabaseTransactionExtensions['savepoint']
      operation = savepoint(child => {
        this.#assertUsable()
        return execute(child, native)
      })
    } else {
      operation = (this.#sql as SQL).begin(async transaction => {
        const lifecycle = new MutationLifecycle(this.#guard)
        try {
          await this.#bindActor(transaction)
          return {
            result: await execute(
              transactionWithMutations(this.#entities, transaction, lifecycle),
              transaction,
            ),
          }
        } finally {
          lifecycle.close()
        }
      }).then(({ result }) => result)
    }
    return operation.catch((error: unknown) => {
      if (error instanceof RollbackSignal) return error.value as T
      throw error
    })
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

  /** Fail unless this capability is open and its borrowed scope is live. */
  #assertOpen(): void {
    if (this.#activeLifecycle && !this.#activeLifecycle.active) {
      throw new Error('Database transaction is no longer active')
    }
    if (this.#closed) throw new Error('Database is closed')
  }

  /** Fail unless this capability may execute ordinary work right now. */
  #assertUsable(): void {
    this.#assertOpen()
    this.#guard?.()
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

/** One result value protected from Bun's native array normalization. */
interface SavepointResult<T> {
  readonly result: T,
}

/** Native savepoint overload that accepts the callback before its optional name. */
type NamedSavepoint = <T>(work: () => Promise<SavepointResult<T>>, name: string) => Promise<SavepointResult<T>>

/** Package-internal lifecycle that follows the serialized native savepoint. */
interface SavepointLifecycle {
  /** Run after the scope acquires the transaction and before native work. */
  enter?: () => void,
  /** Run after native savepoint settlement and before the next sibling begins. */
  exit?: () => void,
}

/** One active savepoint nesting level on a borrowed native transaction. */
interface SavepointScope {
  /** Nesting level; sibling savepoints share a depth and run in order. */
  readonly depth: number,
  /** Native transaction that owns the savepoints. */
  readonly transaction: TransactionSQL,
}

const savepointScope = new AsyncLocalStorage<SavepointScope>()
const savepointQueues = new WeakMap<object, Promise<void>[]>()

/**
 * Run work after earlier savepoints at the same transaction depth settle.
 *
 * PostgreSQL releases later savepoints when an earlier sibling is released, so
 * overlapping siblings on one connection are invalid. Separate native
 * transactions never share a queue, and a nested savepoint uses the next depth
 * rather than waiting on its own parent.
 * @param transaction - Native transaction that owns the savepoint.
 * @param work - Complete savepoint scope to run.
 * @returns The work result.
 */
function serializeSavepoint<T>(
  transaction: TransactionSQL,
  work: () => Promise<T>,
): Promise<T> {
  const active = savepointScope.getStore()
  const depth = active?.transaction === transaction ? active.depth + 1 : 0
  const queues = savepointQueues.get(transaction) ?? []
  savepointQueues.set(transaction, queues)
  const previous = queues[depth] ?? Promise.resolve()
  const operation = previous.then(() => savepointScope.run(
    { depth, transaction },
    work,
  ))
  queues[depth] = operation.then(() => undefined, () => undefined)
  return operation
}

/**
 * Run work inside one native savepoint while preserving the caller result.
 * @param tx - Native transaction client that owns the savepoint.
 * @param work - Work to run inside the savepoint.
 * @param name - Optional caller-provided savepoint name.
 * @param lifecycle - Optional callbacks that bracket the serialized native scope.
 * @returns The work result after release or rollback.
 */
export async function runSavepoint<T>(
  tx: TransactionSQL,
  work: () => T | Promise<T>,
  name?: string,
  lifecycle: SavepointLifecycle = {},
): Promise<T> {
  return serializeSavepoint(tx, async () => {
    const restore = snapshotWrittenSubjects(tx)
    let entered = false
    try {
      lifecycle.enter?.()
      entered = true
      const callback = async (): Promise<SavepointResult<T>> => ({ result: await work() })
      const outcome = name === undefined
        ? await tx.savepoint(callback) as SavepointResult<T>
        : await (tx.savepoint as unknown as NamedSavepoint)(callback, name)
      return outcome.result
    } catch (error) {
      restore()
      throw error
    } finally {
      if (entered) lifecycle.exit?.()
    }
  })
}

/**
 * Attach the Graph mutation vocabulary to one native Bun transaction client.
 * @param entities - Canonical definitions, or undefined when unconfigured.
 * @param tx - Bun transaction client.
 * @param lifecycle - Lifecycle shared by returned collection targets.
 * @returns The same transaction with mutation verbs.
 */
export function transactionWithMutations(
  entities: EntityDefinitions | undefined,
  tx: TransactionSQL,
  lifecycle: MutationLifecycle = new MutationLifecycle(),
): DatabaseTransaction {
  const missing = (): Promise<never> => (
    Promise.reject(new Error('No entity definitions are configured for this database'))
  )
  const mutations = entities ? mutationRunner(entities, tx, lifecycle) : undefined
  const create = ((target: string, values: MutationValues | Iterable<MutationValues>) => {
    lifecycle.assertActive()
    if (!mutations) return missing()
    return mutations.create(target, values as MutationValues)
  }) as DatabaseTransaction['create']
  const remove = ((target: string, filter: MutationFilter, deleteOptions?: DeleteOptions) => {
    lifecycle.assertActive()
    if (!mutations) return missing()
    return mutations.delete(target, filter, deleteOptions)
  }) as DatabaseTransaction['delete']
  const edit = ((target: string, filter: MutationFilter, changes: MutationValues) => {
    lifecycle.assertActive()
    if (!mutations) return missing()
    return mutations.edit(target, filter, changes)
  }) as DatabaseTransaction['edit']
  const upsert = ((target: string, filter: MutationFilter, values: MutationValues) => {
    lifecycle.assertActive()
    if (!mutations) return missing()
    return mutations.upsert(target, filter, values)
  }) as DatabaseTransaction['upsert']
  const query = <T = Record<string, unknown>>(
    entity: string,
    options: QueryOptions,
  ): Promise<T[]> => {
    lifecycle.assertActive()
    if (!entities) return missing()
    return queryEntity<T>(tx, entities, entity, options)
  }
  // Assigned after the proxy exists because savepoint/test callbacks re-enter it.
  // eslint-disable-next-line prefer-const
  let self: DatabaseTransaction
  const control: DatabaseTransactionExtensions = {
    query,
    rollback: () => {
      lifecycle.assertActive()
      throw new RollbackSignal()
    },
    savepoint: async <T>(
      nameOrWork: string | ((transaction: DatabaseTransaction) => T | Promise<T>),
      maybeWork?: (transaction: DatabaseTransaction) => T | Promise<T>,
    ) => {
      lifecycle.assertActive()
      const work = typeof nameOrWork === 'string' ? maybeWork : nameOrWork
      if (!work) throw new Error('Savepoint requires a callback')
      const name = typeof nameOrWork === 'string' ? nameOrWork : undefined
      return runSavepoint(tx, async () => {
        const childLifecycle = new MutationLifecycle(() => lifecycle.assertActive())
        const child = transactionWithMutations(entities, tx, childLifecycle)
        try {
          return await work(child)
        } finally {
          childLifecycle.close()
        }
      }, name)
    },
    test: async <T>(work: (transaction: DatabaseTransaction) => T | Promise<T>) => {
      lifecycle.assertActive()
      const result = await work(self)
      throw new RollbackSignal(result)
    },
  }
  const proxy = new Proxy(tx, {
    apply: (target, _thisArg, args) => {
      lifecycle.assertActive()
      return Reflect.apply(target, target, args)
    },
    get: (target, property) => {
      lifecycle.assertActive()
      if (property === 'create') return create
      if (property === 'delete') return remove
      if (property === 'edit') return edit
      if (property === 'upsert') return upsert
      if (property === 'query') return query
      if (property === 'rollback' || property === 'savepoint' || property === 'test') {
        return control[property]
      }
      const value = Reflect.get(target, property, target)
      if (typeof value !== 'function') return value
      return (...args: unknown[]) => {
        lifecycle.assertActive()
        return Reflect.apply(value, target, args)
      }
    },
  }) as DatabaseTransaction
  self = proxy
  return proxy
}

/** Options for one canonical owner-rooted E2E execution transaction. */
export interface ExecutionTransactionOptions {
  /** Actor bound to direct test work, or null for anonymous. */
  readonly actor: string | null,
  /** Restricted application role selected for ordinary work. */
  readonly appRole: string,
  /** Canonical entity definitions used by bound Graph operations. */
  readonly entities?: EntityDefinitions,
  /** Exact canonical managed database that owns the association. */
  readonly owner: object,
  /** Application schema selected for the transaction search path. */
  readonly schema: string,
}

/**
 * Quote one PostgreSQL identifier.
 * @param identifier - Role or schema name.
 * @returns The quoted identifier.
 */
export function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`
}

/** Options for one guarded owner-role callback on a native transaction. */
export interface OwnerScopeOptions {
  /** Restricted application role restored after owner work. */
  readonly appRole: string,
  /** Whether ordinary work currently expects the restricted role. */
  readonly appRoleActive: boolean,
  /** Fail if ordinary work may not start an owner scope right now. */
  readonly assertRestricted: () => void,
  /** Canonical definitions for the owner-role Graph capability. */
  readonly entities?: EntityDefinitions,
  /** Whether an owner scope is already active. */
  readonly isOwnerActive: () => boolean,
  /** Record the owner scope's active state. */
  readonly setOwnerActive: (active: boolean) => void,
  /** Native transaction whose connection owns the role switch. */
  readonly transaction: TransactionSQL,
}

/**
 * Run one guarded owner-role callback inside the canonical native savepoint.
 *
 * The owner scope resets the role, runs the callback, and restores the
 * restricted role before the savepoint settles. A failed owner statement is
 * isolated in its own nested savepoint so the enclosing transaction remains
 * usable and the restricted role can be restored. Ordinary capabilities use
 * the lifecycle enter/exit callbacks to fail closed while owner work is active.
 * @param options - Native transaction, roles, and guard state.
 * @param work - Owner-role work.
 * @returns The callback result.
 */
export async function runOwnerScope<T>(
  options: OwnerScopeOptions,
  work: (owner: OwnerDatabase) => Promise<T>,
): Promise<T> {
  if (options.isOwnerActive()) {
    throw new Error('Basis: nested owner scopes are not supported')
  }
  options.assertRestricted()
  return await runSavepoint(options.transaction, async () => {
    await options.transaction.unsafe('reset role').simple()
    const ownerDatabase = new PostgresDatabase({
      entities: options.entities,
      transaction: options.transaction,
    })
    let failed = false
    let failure: unknown
    let result: T | undefined
    try {
      await ownerDatabase.connect()
      try {
        result = await runSavepoint(
          options.transaction,
          () => work(databaseOperations(ownerDatabase)),
        )
      } catch (error) {
        failed = true
        failure = error
      }
    } catch (error) {
      failed = true
      failure = error
    } finally {
      await ownerDatabase.close()
    }
    if (options.appRoleActive) {
      await options.transaction.unsafe(`set local role ${quoteIdentifier(options.appRole)}`).simple()
    }
    if (failed) throw failure
    return result as T
  }, undefined, {
    enter: () => {
      if (options.isOwnerActive()) {
        throw new Error('Basis: nested owner scopes are not supported')
      }
      options.assertRestricted()
      options.setOwnerActive(true)
    },
    exit: () => options.setOwnerActive(false),
  })
}

/**
 * Run one E2E callback inside one owner-rooted, rollback-only transaction.
 *
 * Ordinary work uses the restricted application role; trusted administrative
 * work switches to the owner role through an explicitly guarded scope on the
 * same native transaction. The association resolves associated HTTP requests
 * and the stable server database to this borrowed transaction.
 * @param ownerDatabase - Connected owner-role database capability.
 * @param options - Actor, role, schema, and canonical definitions.
 * @param work - Work receiving the live execution association.
 * @returns The callback result after rollback.
 */
export async function withExecutionTransaction<T>(
  ownerDatabase: OwnerDatabase,
  options: ExecutionTransactionOptions,
  work: (association: ExecutionAssociation) => T | Promise<T>,
): Promise<T> {
  const token = randomUUID()
  return await ownerDatabase.tx(async (transaction, native) => (
    transaction.test(async () => {
      await native.unsafe(
        `set local search_path to ${quoteIdentifier(options.schema)}, public, basis, pg_temp`,
      ).simple()
      await native.unsafe(`set local role ${quoteIdentifier(options.appRole)}`).simple()

      let ownerActive = false
      let requestActive = false
      let directDepth = 0
      let active = true
      let accepting = true
      let actorId = options.actor
      const pending = new Set<Promise<unknown>>()
      const requestContext = new AsyncLocalStorage<boolean>()

      const directGuard = (): void => {
        if (ownerActive) {
          throw new Error('Basis: ordinary E2E database access is unavailable during owner work')
        }
        if (requestActive) {
          throw new Error('Basis: direct E2E database work cannot overlap an active request')
        }
      }
      const serverGuard = (): void => {
        if (ownerActive) {
          throw new Error('Basis: server database access is unavailable during owner work')
        }
      }
      const directDatabase = new PostgresDatabase({
        entities: options.entities,
        guard: directGuard,
        transaction: native,
      })
      const serverDatabase = new PostgresDatabase({
        entities: options.entities,
        guard: serverGuard,
        transaction: native,
      })
      await directDatabase.connect()
      const directOperations = databaseOperations(directDatabase)
      const serverOperations = databaseOperations(serverDatabase)

      const bindActor = async (id: string | null): Promise<void> => {
        const binder = new PostgresDatabase({
          entities: options.entities,
          transaction: native,
        })
        try {
          await runAsActor({ id }, () => binder.connect())
        } finally {
          await binder.close()
        }
      }

      const runDirect = async <Result>(
        directWork: () => Result | Promise<Result>,
      ): Promise<Result> => {
        if (!active || !accepting) {
          throw new ExecutionAssociationError('Basis: transactional E2E execution has ended')
        }
        if (requestActive || ownerActive) {
          throw new Error(
            'Basis: direct E2E database work cannot overlap an active request or owner scope',
          )
        }
        directDepth += 1
        try {
          return await directWork()
        } finally {
          directDepth -= 1
        }
      }

      const directSql = new Proxy(directDatabase.sql, {
        apply: (target, _thisArg, args) => runDirect(() => Reflect.apply(target, target, args)),
        get: (target, property) => {
          const value = Reflect.get(target, property, target)
          if (typeof value !== 'function') return value
          return (...args: unknown[]) => runDirect(() => Reflect.apply(value, target, args))
        },
      })
      const database: OwnerDatabase = {
        create: ((
          target: string,
          values: MutationValues | Iterable<MutationValues>,
        ) => runDirect(() => directOperations.create(target, values as MutationValues))) as OwnerDatabase['create'],
        delete: ((
          entity: string,
          filter: MutationFilter,
          deleteOptions?: DeleteOptions,
        ) => runDirect(() => directOperations.delete(entity, filter, deleteOptions))) as OwnerDatabase['delete'],
        edit: ((
          entity: string,
          filter: MutationFilter,
          changes: MutationValues,
        ) => runDirect(() => directOperations.edit(entity, filter, changes))) as OwnerDatabase['edit'],
        query: (<QueryResult = Record<string, unknown>>(
          entity: string,
          queryOptions: QueryOptions,
        ) => runDirect(() => directOperations.query<QueryResult>(entity, queryOptions))) as OwnerDatabase['query'],
        get sql() {
          return directSql
        },
        tx: (<TxResult>(callback: (tx: DatabaseTransaction, native: TransactionSQL) => (
          TxResult | Promise<TxResult>
        )) => runDirect(() => directOperations.tx(callback))) as OwnerDatabase['tx'],
        upsert: ((
          entity: string,
          filter: MutationFilter,
          values: MutationValues,
        ) => runDirect(() => directOperations.upsert(entity, filter, values))) as OwnerDatabase['upsert'],
      }

      const withActor = async <Result>(
        requestActor: string | null,
        requestWork: () => Result | Promise<Result>,
      ): Promise<Result> => {
        const previous = actorId
        await bindActor(requestActor)
        actorId = requestActor
        let failed = false
        let failure: unknown
        let result: Result | undefined
        try {
          result = await runSavepoint(native, requestWork)
        } catch (error) {
          failed = true
          failure = error
        }
        let restoreFailed = false
        let restoreFailure: unknown
        try {
          await bindActor(previous)
          actorId = previous
        } catch (error) {
          restoreFailed = true
          restoreFailure = error
        }
        if (failed && restoreFailed) {
          throw new AggregateError(
            [failure, restoreFailure],
            'Basis: E2E actor restoration failed after request work',
          )
        }
        if (failed) throw failure
        if (restoreFailed) throw restoreFailure
        return result as Result
      }

      const runRequest = async <Result>(
        requestWork: () => Promise<Result>,
      ): Promise<Result> => {
        if (!active || !accepting) {
          throw new ExecutionAssociationError('Basis: transactional E2E execution has ended')
        }
        if (directDepth > 0) {
          throw new ExecutionAssociationError(
            'Basis: associated requests cannot overlap direct E2E database work',
          )
        }
        const operation = runSavepoint(
          native,
          () => requestContext.run(true, requestWork),
          undefined,
          {
            enter: () => {
              if (directDepth > 0) {
                throw new ExecutionAssociationError(
                  'Basis: associated requests cannot overlap direct E2E database work',
                )
              }
              requestActive = true
            },
            exit: () => {
              requestActive = false
            },
          },
        )
        pending.add(operation)
        try {
          return await operation
        } finally {
          pending.delete(operation)
        }
      }

      const asOwner = async <Result>(
        ownerWork: (owner: OwnerDatabase) => Promise<Result>,
      ): Promise<Result> => {
        if (directDepth > 0) {
          throw new Error('Basis: owner work cannot overlap direct E2E database work')
        }
        if (requestActive && !requestContext.getStore()) {
          throw new Error('Basis: direct owner work cannot overlap an active request')
        }
        return await runOwnerScope({
          appRole: options.appRole,
          appRoleActive: true,
          assertRestricted: () => {
            if (directDepth > 0) {
              throw new Error('Basis: owner work cannot overlap direct E2E database work')
            }
          },
          entities: options.entities,
          isOwnerActive: () => ownerActive,
          setOwnerActive: value => {
            ownerActive = value
          },
          transaction: native,
        }, ownerWork)
      }

      const association: ExecutionAssociation = {
        asOwner,
        database,
        end: () => {
          if (!active) return
          accepting = false
          active = false
          removeExecution(token)
        },
        owner: options.owner,
        runRequest,
        serverDatabase: serverOperations,
        settle: async () => {
          accepting = false
          await Promise.allSettled([...pending])
        },
        token,
        withActor,
      }
      registerExecution(association)
      try {
        return await runInExecution(association, () => work(association))
      } finally {
        await association.settle()
        association.end()
        await directDatabase.close()
        await serverDatabase.close()
      }
    })
  ))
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
  tx<T>(callback: (tx: DatabaseTransaction, native: TransactionSQL) => T | Promise<T>): Promise<T> {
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
  readonly #entities: EntityDefinitions | undefined
  #ownerUrl: string | null = null
  readonly #schema: string | undefined
  #service: ManagedPostgresService

  /**
   * Creates the managed database capability. The service starts on {@link connect}.
   * @param entities - Canonical definitions used for entity queries.
   * @param authorization - Whether to provision and use a restricted app role.
   * @param image - Managed PostgreSQL image.
   * @param service - Already prepared managed service, supplied by the testing preload.
   * @param schema - Application schema used by the restricted role search path.
   */
  constructor(
    entities?: EntityDefinitions,
    authorization = false,
    image?: string,
    service?: ManagedPostgresService,
    schema?: string,
  ) {
    this.#authorization = authorization
    this.#entities = entities
    this.#schema = schema
    this.#service = service ?? new ManagedPostgresService({ image })
  }

  /**
   * Whether the pool has been closed.
   * @returns `true` once {@link close} has started.
   */
  get closed(): boolean {
    return this.#closed
  }

  /**
   * The capability ordinary operations resolve to at this instant.
   * @returns The active execution database, the managed pool, or null.
   */
  #capability(): OwnerDatabase | null {
    const execution = currentExecution()
    if (execution) {
      if (execution.owner !== this) {
        throw new ExecutionAssociationError(
          'Basis: transactional E2E execution association belongs to another database',
        )
      }
      return execution.serverDatabase
    }
    return this.#database
  }

  /**
   * The pooled Bun SQL tagged-template API.
   * @returns The connected pool's Bun SQL instance or the active borrowed transaction.
   * @throws {Error} Before the managed database is connected or after close.
   */
  get sql(): SQL {
    const database = this.#capability()
    if (!database) throw new Error('Managed database is not connected')
    return database.sql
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
    const database = this.#capability()
    if (!database) return Promise.reject(new Error('Managed database is not connected'))
    return database.create(target, values as MutationValues) as Promise<RecordShape | CreateResult>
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
    const database = this.#capability()
    if (!database) return Promise.reject(new Error('Managed database is not connected'))
    return database.delete(entity, filter, options)
  }

  /**
   * Patch every actor-authorized match.
   * @param entity - Entity or abstract ancestor name.
   * @param filter - Existing filter form.
   * @param changes - Field values to patch.
   * @returns The edited count.
   */
  edit(entity: string, filter: MutationFilter, changes: MutationValues): Promise<EditResult> {
    const database = this.#capability()
    if (!database) return Promise.reject(new Error('Managed database is not connected'))
    return database.edit(entity, filter, changes)
  }

  /**
   * Project effective scalar and singular reference paths from one entity.
   * @param entity - Exact canonical entity name.
   * @param options - Scalar fields and singular reference paths to project.
   * @returns The selected rows.
   * @throws {Error} When the managed pool is not connected or the query is invalid.
   */
  query<T = Record<string, unknown>>(entity: string, options: QueryOptions): Promise<T[]> {
    const database = this.#capability()
    if (!database) return Promise.reject(new Error('Managed database is not connected'))
    return database.query<T>(entity, options)
  }

  /**
   * Runs a callback inside a pooled Bun transaction.
   * @param callback - Transaction-scoped work with native SQL and mutation verbs.
   * @returns The callback result after commit.
   * @throws {Error} When the managed pool is not connected or the callback fails.
   */
  tx<T>(callback: (tx: DatabaseTransaction, native: TransactionSQL) => T | Promise<T>): Promise<T> {
    const database = this.#capability()
    if (!database) return Promise.reject(new Error('Managed database is not connected'))
    return database.tx(callback)
  }

  /**
   * Edit exactly one authorized match or create one.
   * @param entity - Exact concrete entity name.
   * @param filter - Existing filter form.
   * @param values - Values used by either branch.
   * @returns Which branch ran.
   */
  upsert(entity: string, filter: MutationFilter, values: MutationValues): Promise<UpsertResult> {
    const database = this.#capability()
    if (!database) return Promise.reject(new Error('Managed database is not connected'))
    return database.upsert(entity, filter, values)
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
    const execution = currentExecution()
    if (execution) {
      if (execution.owner !== this) {
        throw new ExecutionAssociationError(
          'Basis: transactional E2E execution association belongs to another database',
        )
      }
      return await execution.asOwner(work)
    }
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
    const { appUrl, ownerUrl } = await this.#service.ensure(this.#authorization, this.#schema)
    this.#ownerUrl = ownerUrl
    ADMIN_CONNECTIONS.set(this, async () => {
      const execution = currentExecution()
      if (execution) {
        if (execution.owner !== this) {
          throw new ExecutionAssociationError(
            'Basis: transactional E2E execution association belongs to another database',
          )
        }
        throw new ExecutionAssociationError(
          'Basis: trusted admin work during transactional E2E must use database.asOwner',
        )
      }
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
  return new ManagedDatabase(
    options.entities,
    options.authorization ?? false,
    options.image,
    options.service,
    options.schema,
  )
}
