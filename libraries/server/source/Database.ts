import { runAsync } from 'basis/utilities'
import type { TransactionSQL } from 'bun'
import { SQL } from 'bun'
import { currentActor } from './ActorContext'
import type { EntityDefinitions } from './EntityDefinitions'
import { ManagedPostgresService } from './ManagedPostgresService'
import type { CreateResult, DeleteOptions, DeleteResult, EditResult, MutationDatabase, MutationFilter, MutationRecord, MutationTargetRecord, MutationValues, UpsertResult } from './Mutation'
import { MutationLifecycle, mutationRunner, validateTransactionState } from './Mutation'
import { compilePolymorphicQuery } from './PolymorphicQuery'
import type { Filter } from './Predicate'
export { managedDatabaseIdentity } from './ManagedPostgresService'
import type { OrderBy } from './SQL'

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

  /**
   * Create one transaction scope.
   * @param entities - Canonical definitions, or undefined when unconfigured.
   * @param native - Bun transaction or savepoint client.
   * @param lifecycle - Lifecycle owning this scope and its mutation state.
   */
  constructor(
    entities: EntityDefinitions | undefined,
    native: SQL,
    lifecycle: MutationLifecycle,
  ) {
    this.#entities = entities
    this.#lifecycle = lifecycle
    this.#mutations = entities
      ? mutationRunner(entities, native, lifecycle, work => this.savepoint(async () => work()))
      : undefined
    this.#native = native
  }

  /**
   * Transaction-scoped native Bun SQL.
   * @returns The native SQL client for this scope.
   */
  get sql(): SQL {
    this.#assertActive()
    return this.#native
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

  async savepoint<T>(work: (transaction: DatabaseTransaction) => T | Promise<T>): Promise<T> {
    this.#assertActive()
    const lifecycle = this.#lifecycle.child()
    const restore = this.#lifecycle.snapshot()
    try {
      return await (this.#native as TransactionSQL).savepoint(async sql => {
        const child = new DatabaseTransactionScope(this.#entities, sql, lifecycle)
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

  /**
   * Run one fresh logical transaction and merge its subjects on success.
   * @param work - Logical transaction work.
   * @returns The callback result after the logical unit validates.
   */
  async logical<T>(work: (transaction: DatabaseTransaction) => T | Promise<T>): Promise<T> {
    this.#assertActive()
    return await (this.#native as TransactionSQL).savepoint(async sql => {
      const lifecycle = new MutationLifecycle()
      const child = new DatabaseTransactionScope(this.#entities, sql, lifecycle)
      try {
        const result = await work(child)
        await child.validate()
        this.#lifecycle.absorb(lifecycle)
        return result
      } finally {
        child.close()
      }
    })
  }

  /**
   * Rebind this active transaction to another definition set.
   * @param entities - Definitions for the rebound scope.
   * @returns The rebound transaction scope.
   */
  rebind(entities: EntityDefinitions | undefined): DatabaseTransactionScope {
    this.#assertActive()
    return new DatabaseTransactionScope(entities, this.#native, this.#lifecycle)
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

/** Internal result wrapper used to roll a fixture transaction back. */
class RollbackResult {
  /** Caller-visible result carried through the rollback. */
  readonly value: unknown

  /**
   * Carry one result through a rollback.
   * @param value - Caller-visible result.
   */
  constructor(value: unknown) {
    this.value = value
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

/** One narrow privileged provisioning connection. */
export interface TestAdminConnection {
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

const TEST_ADMIN_CONNECTIONS = new WeakMap<object, () => Promise<TestAdminConnection>>()

/**
 * Open the explicit privileged provisioning connection registered for a database.
 * @param database - The restricted database capability.
 * @returns A short-lived administrative connection.
 * @throws {Error} When the database has no trusted provisioner.
 */
export async function withTestAdmin(database: Database): Promise<TestAdminConnection> {
  const opener = TEST_ADMIN_CONNECTIONS.get(database)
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

/**
 * A PostgreSQL pool backed by an explicit connection URL.
 *
 * Instances are owned by the server; callers reach them through `server.db`.
 */
export class PoolDatabase implements OwnerDatabase {
  #closed = false
  #closing: Promise<void> | null = null
  #entities: EntityDefinitions | undefined
  #sql: SQL

  /**
   * Creates the pool.
   * @param url - The PostgreSQL connection URL.
   * @param entities - Canonical definitions used for entity queries.
   */
  constructor(url: string | URL, entities?: EntityDefinitions) {
    this.#entities = entities
    this.#sql = new SQL({ ...POOL_DEFAULTS, url })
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
   * @returns The underlying Bun SQL instance.
   */
  get sql(): SQL {
    return this.#sql
  }

  /**
   * Establishes the pool's initial connection.
   * @returns A promise that resolves once the connection is established.
   * @throws {Error} When the server is unreachable or the pool is closed.
   */
  async connect(): Promise<void> {
    if (this.#closed) throw new Error('Database is closed')
    await this.#sql.connect()
  }

  /**
   * Closes the pool exactly once. Later calls resolve with the same result.
   * @returns A promise that resolves when the pool is closed.
   */
  close(): Promise<void> {
    if (!this.#closing) {
      this.#closed = true
      this.#closing = this.#sql.close()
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
    return this.#mutate(transaction => (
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
    return this.#mutate(transaction => transaction.delete(entity, filter, options))
  }

  /**
   * Patch every actor-authorized match.
   * @param entity - Entity or abstract ancestor name.
   * @param filter - Existing filter form.
   * @param changes - Field values to patch.
   * @returns The edited count.
   */
  edit(entity: string, filter: MutationFilter, changes: MutationValues): Promise<EditResult> {
    return this.#mutate(transaction => transaction.edit(entity, filter, changes))
  }

  /**
   * Project effective scalar and singular reference paths from one entity.
   * @param entity - Exact canonical entity name.
   * @param options - Scalar fields and singular reference paths to project.
   * @returns The selected rows.
   * @throws {Error} When no definitions are configured, the pool is closed, or the query is invalid.
   */
  async query<T = Record<string, unknown>>(entity: string, options: QueryOptions): Promise<T[]> {
    if (this.#closed) throw new Error('Database is closed')
    if (!this.#entities) throw new Error('No entity definitions are configured for this database')
    return this.tx(tx => tx.query<T>(entity, options))
  }

  /**
   * Runs a callback inside a Bun transaction on this pool.
   * @param callback - Transaction-scoped work with native SQL and mutation verbs.
   * @returns The callback result after commit.
   * @throws {Error} When the pool is closed or the callback fails.
   */
  async tx<T>(callback: (tx: DatabaseTransaction) => T | Promise<T>): Promise<T> {
    if (this.#closed) throw new Error('Database is closed')
    const { result } = await this.#sql.begin(async native => {
      const lifecycle = new MutationLifecycle()
      const scope = new DatabaseTransactionScope(this.#entities, native, lifecycle)
      try {
        await native`select set_config('actor.id', ${currentActor()?.id ?? ''}, true)`
        const value = await callback(scope)
        if (this.#entities) await validateTransactionState(this.#entities, lifecycle, native)
        return { result: value }
      } finally {
        scope.close()
      }
    })
    return result
  }

  /**
   * Run one callback inside a transaction that always rolls back.
   * Internal fixture boundary; the callback result is carried through rollback.
   * @param callback - Transaction-scoped work.
   * @param entities - Definitions selected for this test scope.
   * @returns The callback result after rollback.
   */
  async testTransaction<T>(
    callback: (tx: DatabaseTransaction) => T | Promise<T>,
    entities: EntityDefinitions | undefined = this.#entities,
  ): Promise<T> {
    if (this.#closed) throw new Error('Database is closed')
    try {
      await this.#sql.begin(async native => {
        const lifecycle = new MutationLifecycle()
        const scope = new DatabaseTransactionScope(entities, native, lifecycle)
        try {
          await native`select set_config('actor.id', ${currentActor()?.id ?? ''}, true)`
          const result = await callback(scope)
          if (entities) await validateTransactionState(entities, lifecycle, native)
          throw new RollbackResult(result)
        } finally {
          scope.close()
        }
      })
      throw new Error('Rollback transaction completed without rolling back')
    } catch (error) {
      if (!(error instanceof RollbackResult)) throw error
      return error.value as T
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
    return this.#mutate(transaction => transaction.upsert(entity, filter, values))
  }

  /**
   * Run one mutation through the standard pooled transaction boundary.
   * @param work - Mutation work.
   * @returns The mutation result.
   */
  #mutate<T>(work: (transaction: DatabaseTransaction) => Promise<T>): Promise<T> {
    return this.tx(work)
  }
}

/** The scoped operational database capability exposed by one fixture callback. */
export class PostgresDatabase implements Omit<Database, 'close' | 'closed' | 'connect'> {
  #appRoleActive = false
  #entities: EntityDefinitions
  #live = true
  #owner: boolean
  #ownerActive = false
  #root: DatabaseTransactionScope
  #schema: string
  #schemaFor: (entities: EntityDefinitions) => Promise<string>

  /**
   * Create one scoped fixture database.
   * @param root - Canonical transaction scope for this test.
   * @param entities - Entity definitions selected for the scope.
   * @param schema - Installed schema selected for the scope.
   * @param schemaFor - Canonical schema resolver for internal definition switches.
   * @param owner - Whether this capability is an elevated owner scope.
   */
  constructor(
    root: DatabaseTransactionScope,
    entities: EntityDefinitions,
    schema: string,
    schemaFor: (entities: EntityDefinitions) => Promise<string>,
    owner = false,
  ) {
    this.#root = root
    this.#entities = entities
    this.#schema = schema
    this.#schemaFor = schemaFor
    this.#owner = owner
  }

  /**
   * Entity definitions attached to the active scope.
   * @returns The selected definitions.
   */
  get entities(): EntityDefinitions {
    return this.#entities
  }

  /**
   * Schema selected for the active scope.
   * @returns The selected schema name.
   */
  get schema(): string {
    return this.#schema
  }

  /**
   * Transaction-scoped native SQL for this scope.
   * @returns The native SQL client.
   */
  get sql(): DatabaseTransaction['sql'] {
    this.#assertRestricted()
    this.#assertLive()
    const target = this.#root.sql
    return new Proxy(target, {
      apply: (callable, thisArg, args) => {
        this.#assertRestricted()
        this.#assertLive()
        return Reflect.apply(callable, thisArg, args)
      },
      get: (source, property, receiver) => {
        this.#assertRestricted()
        this.#assertLive()
        if (property === 'begin' || property === 'reserve' || property === 'transaction') {
          throw new Error('Transaction control is owned by the fixture database capability')
        }
        const value = Reflect.get(source, property, receiver)
        return typeof value === 'function' ? value.bind(source) : value
      },
    })
  }

  /**
   * Run work with explicit owner privileges inside the same test transaction.
   * @param work - Work using the elevated owner capability.
   * @returns The callback result after the owner savepoint settles.
   */
  async asOwner<T>(work: (database: OwnerDatabase) => Promise<T>): Promise<T> {
    if (this.#ownerActive) throw new Error('Nested fixture owner elevation is not supported')
    this.#assertRestricted()
    this.#assertLive()
    this.#ownerActive = true
    try {
      return await this.#root.savepoint(async child => {
        await child.sql.unsafe('reset role').simple()
        const owner = new PostgresDatabase(
          child as DatabaseTransactionScope,
          this.#entities,
          this.#schema,
          this.#schemaFor,
          true,
        )
        try {
          const result = await work(owner as unknown as OwnerDatabase)
          if (this.#appRoleActive) {
            await child.sql.unsafe(`set local role ${quoteIdentifier(SCOPED_APP_ROLE)}`).simple()
          }
          return result
        } finally {
          owner.invalidate()
        }
      })
    } finally {
      this.#ownerActive = false
    }
  }

  /** Mark the restricted application role as active for owner restoration. */
  markAppRole(): void {
    this.#appRoleActive = true
  }

  /** Mark this capability and its transaction scope complete. */
  invalidate(): void {
    this.#live = false
    this.#root.close()
  }

  /**
   * Run one expected-failure savepoint unit.
   * @param work - Work expected to reject.
   * @returns The original failure.
   */
  async captureError(work: (database: PostgresDatabase) => Promise<unknown>): Promise<unknown> {
    this.#assertRestricted()
    try {
      await this.tx(async () => {
        await work(this)
      })
    } catch (error) {
      return error
    }
    throw new Error('Expected database operation to fail')
  }

  /**
   * Create one entity, relationship, or finite batch atomically.
   * @returns The created record or count.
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
    this.#assertRestricted()
    this.#assertLive()
    return this.tx(tx => tx.create(target, values as MutationValues)) as Promise<MutationRecord | CreateResult>
  }

  /**
   * Delete every actor-authorized match.
   * @param entity - Entity or relationship target.
   * @param filter - Existing filter form.
   * @param options - Identity deletion mode.
   * @returns The deleted count.
   */
  delete(entity: string, filter: MutationFilter, options?: DeleteOptions): Promise<DeleteResult> {
    this.#assertRestricted()
    this.#assertLive()
    return this.tx(tx => tx.delete(entity, filter, options))
  }

  /**
   * Patch every actor-authorized match.
   * @returns The edited count and optional record.
   */
  edit<Target extends string>(
    target: Target,
    filter: MutationFilter,
    changes: MutationValues,
  ): Promise<EditResult<MutationTargetRecord<Target>>>
  edit(entity: string, filter: MutationFilter, changes: MutationValues): Promise<EditResult>
  edit(target: string, filter: MutationFilter, changes: MutationValues): Promise<EditResult> {
    this.#assertRestricted()
    this.#assertLive()
    return this.tx(tx => tx.edit(target, filter, changes))
  }

  /**
   * Query one canonical entity.
   * @param entity - Canonical entity name.
   * @param options - Query options.
   * @returns The selected rows.
   */
  query<T = Record<string, unknown>>(entity: string, options: QueryOptions): Promise<T[]> {
    this.#assertRestricted()
    this.#assertLive()
    return this.#root.query<T>(entity, options)
  }

  /**
   * Run work inside one nested savepoint with transaction-final validation.
   * @param callback - Transaction-scoped work.
   * @returns The callback result after the savepoint settles.
   */
  tx<T>(callback: (tx: DatabaseTransaction) => T | Promise<T>): Promise<T> {
    this.#assertRestricted()
    this.#assertLive()
    return this.#root.savepoint(async child => {
      const result = await callback(child)
      await (child as DatabaseTransactionScope).validate()
      return result
    })
  }

  /**
   * Edit exactly one authorized match or create one.
   * @returns Which branch ran and its record.
   */
  upsert<Target extends string>(
    target: Target,
    filter: MutationFilter,
    values: MutationValues,
  ): Promise<UpsertResult<MutationTargetRecord<Target>>>
  upsert(entity: string, filter: MutationFilter, values: MutationValues): Promise<UpsertResult>
  upsert(target: string, filter: MutationFilter, values: MutationValues): Promise<UpsertResult> {
    this.#assertRestricted()
    this.#assertLive()
    return this.tx(tx => tx.upsert(target, filter, values))
  }

  /**
   * Select another installed definition set for internal engine proofs.
   * @param entities - Definitions to install and select.
   * @returns A promise that resolves after the scope switches.
   */
  async use(entities: EntityDefinitions): Promise<void> {
    this.#assertLive()
    const schema = await this.#schemaFor(entities)
    if (schema !== this.#schema) {
      await this.#root.sql.unsafe(
        `set local search_path to ${quoteIdentifier(schema)}, public, basis, pg_temp`,
      ).simple()
      this.#schema = schema
    }
    this.#entities = entities
    this.#root = this.#root.rebind(entities)
  }

  /** Fail when ordinary access is attempted during owner elevation. */
  #assertRestricted(): void {
    if (this.#owner) return
    if (this.#ownerActive) {
      throw new Error('Ordinary database access is unavailable during fixture owner elevation')
    }
  }

  /** Fail when this scoped capability has completed. */
  #assertLive(): void {
    if (!this.#live) throw new Error('Fixture database capability is no longer active')
  }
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
  #database: PoolDatabase | null = null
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
    return this.#database.create(target, values as MutationValues) as Promise<RecordShape | CreateResult>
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
    const owner = new PoolDatabase(this.#ownerUrl, this.#entities)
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
    TEST_ADMIN_CONNECTIONS.set(this, async () => {
      const pool = new PoolDatabase(ownerUrl)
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

      const database = new PoolDatabase(url, this.#entities)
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

/**
 * Quote one PostgreSQL identifier.
 * @param identifier - Identifier to quote.
 * @returns The quoted identifier.
 */
function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`
}
