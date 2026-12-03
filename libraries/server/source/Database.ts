import { runAsync } from 'basis/utilities'
import type { TransactionSQL } from 'bun'
import { SQL } from 'bun'
import { AsyncLocalStorage } from 'node:async_hooks'
import { currentActor } from './ActorContext'
import type { EntityDefinitions } from './EntityDefinitions'
import { ManagedPostgresService } from './ManagedPostgresService'
import type { CreateResult, DeleteOptions, DeleteResult, EditResult, MutationDatabase, MutationFilter, MutationRecord, MutationTargetRecord, MutationValues, UpsertResult } from './Mutation'
import { MutationLifecycle, mutationRunner, validateTransactionState } from './Mutation'
import { compilePolymorphicQuery } from './PolymorphicQuery'
import type { Filter } from './Predicate'
export { managedDatabaseIdentity } from './ManagedPostgresService'
import type { OrderBy } from './SQL'

/**
 * Build a restricted view of one native SQL client.
 *
 * The guard is created once per transaction scope. It denies transaction
 * control on the fixture escape hatch and fails every use after the scope ends,
 * including a cached method reference or a lazy query.
 * @param sql - Native SQL client for the scope.
 * @param assertLive - Lifetime assertion owned by the scope.
 * @returns The guarded SQL capability.
 */
function guardedSql(sql: SQL, assertLive: () => void): SQL {
  const methods = new WeakMap<object, (...args: unknown[]) => unknown>()
  const control = new Set(['begin', 'close', 'commit', 'reserve', 'rollback', 'savepoint', 'transaction'])

  /**
   * Guard one object returned by a SQL call, including lazy queries.
   * @param value - Returned value.
   * @returns The guarded value.
   */
  const guardResult = (value: unknown): unknown => {
    if (value === null || typeof value !== 'object') return value
    const queryMethods = new WeakMap<object, (...args: unknown[]) => unknown>()
    return new Proxy(value, {
      get: (target, property, receiver) => {
        assertLive()
        if (typeof property === 'string' && control.has(property)) {
          throw new Error('Transaction control is owned by the fixture database capability')
        }
        const member = Reflect.get(target, property, receiver) as unknown
        if (typeof member !== 'function') return member
        let guarded = queryMethods.get(member as object)
        if (!guarded) {
          guarded = (...args: unknown[]) => {
            assertLive()
            return guardResult(Reflect.apply(member as (...parameters: unknown[]) => unknown, target, args))
          }
          queryMethods.set(member as object, guarded)
        }
        return guarded
      },
    })
  }

  return new Proxy(sql, {
    apply: (target, thisArg, args) => {
      assertLive()
      return guardResult(Reflect.apply(target, thisArg, args))
    },
    get: (target, property, receiver) => {
      assertLive()
      if (typeof property === 'string' && control.has(property)) {
        throw new Error('Transaction control is owned by the fixture database capability')
      }
      const value = Reflect.get(target, property, receiver) as unknown
      if (typeof value !== 'function') return value
      let guarded = methods.get(value as object)
      if (!guarded) {
        guarded = (...args: unknown[]) => {
          assertLive()
          return guardResult(Reflect.apply(value as (...parameters: unknown[]) => unknown, target, args))
        }
        methods.set(value as object, guarded)
      }
      return guarded
    },
  }) as SQL
}

/** Serializes logical units that share one native fixture connection. */
class ConnectionQueue {
  readonly #held = new AsyncLocalStorage<true>()
  #tail: Promise<void> = Promise.resolve()

  /**
   * Run work after every previously queued unit settles.
   * @param work - Logical unit work.
   * @param heldMessage - Message when called from inside its own held unit.
   * @returns The work result.
   * @throws {Error} When called from inside its own held unit.
   */
  async run<T>(
    work: () => T | Promise<T>,
    heldMessage = 'Ordinary database access is unavailable during fixture owner elevation',
  ): Promise<T> {
    if (this.#held.getStore()) throw new Error(heldMessage)
    const previous = this.#tail
    let release!: () => void
    this.#tail = new Promise(resolve => {
      release = resolve
    })
    await previous.catch(() => undefined)
    try {
      return await this.#held.run(true, work)
    } finally {
      release()
    }
  }
}

/** A transaction-scoped operational database capability. */
export interface DatabaseTransaction extends MutationDatabase {
  /** Project effective scalar and singular reference paths from one canonical entity. */
  query<T = Record<string, unknown>>(entity: string, options: QueryOptions): Promise<T[]>,
  /** Run work inside one native savepoint owned by this transaction scope. */
  savepoint<T>(work: (transaction: DatabaseTransaction) => T | Promise<T>): Promise<T>,
  /** Transaction-scoped native Bun SQL for explicit statements and escape hatches. */
  readonly sql: SQL,
}

/** One scoped transaction object with the canonical Graph operation vocabulary. */
export class DatabaseTransactionScope implements DatabaseTransaction {
  #active = true
  readonly #entities: EntityDefinitions | undefined
  readonly #lifecycle: MutationLifecycle
  readonly #mutations: MutationDatabase | undefined
  readonly #native: SQL
  readonly #publicSql: SQL
  readonly #authorized: boolean
  readonly #queue: ConnectionQueue
  readonly #state: { elevated: boolean }

  /**
   * Create one transaction scope.
   * @param entities - Canonical definitions, or undefined when unconfigured.
   * @param native - Bun transaction or savepoint client.
   * @param lifecycle - Lifecycle owning this scope and its mutation state.
   * @param options - Shared queue and root state.
   * @param options.authorized - Whether this scope may run during owner elevation.
   * @param options.queue - Shared queue for logical units on one fixture connection.
   * @param options.state - Shared role/elevation state.
   * @param options.state.elevated - Whether owner elevation is active on the root.
   */
  constructor(
    entities: EntityDefinitions | undefined,
    native: SQL,
    lifecycle: MutationLifecycle,
    options: {
      readonly authorized?: boolean,
      readonly queue?: ConnectionQueue,
      readonly state?: { elevated: boolean },
    } = {},
  ) {
    this.#entities = entities
    this.#lifecycle = lifecycle
    this.#native = native
    this.#authorized = options.authorized ?? false
    this.#queue = options.queue ?? new ConnectionQueue()
    this.#state = options.state ?? { elevated: false }
    this.#publicSql = guardedSql(native, () => {
      this.#assertActive()
      if (this.#state.elevated && !this.#authorized) {
        throw new Error('Ordinary database access is unavailable during fixture owner elevation')
      }
    })
    this.#mutations = entities
      ? mutationRunner(entities, native, lifecycle, work => this.savepoint(async () => work()))
      : undefined
  }

  /**
   * Whether this scope still accepts work.
   * @returns `true` until {@link close} runs.
   */
  get active(): boolean {
    return this.#active
  }

  /**
   * Whether this scope may run during owner elevation.
   * @returns The immutable authorization flag.
   */
  get authorized(): boolean {
    return this.#authorized
  }

  /**
   * Shared role/elevation state for the connection.
   * @returns The mutable root state.
   */
  get state(): { elevated: boolean } {
    return this.#state
  }

  /**
   * The underlying native transaction client for trusted internal work.
   * @returns The native transaction SQL.
   */
  get native(): TransactionSQL {
    return this.#native as TransactionSQL
  }

  /**
   * Serialize work on the shared fixture connection.
   * @param work - Work to run after the previous unit.
   * @param heldMessage - Message when called from inside its own held unit.
   * @returns The work result.
   */
  serialize<T>(
    work: () => T | Promise<T>,
    heldMessage?: string,
  ): Promise<T> {
    return this.#queue.run(work, heldMessage)
  }

  /**
   * Transaction-scoped native Bun SQL.
   * @returns The guarded SQL client for this scope.
   */
  get sql(): SQL {
    this.#assertActive()
    return this.#publicSql
  }

  create<Target extends string>(
    target: Target,
    values: MutationValues,
  ): Promise<MutationTargetRecord<Target>>
  create<RecordShape extends MutationRecord = MutationRecord>(
    target: string,
    values: MutationValues,
  ): Promise<RecordShape>
  create(target: string, values: Iterable<MutationValues>): Promise<CreateResult>
  create(target: string, values: MutationValues | Iterable<MutationValues>): Promise<MutationRecord | CreateResult> {
    this.#assertActive()
    if (!this.#mutations) {
      return Promise.reject(new Error('No entity definitions are configured for this database'))
    }
    return this.#mutations.create(target, values as MutationValues) as Promise<MutationRecord | CreateResult>
  }

  delete(entity: string, filter: MutationFilter, options?: DeleteOptions): Promise<DeleteResult> {
    this.#assertActive()
    if (!this.#mutations) {
      return Promise.reject(new Error('No entity definitions are configured for this database'))
    }
    return this.#mutations.delete(entity, filter, options)
  }

  edit<Target extends string>(
    target: Target,
    filter: MutationFilter,
    changes: MutationValues,
  ): Promise<EditResult<MutationTargetRecord<Target>>>
  edit(entity: string, filter: MutationFilter, changes: MutationValues): Promise<EditResult>
  edit(target: string, filter: MutationFilter, changes: MutationValues): Promise<EditResult> {
    this.#assertActive()
    if (!this.#mutations) {
      return Promise.reject(new Error('No entity definitions are configured for this database'))
    }
    return this.#mutations.edit(target, filter, changes)
  }

  query<T = Record<string, unknown>>(entity: string, options: QueryOptions): Promise<T[]> {
    this.#assertActive()
    if (!this.#entities) {
      return Promise.reject(new Error('No entity definitions are configured for this database'))
    }
    return queryEntity<T>(this.#native, this.#entities, entity, options)
  }

  async savepoint<T>(
    work: (transaction: DatabaseTransaction) => T | Promise<T>,
    options: { readonly authorized?: boolean } = {},
  ): Promise<T> {
    this.#assertActive()
    const lifecycle = this.#lifecycle.child()
    const restore = this.#lifecycle.snapshot()
    try {
      return await (this.#native as TransactionSQL).savepoint(async sql => {
        const child = new DatabaseTransactionScope(this.#entities, sql, lifecycle, {
          authorized: options.authorized ?? this.#authorized,
          queue: this.#queue,
          state: this.#state,
        })
        try {
          return await work(child)
        } finally {
          child.close()
        }
      })
    } catch (error) {
      restore()
      throw error
    }
  }

  upsert<Target extends string>(
    target: Target,
    filter: MutationFilter,
    values: MutationValues,
  ): Promise<UpsertResult<MutationTargetRecord<Target>>>
  upsert(entity: string, filter: MutationFilter, values: MutationValues): Promise<UpsertResult>
  upsert(target: string, filter: MutationFilter, values: MutationValues): Promise<UpsertResult> {
    this.#assertActive()
    if (!this.#mutations) {
      return Promise.reject(new Error('No entity definitions are configured for this database'))
    }
    return this.#mutations.upsert(target, filter, values)
  }

  /**
   * Validate the transaction-final state of every Graph-native write.
   * @returns A promise that resolves when the scope is valid.
   */
  async validate(): Promise<void> {
    this.#assertActive()
    if (this.#entities) await validateTransactionState(this.#entities, this.#lifecycle, this.#native)
  }

  /** Mark this scope complete without ending a shared parent scope. */
  close(): void {
    this.#active = false
    this.#lifecycle.close()
  }

  /** Fail when this scope has already completed. */
  #assertActive(): void {
    if (!this.#active) throw new Error('Database transaction is no longer active')
  }
}

/** Restricted role selected for scoped fixture databases. */
const SCOPED_APP_ROLE = 'basis_app'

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
/** The operational database capability without lifecycle methods. */
export type OperationalDatabase = Omit<Database, 'close' | 'closed' | 'connect'>

/** The callback-facing database capability of one explicit owner scope. */
export type OwnerDatabase = Omit<OperationalDatabase, 'asOwner'>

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

/** One scoped database root and the state shared by every logical unit. */
interface ScopedDatabase {
  /** Whether this capability is an elevated owner scope. */
  readonly owner: boolean,
  /** Whether the caller already holds the shared connection queue. */
  readonly queueHeld: boolean,
  /** Resolve the active root transaction, failing when it is absent. */
  readonly resolve: () => DatabaseTransactionScope,
  /** Installed schema selected for the scope. */
  readonly schema: string,
}

/** How one PostgresDatabase acquires its native transaction. */
type DatabaseConfig =
  | { readonly managed: { readonly authorization: boolean, readonly image?: string } }
  | { readonly pool: string | URL }
  | { readonly scoped: ScopedDatabase }

/**
 * The one PostgreSQL operational database implementation.
 *
 * Production and the test fixture differ only in how a native transaction and
 * an owner capability are acquired. Every Graph verb, query, transaction, and
 * elevation path is implemented once here.
 */
export class PostgresDatabase implements Database {
  #actor: string | null = null
  #closed = false
  #closing: Promise<void> | null = null
  #connecting: Promise<void> | null = null
  #entities: EntityDefinitions | undefined
  #live = true
  #managed: { readonly authorization: boolean, readonly image?: string } | null = null
  #ownerUrl: string | null = null
  #poolUrl: string | URL | null = null
  #pool: SQL | null = null
  #scoped: ScopedDatabase | null = null
  #service: ManagedPostgresService | null = null

  /**
   * Create one operational database capability.
   * @param source - Explicit pool URL or the internal acquisition configuration.
   * @param entities - Canonical definitions used for entity queries.
   */
  constructor(source: string | URL | DatabaseConfig, entities?: EntityDefinitions) {
    this.#entities = entities
    if (typeof source === 'string' || source instanceof URL) {
      this.#poolUrl = source
      this.#ownerUrl = String(source)
      return
    }
    if ('pool' in source) {
      this.#poolUrl = source.pool
      this.#ownerUrl = String(source.pool)
      return
    }
    if ('managed' in source) {
      this.#managed = source.managed
      this.#service = new ManagedPostgresService({ image: source.managed.image })
      return
    }
    this.#scoped = source.scoped
  }

  /**
   * Build one scoped capability over the active transaction resolver.
   * @param resolve - Active transaction resolver.
   * @param entities - Definitions selected for the scope.
   * @param schema - Installed schema selected for the scope.
   * @param owner - Whether this capability is an elevated owner scope.
   * @param queueHeld - Whether the caller already holds the shared connection queue.
   * @returns The scoped capability.
   */
  static scoped(
    resolve: () => DatabaseTransactionScope,
    entities: EntityDefinitions,
    schema: string,
    owner = false,
    queueHeld = false,
  ): PostgresDatabase {
    return new PostgresDatabase({
      scoped: { owner, queueHeld, resolve, schema },
    }, entities)
  }

  /**
   * Create the managed database capability for a server.
   * @param entities - Canonical definitions used for entity queries.
   * @param authorization - Whether to provision the restricted application role.
   * @param image - Optional managed PostgreSQL image.
   * @returns The managed capability.
   */
  static managed(
    entities: EntityDefinitions | undefined,
    authorization: boolean,
    image?: string,
  ): PostgresDatabase {
    return new PostgresDatabase({
      managed: { authorization, ...(image === undefined ? {} : { image }) },
    }, entities)
  }

  /**
   * Whether the capability has been closed.
   * @returns `true` once close or fixture invalidation started.
   */
  get closed(): boolean {
    return this.#scoped ? !this.#live : this.#closed
  }

  /**
   * The operational SQL capability.
   * @returns The pool, fixture guard, or the fallback before a test scope exists.
   */
  get sql(): SQL {
    if (this.#scoped) {
      this.#assertUsable()
      return this.#scoped.resolve().sql
    }
    if (!this.#pool) throw new Error('Database is not connected')
    return this.#pool
  }

  /**
   * Entity definitions attached to the active fixture scope.
   * @returns The selected definitions.
   * @throws {Error} Outside a fixture scope.
   */
  get entities(): EntityDefinitions {
    if (!this.#entities) throw new Error('No entity definitions are configured for this database')
    return this.#entities
  }

  /**
   * Schema selected for the active fixture scope.
   * @returns The installed schema name, or an empty string outside a fixture.
   */
  get schema(): string {
    return this.#scoped?.schema ?? ''
  }

  /**
   * The active scoped root transaction.
   * @returns The root transaction scope.
   * @throws {Error} Outside a scoped capability.
   */
  get scope(): DatabaseTransactionScope {
    if (!this.#scoped) throw new Error('Database is not scoped')
    return this.#scoped.resolve()
  }

  /**
   * Establishes the pool or managed service connection.
   * @returns A promise that resolves once the database is reachable.
   */
  async connect(): Promise<void> {
    if (this.#scoped) return await Promise.resolve()
    if (this.#closed) throw new Error('Database is closed')
    if (this.#managed) return await this.#connectManaged()
    return await this.#ensurePool()
  }

  /**
   * Closes only this process's pool. A fixture scope is owned by its test.
   * @returns A promise that resolves when teardown finishes.
   */
  close(): Promise<void> {
    if (this.#scoped) {
      this.#expire()
      return Promise.resolve()
    }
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
    const fixture = this.#scoped
    if (fixture) {
      if (fixture.owner) throw new Error('Nested fixture owner elevation is not supported')
      const root = fixture.resolve()
      const run = async (): Promise<T> => {
        this.#assertUsable()
        if (fixture.resolve() !== root) throw new Error('Database transaction is no longer active')
        if (root.state.elevated) throw new Error('Nested fixture owner elevation is not supported')
        root.state.elevated = true
        try {
          return await root.savepoint(async child => {
            await (child as DatabaseTransactionScope).native.unsafe('reset role').simple()
            const owner = PostgresDatabase.scoped(
              () => child as DatabaseTransactionScope,
              this.entities,
              fixture.schema,
              true,
              true,
            )
            owner.setActor(this.#actor)
            try {
              const result = await work(owner as unknown as OwnerDatabase)
              await (child as DatabaseTransactionScope).native.unsafe(
                `set local role ${quoteIdentifier(SCOPED_APP_ROLE)}`,
              ).simple()
              return result
            } finally {
              owner.#expire()
            }
          }, { authorized: true })
        } finally {
          root.state.elevated = false
        }
      }
      return await (fixture.queueHeld ? run() : root.serialize(
        run,
        'Nested fixture owner elevation is not supported',
      ))
    }
    if (this.#ownerUrl === null) throw new Error('Database is not connected')
    const owner = new PostgresDatabase(this.#ownerUrl, this.#entities)
    try {
      await owner.connect()
      return await work(owner as unknown as OwnerDatabase)
    } finally {
      await owner.close()
    }
  }

  /**
   * Create one entity, named relationship, or a finite batch atomically.
   * @param target - Exact concrete entity or relationship name.
   * @param values - One value object or finite iterable.
   * @returns The hydrated record for one object, or the created count for a batch.
   */
  create<Target extends string>(
    target: Target,
    values: MutationValues,
  ): Promise<MutationTargetRecord<Target>>
  create<RecordShape extends MutationRecord = MutationRecord>(
    target: string,
    values: MutationValues,
  ): Promise<RecordShape>
  create(target: string, values: Iterable<MutationValues>): Promise<CreateResult>
  create(
    target: string,
    values: MutationValues | Iterable<MutationValues>,
  ): Promise<MutationRecord | CreateResult> {
    return this.tx(transaction => (
      transaction.create(target, values as MutationValues)
    )) as Promise<MutationRecord | CreateResult>
  }

  /**
   * Delete every actor-authorized match.
   * @param entity - Entity or abstract ancestor name.
   * @param filter - Existing filter form.
   * @param options - Identity deletion mode.
   * @returns The deleted count.
   */
  delete(entity: string, filter: MutationFilter, options?: DeleteOptions): Promise<DeleteResult> {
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
   * @throws {Error} When the database is closed, unconfigured, or the query is invalid.
   */
  query<T = Record<string, unknown>>(entity: string, options: QueryOptions): Promise<T[]> {
    return this.tx(transaction => transaction.query<T>(entity, options))
  }

  /**
   * Runs one logical transaction through the canonical acquisition seam.
   * @param callback - Transaction-scoped work with native SQL and mutation verbs.
   * @returns The callback result after commit or fixture savepoint success.
   * @throws {Error} When the database is closed or the callback fails.
   */
  async tx<T>(callback: (tx: DatabaseTransaction) => T | Promise<T>): Promise<T> {
    const fixture = this.#scoped
    if (fixture) {
      const root = fixture.resolve()
      const run = async (): Promise<T> => {
        this.#assertUsable()
        if (!root.active || fixture.resolve() !== root) {
          throw new Error('Database transaction is no longer active')
        }
        return await root.native.savepoint(native => this.#runUnit(
          native,
          callback,
          fixture,
          root.state,
          fixture.owner || root.authorized,
          true,
        ))
      }
      return await (fixture.queueHeld ? run() : root.serialize(run))
    }
    if (this.#closed) throw new Error('Database is closed')
    if (!this.#pool) throw new Error('Database is not connected')
    const { result } = await this.#pool.begin(async native => ({
      result: await this.#runUnit(native, callback, null, undefined, false, false),
    }))
    return result
  }

  /**
   * Run one logical unit through the single transaction body.
   * @param native - Native transaction or savepoint client.
   * @param callback - Caller work.
   * @param fixture - Fixture state, or null for a pooled transaction.
   * @param state - Root role/elevation state, or undefined for a pooled unit.
   * @param authorized - Whether this unit may run during owner elevation.
   * @param restoreActor - Whether to restore the fixture actor before release.
   * @returns The callback result after validation.
   */
  async #runUnit<T>(
    native: SQL,
    callback: (tx: DatabaseTransaction) => T | Promise<T>,
    fixture: ScopedDatabase | null,
    state: { elevated: boolean } | undefined,
    authorized: boolean,
    restoreActor: boolean,
  ): Promise<T> {
    const lifecycle = new MutationLifecycle()
    const scope = new DatabaseTransactionScope(this.#entities, native, lifecycle, {
      ...(state === undefined ? {} : { state }),
      authorized,
    })
    try {
      const [prior] = await scope.native<{ actor: string | null }[]>`
        SELECT current_setting('actor.id', TRUE) AS actor
      `
      if (fixture && !fixture.owner) {
        await scope.native.unsafe(`set local role ${quoteIdentifier(SCOPED_APP_ROLE)}`).simple()
        const searchPath = `${quoteIdentifier(fixture.schema)}, public, basis, pg_temp`
        await scope.native`SELECT set_config('search_path', ${searchPath}, true)`
      }
      const inherited = prior?.actor
      const configured = this.#actor ?? ''
      const override = inherited !== null && inherited !== undefined && inherited !== configured
        ? inherited === '' ? null : inherited
        : undefined
      const actor = override !== undefined
        ? override
        : currentActor()?.id ?? this.#actor
      await bindActor(scope.sql, actor)
      const value = await callback(scope)
      await scope.validate()
      if (restoreActor) await bindActor(scope.sql, prior?.actor ?? null)
      return value
    } finally {
      scope.close()
    }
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
   * Set the actor bound to every fixture logical transaction.
   * @param actor - Verified canonical user id, or null for anonymous.
   */
  setActor(actor: string | null): void {
    this.#actor = actor
  }

  /** Mark this capability complete without ending its parent transaction. */
  #expire(): void {
    this.#live = false
  }

  /** Fail when ordinary access is attempted during owner elevation. */
  #assertUsable(): void {
    const fixture = this.#scoped
    if (!fixture) return
    if (!this.#live) throw new Error('Fixture database capability is no longer active')
    if (fixture.owner) return
    if (fixture.resolve().state.elevated) {
      throw new Error('Ordinary database access is unavailable during fixture owner elevation')
    }
  }

  /** Reconcile the managed service, then connect this process's pool. */
  async #connectManaged(): Promise<void> {
    if (!this.#connecting) {
      const connecting = (async () => {
        const managed = this.#managed
        if (!managed || !this.#service) throw new Error('Managed database is not configured')
        const { appUrl, ownerUrl } = await this.#service.ensure(managed.authorization)
        this.#ownerUrl = ownerUrl
        await this.#connectWhenReady(managed.authorization ? appUrl as string : ownerUrl)
      })()
      this.#connecting = connecting
      void connecting.catch(() => {
        if (this.#connecting === connecting) this.#connecting = null
      })
    }
    await this.#connecting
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
      const pool = new SQL({ ...POOL_DEFAULTS, url })
      try {
        await pool.connect()
        if (this.#closed) {
          await pool.close()
          throw new Error('Database is closed')
        }
        this.#pool = pool
        return
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error))
        await pool.close().catch(() => undefined)
      }
      await Bun.sleep(READY_POLL_MS)
    }

    const containerName = this.#service?.containerName ?? 'basis-postgres'
    const logs = await runAsync`docker logs ${containerName}`
    throw new Error(
      `PostgreSQL did not accept connections within ${READY_TIMEOUT_MS}ms ` +
      `(${lastError?.message ?? 'no connection'}):\n${logs.stdout}${logs.stderr}`,
    )
  }

  /** Connect an explicit pool once. */
  async #ensurePool(): Promise<void> {
    if (this.#pool) return
    if (!this.#connecting) {
      if (this.#poolUrl === null) throw new Error('Database is not configured')
      const pool = new SQL({ ...POOL_DEFAULTS, url: this.#poolUrl })
      const connecting = pool.connect().then(() => {
        this.#pool = pool
      })
      this.#connecting = connecting
      void connecting.catch(() => {
        if (this.#connecting === connecting) this.#connecting = null
      })
    }
    await this.#connecting
  }

  /** Waits for in-flight startup, then closes only this process's pool. */
  async #stop(): Promise<void> {
    await this.#connecting?.catch(() => undefined)
    await this.#pool?.close()
    this.#pool = null
  }
}

/**
 * Bind the verified actor to one transaction-scoped connection.
 * @param sql - Native transaction SQL.
 * @param actor - Verified canonical user id, or null for anonymous.
 */
async function bindActor(sql: SQL, actor: string | null): Promise<void> {
  await sql`
    SELECT set_config('actor.id', ${actor ?? ''}, TRUE)
  `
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
 * Create the one managed database capability for a server.
 * @param options - Internal Graph-derived configuration and optional image.
 * @returns The managed database capability.
 */
export function createDatabase(options: ManagedDatabaseOptions = {}): Database {
  return PostgresDatabase.managed(
    options.entities,
    options.authorization ?? false,
    options.image,
  )
}

/**
 * Quote one PostgreSQL identifier.
 * @param identifier - Identifier to quote.
 * @returns The quoted identifier.
 */
function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`
}
