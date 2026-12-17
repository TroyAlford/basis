import type { SQL as BunSQL, TransactionSQL } from 'bun'
import { randomUUID } from 'node:crypto'
import type { ArrayFieldDefinition, DerivedCollectionDefinition, EffectiveFieldDefinition, EntityDefinition, EntityDefinitions, FieldDefinition, RelationshipDefinition, ScalarArrayElementDefinition } from './EntityDefinitions'
import { FieldType, isCanonicalSnowflake, isCanonicalUUID, relationshipRecordFields, relationshipView } from './EntityDefinitions'
import { ADMIN_ROLE_ID } from './Graph'
import { Operator } from './Operator'
import { compileEntityRecordQuery, compilePolymorphicQuery, compileRelationshipMutationQuery } from './PolymorphicQuery'
import { postgresScalarType } from './PostgresTypes'
import type { Filter } from './Predicate'
import type { SqlFragment } from './SQL'
import { sqlConcat, sqlFragment, sqlText, sqlValue } from './SQL'

/** Maximum records accepted by one bulk mutation. */
export const MAX_MUTATION_BATCH = 1_000

/** Conservative per-statement parameter budget for keyed identity populations. */
const KEYED_POPULATION_PARAMETER_LIMIT = 65_000

/** Final Graph-native subject state inside one native transaction. */
type SubjectState = 'deleted' | 'written'
/** Entity or relationship subjects touched by Graph-native verbs inside one transaction. */
const affectedSubjects = new WeakMap<object, Map<string, Map<string, WrittenSubject>>>()

/** One written or deleted entity or relationship subject. */
interface WrittenSubject {
  /** Canonical persisted identity. */
  readonly identity: RecordIdentity,
  /** Final operation on the identity. */
  readonly state: SubjectState,
}

/** Metadata attached to hydrated records returned by Graph mutations. */
interface RecordMetadata {
  /** Canonical persisted identity. */
  readonly identity: RecordIdentity,
  /** Whether the record is an entity or relationship record. */
  readonly kind: 'entity' | 'relationship',
}

/** Hidden metadata key carried by every hydrated mutation record. */
const RECORD_METADATA = Symbol.for('basis.mutation.record')
/** Records whose persisted identity has been removed in this transaction. */
const retiredRecords = new WeakSet<object>()

/**
 * Controls whether transaction-bound collection navigators remain usable.
 */
export class MutationLifecycle {
  #active = true
  readonly #guard: (() => void) | undefined

  /**
   * Create one transaction lifecycle.
   * @param guard - Optional scope guard evaluated while the lifecycle is active.
   */
  constructor(guard?: () => void) {
    this.#guard = guard
  }

  /**
   * Whether the originating transaction still accepts work.
   * @returns Whether the lifecycle remains active.
   */
  get active(): boolean {
    return this.#active
  }

  /** Mark the originating transaction complete. */
  close(): void {
    this.#active = false
  }

  /** Fail unless the originating transaction is still active and authorized. */
  assertActive(): void {
    if (!this.#active) {
      throw new MutationError(
        'operation',
        'Transaction is no longer active; collection mutation targets cannot be used after their transaction completed',
      )
    }
    this.#guard?.()
  }
}

/**
 * Record one Graph-native entity or relationship subject for transaction-final validation.
 * @param sql - Transaction-scoped SQL client.
 * @param identity - Concrete entity or relationship identity.
 * @param state - Final operation on the identity.
 */
function recordSubject(
  sql: object,
  identity: RecordIdentity,
  state: SubjectState = 'written',
): void {
  const subjects = affectedSubjects.get(sql) ?? new Map<string, Map<string, WrittenSubject>>()
  const entries = subjects.get(identity.target) ?? new Map<string, WrittenSubject>()
  entries.set(identityKey(identity), { identity, state })
  subjects.set(identity.target, entries)
  affectedSubjects.set(sql, subjects)
}

/**
 * Read the final Graph-native subject states inside one native transaction.
 * @param sql - Transaction-scoped SQL client.
 * @returns Entity or relationship names mapped to written subjects.
 */
function writtenSubjects(sql: object): ReadonlyMap<string, ReadonlyMap<string, WrittenSubject>> {
  return affectedSubjects.get(sql) ?? new Map<string, ReadonlyMap<string, WrittenSubject>>()
}

/**
 * Record an edit's explicit identity transitions.
 * @param sql - Transaction-scoped SQL client.
 * @param transitions - Written before/after identity pairs.
 */
function recordTransition(
  sql: object,
  transitions: readonly IdentityTransition[],
): void {
  for (const { after, before, changed } of transitions) {
    if (!changed) continue
    if (identityKey(before) !== identityKey(after)) recordSubject(sql, before, 'deleted')
    recordSubject(sql, after)
  }
}

/**
 * Build one stable target-qualified identity key.
 * @param identity - Canonical persisted identity.
 * @returns A JSON-encoded key including the target name.
 */
function identityKey(identity: RecordIdentity): string {
  return JSON.stringify([identity.target, ...identity.keys])
}

/**
 * Snapshot the Graph-native subject state for one native transaction.
 *
 * The returned restore function puts the tracker back exactly as it was before
 * a savepoint. Nested savepoints each hold their own deep snapshot, so an inner
 * rollback cannot erase or preserve an outer scope's writes.
 * @param sql - Transaction-scoped SQL client.
 * @returns A restore function for the current tracker state.
 */
export function snapshotWrittenSubjects(sql: object): () => void {
  const current = affectedSubjects.get(sql)
  const snapshot = new Map<string, Map<string, WrittenSubject>>()
  if (current) {
    for (const [name, entries] of current) snapshot.set(name, new Map(entries))
  }
  return () => {
    if (snapshot.size === 0) affectedSubjects.delete(sql)
    else affectedSubjects.set(sql, snapshot)
  }
}

/** Stable mutation failure categories. */
export type MutationErrorCode =
  | 'authorization'
  | 'cardinality'
  | 'constraint'
  | 'filter'
  | 'infrastructure'
  | 'operation'
  | 'validation'

/** One stable, payload-rooted mutation failure. */
export class MutationError extends Error {
  /** Stable machine-readable failure category. */
  readonly code: MutationErrorCode
  /** JSON Pointer rooted in the submitted payload, when one field caused the failure. */
  readonly path?: string

  /**
   * Create a mutation failure.
   * @param code - Stable failure category.
   * @param message - Actionable diagnostic.
   * @param options - Optional payload path and cause.
   * @param options.cause - Underlying failure.
   * @param options.path - JSON Pointer rooted in the submitted payload.
   */
  constructor(
    code: MutationErrorCode,
    message: string,
    options: { readonly cause?: unknown, readonly path?: string } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'MutationError'
    this.code = code
    if (options.path !== undefined) this.path = options.path
  }
}

/** One hydrated persisted mutation record. */
export type MutationRecord = Readonly<Record<string, unknown>> & {
  /** Edit this persisted record by identity inside the active transaction. */
  readonly edit: (changes: MutationValues) => Promise<EditResult>,
  /** Concrete entity discriminator, absent on relationship records. */
  readonly entity?: string,
  /** Canonical root identity, absent on relationship records. */
  readonly id?: string,
  /** Root display name, absent on relationship records. */
  readonly name?: string,
}

/** Generated target-name to mutation-record contract map. */
export interface MutationTargets {
  /** Marker retained so generated module augmentation owns the target keys. */
  readonly __basisMutationTargets?: never,
}

/** Resolve one target's generated mutation record, or the base record when ungenerated. */
export type MutationTargetRecord<Target extends string> =
  Target extends keyof MutationTargets
    ? MutationTargets[Target] & MutationRecord
    : MutationRecord

/** Result of a batch create operation. */
export interface CreateResult {
  /** Number of entities or relationships created. */
  readonly created: number,
}

/** Result of one collection mutation. */
export interface CollectionMutationResult<RecordShape extends MutationRecord = MutationRecord> {
  /** Number of affected records. */
  readonly $matched: number,
  /** Resulting collection population. */
  readonly $total: number,
  /** Actual affected records. */
  readonly items: readonly RecordShape[],
}

/** Result of an edit operation. */
export interface EditResult<RecordShape extends MutationRecord = MutationRecord> {
  /** Number of entities edited. */
  readonly edited: number,
  /** Hydrated record when exactly one authorized row was edited. */
  readonly record?: RecordShape,
}

/** One identity-keyed conditional edit entry. */
export interface MutationEdit {
  /** Row-specific logical field changes. */
  readonly changes: MutationValues,
  /** Complete canonical identity plus optional persisted-field preconditions. */
  readonly filter: Readonly<Record<string, unknown>>,
}

/** Result of an identity-keyed batch edit operation. */
export interface BatchEditResult {
  /** Number of authorized rows matched and applied. */
  readonly edited: number,
  /** Ordered before/after identity transitions in submitted order. */
  readonly transitions: readonly EditTransition[],
}

/** Result of a delete operation. */
export interface DeleteResult {
  /** Number of entities deleted. */
  readonly deleted: number,
}

/** Options for one delete operation. */
export interface DeleteOptions {
  /** Whether to hard-delete an identity instead of soft-deleting it. */
  readonly hard?: boolean,
}

/** Result of an upsert operation. */
export interface UpsertResult<RecordShape extends MutationRecord = MutationRecord> {
  /** `1` when the create branch ran, otherwise `0`. */
  readonly created: number,
  /** `1` when the edit branch ran, otherwise `0`. */
  readonly edited: number,
  /** Hydrated created or edited record. */
  readonly record: RecordShape,
}

/** The Graph-native mutation vocabulary. */
export interface MutationDatabase {
  /**
   * Create one entity, named relationship, or a finite synchronous batch atomically.
   * @param target - Exact concrete entity or relationship name.
   * @param values - One value object or a finite iterable of value objects.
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
   * Delete every actor-authorized entity or relationship selected by the filter.
   * @param target - Exact entity, abstract ancestor, or relationship name.
   * @param filter - Existing string, structured, or shorthand filter.
   * @param options - Identity deletion mode.
   * @returns The deleted count.
   */
  delete(
    target: string,
    filter: MutationFilter,
    options?: DeleteOptions,
  ): Promise<DeleteResult>,
  /**
   * Patch every actor-authorized entity or relationship selected by the filter.
   * @param target - Exact entity, abstract ancestor, or relationship name.
   * @param filter - Existing string, structured, or shorthand filter.
   * @param changes - Field values to patch.
   * @returns The edited count, plus the record when exactly one row was edited.
   */
  edit<Target extends string>(
    target: Target,
    filter: MutationFilter,
    changes: MutationValues,
  ): Promise<EditResult<MutationTargetRecord<Target>>>,
  edit(
    target: string,
    filter: MutationFilter,
    changes: MutationValues,
  ): Promise<EditResult>,
  /**
   * Apply one heterogeneous, identity-keyed conditional edit batch atomically.
   * @param target - Concrete entity, abstract ancestor, or relationship name.
   * @param edits - Finite iterable of complete identity filters and changes.
   * @returns The matched count and ordered identity transitions.
   */
  edit(target: string, edits: Iterable<MutationEdit>): Promise<BatchEditResult>,
  /**
   * Edit exactly one authorized match, or create when none is visible to the actor.
   * @param target - Exact concrete entity or relationship name.
   * @param filter - Existing string, structured, or shorthand filter.
   * @param values - Values used by the edit or create branch.
   * @returns Which branch ran and the hydrated created or edited record.
   */
  upsert<Target extends string>(
    target: Target,
    filter: MutationFilter,
    values: MutationValues,
  ): Promise<UpsertResult<MutationTargetRecord<Target>>>,
  upsert(
    target: string,
    filter: MutationFilter,
    values: MutationValues,
  ): Promise<UpsertResult>,
}

/** One plain mutation value record. */
export type MutationValues = Readonly<Record<string, unknown>>
/** Existing canonical filter forms accepted by the read compiler. */
export type MutationFilter = Filter | Readonly<Record<string, unknown>> | string

/** One frozen persisted identity: an entity id or a relationship endpoint tuple. */
export interface RecordIdentity {
  /** Ordered key values: one entity id, or relationship endpoint identities. */
  readonly keys: readonly string[],
  /** Concrete entity or relationship name. */
  readonly target: string,
}

/** One explicit before/after identity correspondence for an edit or keyed write. */
export interface EditTransition {
  /** Persisted identity returned by PostgreSQL. */
  readonly after: RecordIdentity,
  /** Selected identity supplied to the write. */
  readonly before: RecordIdentity,
  /** Whether the persisted row actually changed. */
  readonly changed: boolean,
}

/** One keyed-write identity transition with optional retention metadata. */
export interface IdentityTransition extends EditTransition {
  /** Whether the row is retained as a written subject rather than physically removed. */
  readonly retained?: boolean,
}

/** One applied target write and the identities whose values changed. */
interface AppliedTarget {
  /** Identities whose persisted values actually changed. */
  readonly changed: readonly RecordIdentity[],
  /** Written identity transitions in selected order. */
  readonly transitions: readonly IdentityTransition[],
}

/** Common or row-specific logical changes for one apply operation. */
interface TargetAssignments {
  /** One shared change set applied to every match. */
  readonly common?: ReadonlyMap<string, unknown>,
  /** Row-specific changes keyed by identity key. */
  readonly rows?: ReadonlyMap<string, ReadonlyMap<string, unknown>>,
}

/** One prepared create value. */
interface PreparedRecord {
  /** Canonical persisted identity. */
  readonly identity: RecordIdentity,
  /** Submitted endpoint and owned values by logical name. */
  readonly values: MutationValues,
}

/** Generated write expression and its ordered bindings. */
interface WriteStatement {
  /** SQL text with `$1`, `$2`, … placeholders. */
  readonly sql: string,
  /** Ordered bindings. */
  readonly values: readonly unknown[],
}

/** Keyword arguments used by one mutation owner. */
interface MutationOptions {
  /** Canonical entity definitions. */
  readonly entities: EntityDefinitions,
  /** Transaction lifecycle shared by returned collection navigators. */
  readonly lifecycle: MutationLifecycle,
  /** Transaction-scoped Bun SQL client. */
  readonly sql: TransactionSQL,
}

/** Fields shared by every resolved persisted target. */
interface PersistedTargetBase {
  /** Entity definition, or the canonical relationship record view. */
  readonly definition: EntityDefinition,
  /** Physical key columns in identity order. */
  readonly keyColumns: readonly string[],
  /** Key field names in authored order: `id`, or relationship endpoints. */
  readonly keys: readonly string[],
  /** Concrete entity or relationship name. */
  readonly name: string,
  /** Optional physical table override for one entity owner or root write. */
  readonly table?: string,
}

/** One entity persistence target. */
interface EntityPersistedTarget extends PersistedTargetBase {
  /** Target kind. */
  readonly kind: 'entity',
}

/** One relationship persistence target. */
interface RelationshipPersistedTarget extends PersistedTargetBase {
  /** Target kind. */
  readonly kind: 'relationship',
  /** Named relationship. */
  readonly relationship: RelationshipDefinition,
}

/** One resolved persisted target's logical and physical shape. */
type PersistedTarget = EntityPersistedTarget | RelationshipPersistedTarget

/** One scoped entity selection constraint. */
interface ScopeCondition {
  /** Physical logical column carrying the owning identity. */
  readonly column: string,
  /** Owning identity value. */
  readonly value: string,
}

/** A collection navigator exposed on one hydrated record. */
export interface CollectionMutationTarget<RecordShape extends MutationRecord = MutationRecord> {
  /** Create or associate one or more records. */
  readonly add: (
    ...values: readonly (MutationValues | RecordShape)[]
  ) => Promise<CollectionMutationResult<RecordShape>>,
  /** Clear every association in this collection. */
  readonly clear: () => Promise<CollectionMutationResult<RecordShape>>,
  /** Apply the existing filter/update semantics inside this collection. */
  readonly edit: (
    filter: MutationFilter,
    changes: MutationValues,
  ) => Promise<CollectionMutationResult<RecordShape>>,
  /** Remove one or more associations. */
  readonly remove: (
    ...values: readonly (MutationValues | RecordShape | string)[]
  ) => Promise<CollectionMutationResult<RecordShape>>,
}

/** Fields generated by the root or update tracking, never writable. */
const READONLY_FIELDS = new Set([
  'createdAt',
  'createdBy',
  'deletedAt',
  'entity',
  'lastUpdatedAt',
  'lastUpdatedBy',
])
/** Edit and upsert-edit fields that must never change. */
const EDIT_READONLY_FIELDS = new Set([
  'createdAt',
  'createdBy',
  'deletedAt',
  'entity',
  'id',
  'lastUpdatedAt',
  'lastUpdatedBy',
])

/**
 * Build the mutation capability bound to one SQL connection.
 *
 * `Database.tx` calls this with its native transaction client, so mutations and
 * caller SQL share exactly one PostgreSQL transaction and actor setting.
 * @param entities - Canonical entity definitions.
 * @param sql - Transaction-scoped SQL client.
 * @param lifecycle - Transaction lifecycle exposed to returned collection targets.
 * @returns The Graph-native mutation vocabulary.
 */
export function mutationRunner(
  entities: EntityDefinitions,
  sql: TransactionSQL,
  lifecycle: MutationLifecycle = new MutationLifecycle(),
): MutationDatabase {
  const options: MutationOptions = { entities, lifecycle, sql }
  return {
    create: ((target: string, values: MutationValues | Iterable<MutationValues>) => (
      create(options, target, values)
    )) as MutationDatabase['create'],
    delete: (target, filter, deleteOptions) => remove(options, target, filter, deleteOptions),
    edit: ((target: string, filterOrEdits: MutationFilter | Iterable<MutationEdit>, ...rest: [MutationValues] | []) => (
      rest.length === 0
        ? editBatch(options, target, filterOrEdits as Iterable<MutationEdit>)
        : edit(options, target, filterOrEdits as MutationFilter, rest[0])
    )) as MutationDatabase['edit'],
    upsert: (target, filter, values) => upsert(options, target, filter, values),
  }
}

/**
 * Run one mutation-local native savepoint with transaction-final subject tracking.
 * @param options - Canonical definitions and transaction client.
 * @param work - Savepoint work.
 * @returns The work result.
 */
async function mutationSavepoint<T>(
  options: MutationOptions,
  work: () => Promise<T>,
): Promise<T> {
  const restore = snapshotWrittenSubjects(options.sql)
  try {
    return await options.sql.savepoint(work)
  } catch (error) {
    restore()
    throw error
  }
}

/**
 * Validate the transaction-final state of every Graph-native subject written
 * in one native transaction.
 *
 * Validation runs after the caller's callback resolves and before commit. A
 * FALSE or UNKNOWN predicate for one surviving written subject aborts the whole
 * transaction through the standard mutation error boundary. Deleted subjects are
 * skipped by recorded mutation intent, never by probing visibility. Surviving
 * subjects are evaluated through their Graph-managed SECURITY DEFINER Boolean
 * helper, which reads the transaction-final row regardless of the writer's final
 * READ permission and returns only a Boolean.
 * @param entities - Canonical entity definitions.
 * @param sql - Native transaction client.
 * @throws {MutationError} When a surviving written subject violates a validation constraint.
 */
export async function validateTransactionState(
  entities: EntityDefinitions,
  sql: BunSQL,
): Promise<void> {
  for (const [name, states] of writtenSubjects(sql)) {
    const constraints = entities.validationConstraints(name)
    if (constraints.length === 0) continue
    if (entities.entity(name)?.abstract) continue
    const surviving = [...states.values()].filter(subject => subject.state !== 'deleted')
    if (surviving.length === 0) continue
    const relationship = entities.relationship(name)
    const keyColumns = relationship
      ? relationship.between.map(endpoint => `${endpoint.field}.id`)
      : ['id']
    for (const constraint of constraints) {
      if (!constraint.validator) {
        throw new MutationError(
          'infrastructure',
          `Validation constraint "${constraint.name}" has no Graph-managed validator`,
        )
      }
      for (const population of keyedPopulations(
        keyColumns,
        surviving.map(subject => subject.identity),
      )) {
        const args = keyColumns.map((_column, index) => (
          `${quote('population')}.${quote(`k${index}`)}`
        ))
        const statement = sqlFragment`WITH ${population.cte} SELECT ${
          sqlText(`${quote('population')}.${quote('ord')} AS ${quote('ord')}`)}, ${
          sqlText(`${constraint.validator}(${args.join(', ')}) AS ${quote('valid')}`)}
          FROM ${sqlText(quote('population'))} ORDER BY ${
            sqlText(`${quote('population')}.${quote('ord')}`)}`
        const rows = await execute(sql, fragmentStatement(statement))
        if (rows.length !== population.matches.length || rows.some(row => row.valid !== true)) {
          throw new MutationError(
            'constraint',
            `Validation constraint "${constraint.name}" on "${constraint.owner}" failed`,
          )
        }
      }
    }
  }
}

/**
 * Create one entity or relationship, or one finite batch, atomically.
 * @param options - Canonical definitions and transaction client.
 * @param target - Exact concrete entity or relationship name.
 * @param input - One value object or a finite iterable.
 * @returns The created record or the created count.
 */
async function create(
  options: MutationOptions,
  target: string,
  input: MutationValues | Iterable<MutationValues>,
): Promise<MutationRecord | CreateResult> {
  return createTarget(options, resolveTarget(options.entities, target, true), input)
}

/**
 * Run one create operation through the shared mutation lifecycle.
 * @param options - Canonical definitions and transaction client.
 * @param target - Resolved persistence target.
 * @param input - One value object or a finite iterable.
 * @returns The created record or the created count.
 */
async function createTarget(
  options: MutationOptions,
  target: PersistedTarget,
  input: MutationValues | Iterable<MutationValues>,
): Promise<MutationRecord | CreateResult> {
  const single = isPlainRecord(input)
  const values = materialize(input)
  const prepared = values.map((value, index) => (
    prepareTargetCreate(options.entities, target, value, single ? '/values' : `/values/${index}`)
  ))
  const result = await mutationSavepoint(options, async (): Promise<
    CreateResult | { readonly item: PreparedRecord, readonly record: MutationRecord }
  > => {
    await insertTarget(options, target, prepared)
    if (!single) return { created: prepared.length }
    const [item] = prepared
    if (item === undefined) return { created: 0 }
    return { item, record: await readTarget(options, item.identity) }
  })
  for (const item of prepared) recordSubject(options.sql, item.identity)
  return 'record' in result ? result.record : result
}

/**
 * Patch every authorized entity or relationship selected by the filter.
 * @param options - Canonical definitions and transaction client.
 * @param target - Entity, abstract ancestor, or relationship name.
 * @param filter - Existing filter form.
 * @param changes - Field values to patch.
 * @returns The edited count.
 */
async function edit(
  options: MutationOptions,
  target: string,
  filter: MutationFilter,
  changes: MutationValues,
): Promise<EditResult> {
  return editTarget(options, resolveTarget(options.entities, target), filter, changes)
}

/**
 * Run one edit operation through the shared mutation lifecycle.
 * @param options - Canonical definitions and transaction client.
 * @param target - Resolved persistence target.
 * @param filter - Existing filter form.
 * @param changes - Field values to patch.
 * @param scope - Optional owning-collection constraint.
 * @param collect - Whether to materialize every edited record.
 * @param snapshotBefore - Whether collected records represent pre-edit state.
 * @param restriction - Optional authored collection predicate.
 * @returns The edited count and records.
 */
async function editTarget(
  options: MutationOptions,
  target: PersistedTarget,
  filter: MutationFilter,
  changes: MutationValues,
  scope?: ScopeCondition,
  collect = false,
  snapshotBefore = false,
  restriction?: MutationFilter,
): Promise<EditResult & { readonly records?: readonly MutationRecord[] }> {
  const normalized = prepareTargetChanges(options.entities, target, changes, '/changes')
  const matches = await selectTarget(options, target, filter, scope, restriction)
  if (matches.length === 0) return collect ? { edited: 0, records: [] } : { edited: 0 }
  const outcome = await mutationSavepoint(options, async (): Promise<
    | {
      readonly mutable: readonly RecordIdentity[],
      readonly records: readonly MutationRecord[],
      readonly transitions: readonly IdentityTransition[],
    }
    | {
      readonly mutable: readonly RecordIdentity[],
      readonly record?: MutationRecord,
      readonly transitions: readonly IdentityTransition[],
    }
  > => {
    const unconditional = unconditionalTargetFilter(filter, scope, restriction)
    const authorized = unconditional
      ? await authorizeTarget(options, target, matches)
      : await authorizeAndLockTarget(options, target, matches)
    const mutable = await recheckTargetMatches(
      options,
      target,
      filter,
      scope,
      restriction,
      authorized,
    )
    const before = collect && snapshotBefore ? await snapshotTarget(options, mutable) : []
    const applied = await applyTarget(options, target, mutable, { common: normalized })
    const transitions = applied.transitions
    const written = transitions.map(transition => transition.after)
    await verifyTarget(options, target, written)
    if (collect) {
      return {
        mutable,
        records: snapshotBefore ? before : await snapshotTarget(options, written),
        transitions,
      }
    }
    const [match] = written
    return {
      mutable,
      ...(written.length === 1 && match !== undefined
        ? { record: await readTarget(options, match) }
        : {}),
      transitions,
    }
  })
  recordTransition(options.sql, outcome.transitions)
  if ('records' in outcome) return { edited: outcome.transitions.length, records: outcome.records }
  if (outcome.transitions.length !== 1) return { edited: outcome.transitions.length }
  if (!outcome.record) throw new MutationError('infrastructure', 'Edit record was not materialized')
  return { edited: 1, record: outcome.record }
}

/** One normalized identity-keyed conditional edit entry. */
interface PreparedEdit {
  /** Row-specific normalized changes. */
  readonly changes: ReadonlyMap<string, unknown>,
  /** Canonical identity-and-precondition conjunction. */
  readonly filter: Filter,
  /** Frozen submitted identity. */
  readonly identity: RecordIdentity,
  /** Submitted input ordinal. */
  readonly ordinal: number,
}

/**
 * Materialize one finite synchronous edit iterable exactly once.
 * @param input - Submitted edit iterable.
 * @returns Bounded raw edit entries.
 */
function materializeEdits(input: Iterable<MutationEdit>): readonly MutationEdit[] {
  if (
    input === null
    || typeof input !== 'object'
    || typeof (input as Iterable<unknown>)[Symbol.iterator] !== 'function'
  ) {
    throw new MutationError('validation', 'Edit values must be a finite iterable')
  }
  if (input instanceof Map) {
    throw new MutationError(
      'operation',
      'Map edit inputs are not implicit values; pass map.values()',
    )
  }
  const values: MutationEdit[] = []
  for (const value of input as Iterable<unknown>) {
    if (values.length >= MAX_MUTATION_BATCH) {
      throw new MutationError(
        'validation',
        `Edit input exceeds the maximum batch of ${MAX_MUTATION_BATCH} values`,
      )
    }
    if (!isPlainRecord(value)) {
      throw new MutationError('validation', 'Edit iterable values must be plain objects', {
        path: `/edits/${values.length}`,
      })
    }
    const unknownKey = Object.keys(value).find(key => key !== 'filter' && key !== 'changes')
    if (unknownKey !== undefined) {
      throw new MutationError('validation', `Unknown edit property "${unknownKey}"`, {
        path: `/edits/${values.length}/${pointer(unknownKey)}`,
      })
    }
    values.push(value as unknown as MutationEdit)
  }
  return values
}

/**
 * Normalize one identity-keyed conditional edit entry through canonical field metadata.
 * @param options - Canonical definitions and transaction client.
 * @param target - Persisted target.
 * @param input - Submitted edit entry.
 * @param ordinal - Submitted input ordinal.
 * @returns The prepared entry.
 */
function prepareEdit(
  options: MutationOptions,
  target: PersistedTarget,
  input: MutationEdit,
  ordinal: number,
): PreparedEdit {
  const base = `/edits/${ordinal}`
  const filter = (input as unknown as Record<string, unknown>).filter
  if (!isPlainRecord(filter)) {
    throw new MutationError('validation', 'Conditional edit filter must be a plain object', {
      path: `${base}/filter`,
    })
  }
  if (Object.hasOwn(filter, 'operator') || Object.hasOwn(filter, 'filters')) {
    throw new MutationError(
      'filter',
      'Conditional edit filters accept directly persisted field equality conditions only',
      { path: `${base}/filter` },
    )
  }
  for (const key of target.keys) {
    if (!Object.hasOwn(filter, key)) {
      throw new MutationError(
        'validation',
        `Conditional edit filter is missing canonical identity field "${key}"`,
        { path: `${base}/filter/${pointer(key)}` },
      )
    }
  }
  const conditions: Filter[] = []
  const normalizedValues = new Map<string, unknown>()
  const orderedKeys = [
    ...target.keys,
    ...Object.keys(filter).filter(key => !target.keys.includes(key)),
  ]
  for (const key of orderedKeys) {
    const raw = filter[key]
    const field = target.definition.effectiveFields.find(candidate => candidate.name === key)
    if (!field) {
      throw new MutationError(
        'filter',
        `Unknown conditional edit filter field "${key}" on "${target.name}"`,
        { path: `${base}/filter/${pointer(key)}` },
      )
    }
    const value = validateValue(
      options.entities,
      target.definition,
      field,
      raw,
      `${base}/filter/${pointer(key)}`,
    )
    normalizedValues.set(key, value)
    conditions.push({
      field: key,
      operator: Operator.Comparison.Equal,
      value,
    })
  }
  const identityKeys = target.keys.map(key => {
    const value = normalizedValues.get(key)
    if (typeof value !== 'string' || value.length === 0) {
      throw new MutationError(
        'validation',
        `Conditional edit identity field "${key}" must be a canonical identity`,
        { path: `${base}/filter/${pointer(key)}` },
      )
    }
    return value
  })
  const changesValue = (input as unknown as Record<string, unknown>).changes
  if (!isPlainRecord(changesValue)) {
    throw new MutationError('validation', 'Changes must be a plain object', {
      path: `${base}/changes`,
    })
  }
  const changes = prepareTargetChanges(
    options.entities,
    target,
    changesValue,
    `${base}/changes`,
  )
  return {
    changes,
    filter: conditions.length === 1
      ? conditions[0] as Filter
      : { filters: conditions, operator: Operator.Logical.And },
    identity: { keys: identityKeys, target: target.name },
    ordinal,
  }
}

/**
 * Build one bounded OR population filter from prepared conditional edits.
 * @param entries - Prepared edits in one selection chunk.
 * @returns The canonical population filter.
 */
function batchEditFilter(entries: readonly PreparedEdit[]): Filter {
  if (entries.length === 1) return (entries[0] as PreparedEdit).filter
  return {
    filters: entries.map(entry => entry.filter),
    operator: Operator.Logical.Or,
  }
}

/**
 * Correlate selected identities to their submitted edit entries by identity keys.
 * @param entries - Prepared entries.
 * @param matches - Selected concrete identities.
 * @returns Selected identities keyed by input ordinal.
 */
function correlateEditMatches(
  entries: readonly PreparedEdit[],
  matches: readonly RecordIdentity[],
): ReadonlyMap<number, RecordIdentity> {
  const byKeys = new Map(entries.map(entry => [
    JSON.stringify(entry.identity.keys),
    entry,
  ]))
  const selected = new Map<number, RecordIdentity>()
  for (const match of matches) {
    const key = JSON.stringify(match.keys)
    const entry = byKeys.get(key)
    if (entry === undefined || selected.has(entry.ordinal)) {
      throw new MutationError(
        'cardinality',
        'Conditional edit selection did not map to exactly one submitted entry',
      )
    }
    selected.set(entry.ordinal, match)
  }
  for (const entry of entries) {
    if (!selected.has(entry.ordinal)) {
      throw new MutationError(
        'cardinality',
        `Conditional edit entry ${entry.ordinal} did not match exactly one actor-authorized record`,
        { path: `/edits/${entry.ordinal}/filter` },
      )
    }
  }
  return selected
}

/**
 * Select actor-visible conditional edit matches in parameter-bounded populations.
 * @param options - Canonical definitions and transaction client.
 * @param target - Persisted target.
 * @param entries - Prepared entries.
 * @returns Selected concrete identities keyed by input ordinal.
 */
async function selectBatchMatches(
  options: MutationOptions,
  target: PersistedTarget,
  entries: readonly PreparedEdit[],
): Promise<ReadonlyMap<number, RecordIdentity>> {
  const selected = new Map<number, RecordIdentity>()
  let chunk: PreparedEdit[] = []
  const flush = async (): Promise<void> => {
    if (chunk.length === 0) return
    const matches = await selectTarget(options, target, batchEditFilter(chunk))
    for (const [ordinal, identity] of correlateEditMatches(chunk, matches)) {
      selected.set(ordinal, identity)
    }
    chunk = []
  }
  for (const entry of entries) {
    const candidate = [...chunk, entry]
    let compiled: ReturnType<typeof compiledTargetSelection>
    try {
      compiled = compiledTargetSelection(options, target, batchEditFilter(candidate))
    } catch (error) {
      throw filterFailure(error)
    }
    if (compiled.values.length > KEYED_POPULATION_PARAMETER_LIMIT) {
      if (chunk.length === 0) {
        throw new MutationError(
          'validation',
          `Conditional edit entry ${entry.ordinal} exceeds the mutation parameter budget`,
          { path: `/edits/${entry.ordinal}/filter` },
        )
      }
      await flush()
      chunk = [entry]
    } else {
      chunk = candidate
    }
  }
  await flush()
  return selected
}

/**
 * Apply one heterogeneous, identity-keyed conditional edit batch atomically.
 * @param options - Canonical definitions and transaction client.
 * @param targetName - Concrete entity, abstract ancestor, or relationship name.
 * @param input - Finite iterable of conditional edits.
 * @returns The matched count and ordered identity transitions.
 */
async function editBatch(
  options: MutationOptions,
  targetName: string,
  input: Iterable<MutationEdit>,
): Promise<BatchEditResult> {
  const target = resolveTarget(options.entities, targetName)
  const raw = materializeEdits(input)
  const entries = raw.map((entry, ordinal) => prepareEdit(options, target, entry, ordinal))
  const seen = new Set<string>()
  for (const entry of entries) {
    const key = identityKey(entry.identity)
    if (seen.has(key)) {
      throw new MutationError(
        'validation',
        `Conditional edit entry ${entry.ordinal} duplicates an earlier input identity`,
        { path: `/edits/${entry.ordinal}/filter/${pointer(target.keys[0] as string)}` },
      )
    }
    seen.add(key)
  }
  if (entries.length === 0) return { edited: 0, transitions: [] }
  const selected = await selectBatchMatches(options, target, entries)
  const selectedMatches = entries.map(entry => (
    selected.get(entry.ordinal) as RecordIdentity
  ))
  const outcome = await mutationSavepoint(options, async () => {
    const authorized = await authorizeAndLockTarget(options, target, selectedMatches)
    const allowed = new Set(authorized.map(identityKey))
    for (const entry of entries) {
      const match = selected.get(entry.ordinal) as RecordIdentity
      if (!allowed.has(identityKey(match))) {
        throw new MutationError(
          'authorization',
          `Conditional edit entry ${entry.ordinal} is not authorized for update`,
          { path: `/edits/${entry.ordinal}/filter` },
        )
      }
    }
    const rechecked = await selectBatchMatches(options, target, entries)
    const matches = entries.map(entry => {
      const match = rechecked.get(entry.ordinal) as RecordIdentity
      const original = selected.get(entry.ordinal) as RecordIdentity
      if (identityKey(match) !== identityKey(original)) {
        throw new MutationError(
          'cardinality',
          `Conditional edit entry ${entry.ordinal} no longer resolves to its frozen identity`,
          { path: `/edits/${entry.ordinal}/filter` },
        )
      }
      return match
    })
    const rows = new Map<string, ReadonlyMap<string, unknown>>()
    for (const entry of entries) {
      const match = rechecked.get(entry.ordinal) as RecordIdentity
      rows.set(identityKey(match), entry.changes)
    }
    const applied = await applyTarget(options, target, matches, { rows })
    const transitions = applied.transitions
    const written = transitions.map(transition => transition.after)
    await verifyTarget(options, target, written)
    return { transitions }
  })
  recordTransition(options.sql, outcome.transitions)
  return { edited: outcome.transitions.length, transitions: outcome.transitions }
}

/**
 * Delete every authorized entity or relationship selected by the filter.
 * @param options - Canonical definitions and transaction client.
 * @param target - Entity, abstract ancestor, or relationship name.
 * @param filter - Existing filter form.
 * @param deleteOptions - Identity deletion mode.
 * @returns The deleted count.
 */
async function remove(
  options: MutationOptions,
  target: string,
  filter: MutationFilter,
  deleteOptions?: DeleteOptions,
): Promise<DeleteResult> {
  return removeTarget(
    options,
    resolveTarget(options.entities, target),
    filter,
    undefined,
    false,
    undefined,
    deleteOptions,
  )
}

/**
 * Run one delete operation through the shared mutation lifecycle.
 * @param options - Canonical definitions and transaction client.
 * @param target - Resolved persistence target.
 * @param filter - Existing filter form.
 * @param scope - Optional owning-collection constraint.
 * @param collect - Whether to snapshot every deleted record.
 * @param restriction - Optional authored collection predicate.
 * @param deleteOptions - Identity deletion mode.
 * @returns The deleted count and records.
 */
async function removeTarget(
  options: MutationOptions,
  target: PersistedTarget,
  filter: MutationFilter,
  scope?: ScopeCondition,
  collect = false,
  restriction?: MutationFilter,
  deleteOptions?: DeleteOptions,
): Promise<DeleteResult & { readonly records?: readonly MutationRecord[] }> {
  const matches = await selectTarget(options, target, filter, scope, restriction)
  if (matches.length === 0) return collect ? { deleted: 0, records: [] } : { deleted: 0 }
  const outcome = await mutationSavepoint(options, async () => {
    const unconditional = unconditionalTargetFilter(filter, scope, restriction)
    if (!unconditional) await lockTargetRows(options, target, matches)
    const retained = await recheckTargetMatches(
      options,
      target,
      filter,
      scope,
      restriction,
      matches,
    )
    if (retained.length === 0) return { deleted: [], retained, snapshots: [] as readonly MutationRecord[] }
    const snapshots = collect ? await snapshotTarget(options, retained) : []
    const deleted = await deleteTarget(options, target, retained, deleteOptions)
    return { deleted, retained, snapshots }
  })
  for (const transition of outcome.deleted) {
    recordSubject(
      options.sql,
      transition.before,
      transition.retained === true ? 'written' : 'deleted',
    )
  }
  if (!collect) return { deleted: outcome.deleted.length }
  const snapshotByKey = new Map(outcome.retained.map((match, index) => (
    [identityKey(match), outcome.snapshots[index]] as const
  )))
  const records = outcome.deleted.flatMap(transition => {
    const snapshot = snapshotByKey.get(identityKey(transition.before))
    if (snapshot === undefined) return []
    retireRecord(snapshot)
    return [snapshot]
  })
  return { deleted: outcome.deleted.length, records }
}

/**
 * Edit one authorized entity or relationship, or create when none is mutable.
 * @param options - Canonical definitions and transaction client.
 * @param target - Exact concrete entity or relationship name.
 * @param filter - Existing filter form.
 * @param values - Values used by either branch.
 * @returns Which branch ran.
 */
async function upsert(
  options: MutationOptions,
  target: string,
  filter: MutationFilter,
  values: MutationValues,
): Promise<UpsertResult> {
  return upsertTarget(options, resolveTarget(options.entities, target, true), filter, values)
}

/**
 * Run one upsert through the shared mutation lifecycle.
 * @param options - Canonical definitions and transaction client.
 * @param target - Resolved persistence target.
 * @param filter - Existing filter form.
 * @param values - Values used by either branch.
 * @returns Which branch ran.
 */
async function upsertTarget(
  options: MutationOptions,
  target: PersistedTarget,
  filter: MutationFilter,
  values: MutationValues,
): Promise<UpsertResult> {
  await lockTarget(options.sql, target.name)
  const matches = await selectTarget(options, target, filter)
  if (matches.length === 0) return createUpsertTarget(options, target, filter, values)
  const outcome = await mutationSavepoint(options, async (): Promise<
    | { readonly create: true }
    | {
      readonly mutable: readonly RecordIdentity[],
      readonly record: MutationRecord,
      readonly transitions: readonly IdentityTransition[],
    }
  > => {
    const mutable = await authorizeTarget(options, target, matches)
    if (mutable.length === 0) return { create: true }
    if (mutable.length > 1) {
      const kind = target.kind === 'entity' ? 'entities' : 'relationships'
      throw new MutationError(
        'cardinality',
        `Upsert selected ${mutable.length} mutable ${kind}; exactly one is required`,
      )
    }
    const changes = prepareTargetChanges(options.entities, target, values, '/values')
    const applied = await applyTarget(options, target, mutable, { common: changes })
    const transitions = applied.transitions
    const written = transitions.map(transition => transition.after)
    await verifyTarget(options, target, written)
    const [match] = written
    if (match === undefined) {
      throw new MutationError('infrastructure', 'Upsert edit lost its mutable row')
    }
    return { mutable, record: await readTarget(options, match), transitions }
  })
  if ('create' in outcome) return createUpsertTarget(options, target, filter, values)
  recordTransition(options.sql, outcome.transitions)
  return { created: 0, edited: 1, record: outcome.record }
}

/**
 * Create one upsert row and prove it satisfies the same selection filter.
 * @param options - Canonical definitions and transaction client.
 * @param target - Resolved persistence target.
 * @param filter - Selection filter reused for verification.
 * @param values - Create branch values.
 * @returns The created count.
 */
async function createUpsertTarget(
  options: MutationOptions,
  target: PersistedTarget,
  filter: MutationFilter,
  values: MutationValues,
): Promise<UpsertResult> {
  const result = await mutationSavepoint(options, async () => {
    const prepared = prepareTargetCreate(options.entities, target, values, '/values')
    await insertTarget(options, target, [prepared])
    const matches = await selectTarget(options, target, filter)
    if (!matches.some(match => identityKey(match) === identityKey(prepared.identity))) {
      throw new MutationError(
        'operation',
        'Upsert create values do not satisfy the selection filter',
      )
    }
    return { item: prepared, record: await readTarget(options, prepared.identity) }
  })
  recordSubject(options.sql, result.item.identity)
  return { created: 1, edited: 0, record: result.record }
}

/**
 * Resolve one persisted target by authored name.
 * @param entities - Canonical definitions.
 * @param name - Entity or relationship name.
 * @param concrete - Whether an entity target must be concrete.
 * @returns The resolved target.
 */
function resolveTarget(
  entities: EntityDefinitions,
  name: string,
  concrete = false,
): PersistedTarget {
  const relationship = entities.relationship(name)
  if (relationship) return relationshipTarget(relationship)
  return entityTarget(concrete ? requireConcrete(entities, name) : requireEntity(entities, name))
}

/**
 * Build the target descriptor for one entity.
 * @param definition - Entity or abstract ancestor definition.
 * @returns The persisted target.
 */
function entityTarget(definition: EntityDefinition): EntityPersistedTarget {
  return {
    definition,
    keyColumns: ['id'],
    keys: ['id'],
    kind: 'entity',
    name: definition.name,
  }
}

/**
 * Build the target descriptor for one relationship.
 * @param relationship - Named relationship.
 * @returns The persisted target.
 */
function relationshipTarget(relationship: RelationshipDefinition): RelationshipPersistedTarget {
  return {
    definition: relationshipView(relationship),
    keyColumns: relationship.between.map(endpoint => `${endpoint.field}.id`),
    keys: relationship.between.map(endpoint => endpoint.field),
    kind: 'relationship',
    name: relationship.name,
    relationship,
  }
}

/**
 * Resolve one persisted identity's target descriptor.
 * @param entities - Canonical definitions.
 * @param identity - Persisted identity.
 * @returns The concrete target.
 */
function identityTarget(entities: EntityDefinitions, identity: RecordIdentity): PersistedTarget {
  const relationship = entities.relationship(identity.target)
  if (relationship) return relationshipTarget(relationship)
  return entityTarget(requireConcrete(entities, identity.target))
}

/**
 * Prepare one logical mutation payload through the shared field pipeline.
 * @param entities - Canonical definitions.
 * @param target - Persisted target.
 * @param input - Submitted values.
 * @param base - Payload-rooted JSON Pointer.
 * @param mode - Create or edit rules.
 * @returns Validated values by logical field name.
 */
function prepareFieldValues(
  entities: EntityDefinitions,
  target: PersistedTarget,
  input: MutationValues,
  base: string,
  mode: 'create' | 'edit',
): ReadonlyMap<string, unknown> {
  if (!isPlainRecord(input)) {
    throw new MutationError(
      'validation',
      mode === 'create' ? 'Create values must be plain objects' : 'Changes must be a plain object',
      { path: base },
    )
  }
  const values = new Map<string, unknown>()
  for (const [name, value] of Object.entries(input)) {
    const idOnRelationship = mode === 'create' && name === 'id' && target.kind === 'relationship'
    if (idOnRelationship || (mode === 'create' ? READONLY_FIELDS : EDIT_READONLY_FIELDS).has(name)) {
      throw new MutationError(
        'validation',
        idOnRelationship
          ? `Field "${name}" is not a relationship field`
          : mode === 'create'
            ? `Field "${name}" is generated and cannot be written`
            : `Field "${name}" is readonly and cannot be written`,
        { path: `${base}/${pointer(name)}` },
      )
    }
    if (mode === 'create' && name === 'id') {
      values.set(name, validateIdentity(target.definition, value, `${base}/id`))
      continue
    }
    const field = target.definition.effectiveFields.find(candidate => candidate.name === name)
    if (!field) {
      throw new MutationError('validation', `Unknown field "${name}" on ${target.name}`, {
        path: `${base}/${pointer(name)}`,
      })
    }
    values.set(name, validateValue(entities, target.definition, field, value, `${base}/${pointer(name)}`))
  }
  if (mode === 'create') {
    for (const field of target.definition.effectiveFields) {
      const key = target.kind === 'relationship' && target.keys.includes(field.name)
      if ((key || requiredField(field)) && !values.has(field.name)) {
        throw new MutationError('validation', `Field "${field.name}" is required`, {
          path: `${base}/${pointer(field.name)}`,
        })
      }
    }
  }
  return values
}

/**
 * Prepare and validate one create value for an entity or relationship target.
 * @param entities - Canonical definitions.
 * @param target - Persisted target.
 * @param input - Submitted value.
 * @param base - Payload-rooted JSON Pointer.
 * @returns The prepared record.
 */
function prepareTargetCreate(
  entities: EntityDefinitions,
  target: PersistedTarget,
  input: MutationValues,
  base: string,
): PreparedRecord {
  const values = prepareFieldValues(entities, target, input, base, 'create')
  if (target.kind === 'relationship') {
    return {
      identity: {
        keys: target.keys.map(name => String(values.get(name))),
        target: target.name,
      },
      values: Object.fromEntries(values),
    }
  }
  const id = values.get('id') === undefined
    ? generateIdentity(target.definition, `${base}/id`)
    : String(values.get('id'))
  return { identity: { keys: [id], target: target.name }, values: Object.fromEntries(values) }
}

/** One physical INSERT column shared by a prepared population. */
interface InsertColumn {
  /** Physical column name. */
  readonly column: string,
  /** Intrinsic SQL expression, shared by every row. */
  readonly expression?: SqlFragment,
  /** Canonical field metadata for field-aware value binding. */
  readonly field?: FieldDefinition,
}

/**
 * Insert one prepared relationship population.
 * @param sql - Transaction-scoped SQL client.
 * @param relationship - Target relationship.
 * @param prepared - Prepared relationship records.
 */
async function insertRelationship(
  sql: BunSQL,
  relationship: RelationshipDefinition,
  prepared: readonly PreparedRecord[],
): Promise<void> {
  if (prepared.length === 0) return
  const view = relationshipView(relationship)
  const used = new Set<string>()
  for (const item of prepared) {
    for (const name of Object.keys(item.values)) {
      if (name !== 'id') used.add(name)
    }
  }
  const columns: InsertColumn[] = []
  for (const field of view.effectiveFields) {
    if (!used.has(field.name)) continue
    columns.push({ column: fieldColumn(field), field })
  }
  columns.push(
    { column: 'createdAt', expression: auditTimestamp() },
    { column: 'createdBy.id', expression: auditActor() },
    { column: 'lastUpdatedAt', expression: auditTimestamp() },
    { column: 'lastUpdatedBy.id', expression: auditActor() },
  )
  const rows = prepared.map(item => {
    const values = new Map<string, unknown>()
    for (const column of columns) {
      if (column.expression !== undefined) continue
      const field = view.effectiveFields.find(candidate => (
        fieldColumn(candidate) === column.column
      ))
      if (field !== undefined && Object.hasOwn(item.values, field.name)) {
        values.set(column.column, item.values[field.name])
      }
    }
    return values
  })
  await insertPopulation(sql, relationship.name, columns, rows)
}

/**
 * Prepare and validate edit changes for one target.
 * @param entities - Canonical definitions.
 * @param target - Persisted target.
 * @param input - Submitted changes.
 * @param base - Payload-rooted JSON Pointer.
 * @returns Normalized changes by logical field name.
 */
function prepareTargetChanges(
  entities: EntityDefinitions,
  target: PersistedTarget,
  input: MutationValues,
  base: string,
): ReadonlyMap<string, unknown> {
  return prepareFieldValues(entities, target, input, base, 'edit')
}

/**
 * Compile one canonical target selection through the shared predicate compiler.
 * @param options - Canonical definitions and transaction client.
 * @param target - Persisted target.
 * @param filter - Existing filter form.
 * @param scope - Optional owning-collection constraint.
 * @param restriction - Optional authored collection predicate.
 * @returns The compiled selection SQL and ordered bindings.
 */
function compiledTargetSelection(
  options: MutationOptions,
  target: PersistedTarget,
  filter: MutationFilter,
  scope?: ScopeCondition,
  restriction?: MutationFilter,
): ReturnType<typeof compilePolymorphicQuery> | ReturnType<typeof compileRelationshipMutationQuery> {
  if (target.kind === 'relationship') {
    return compileRelationshipMutationQuery(
      options.entities,
      target.relationship,
      filter,
      scope,
      restriction,
    )
  }
  const alias = 'mutation_scope'
  const scopeField = scope?.column.endsWith('.id') ? scope.column.slice(0, -3) : undefined
  const fields = scopeField === undefined || scopeField === 'id'
    ? ['id', 'entity']
    : ['id', 'entity', scopeField]
  return compilePolymorphicQuery(options.entities, target.definition, {
    fields,
    limit: null,
    orderBy: 'id',
    ...(scope === undefined ? {} : {
      rawWhere: sqlFragment`${sqlText(`${quote(alias)}.${quote(scope.column)}`)} = ${sqlValue(scope.value)}`,
      rootAlias: alias,
    }),
    where: filter,
  })
}

/**
 * Select persisted identities for one target and optional owning scope.
 * @param options - Canonical definitions and transaction client.
 * @param target - Persisted target.
 * @param filter - Existing filter form.
 * @param scope - Optional owning-collection constraint.
 * @param restriction - Optional authored collection predicate.
 * @returns Selected identities.
 */
async function selectTarget(
  options: MutationOptions,
  target: PersistedTarget,
  filter: MutationFilter,
  scope?: ScopeCondition,
  restriction?: MutationFilter,
): Promise<readonly RecordIdentity[]> {
  let compiled: ReturnType<typeof compiledTargetSelection>
  try {
    compiled = compiledTargetSelection(options, target, filter, scope, restriction)
  } catch (error) {
    throw filterFailure(error)
  }
  try {
    const rows = await options.sql.unsafe<Record<string, unknown>[]>(compiled.sql, [...compiled.values])
    if (target.kind === 'relationship') {
      return rows.map(row => ({
        keys: target.relationship.between.map(endpoint => String(row[`${endpoint.field}.id`])),
        target: target.relationship.name,
      }))
    }
    return rows.map(row => ({ keys: [String(row.id)], target: String(row.entity) }))
  } catch (error) {
    throw databaseFailure(error)
  }
}

/**
 * Insert one prepared entity or relationship population.
 * @param options - Canonical definitions and transaction client.
 * @param target - Persisted target.
 * @param prepared - Prepared records in submission order.
 */
async function insertTarget(
  options: MutationOptions,
  target: PersistedTarget,
  prepared: readonly PreparedRecord[],
): Promise<void> {
  if (prepared.length === 0) return
  if (target.kind === 'relationship') {
    await insertRelationship(options.sql, target.relationship, prepared)
    return
  }
  await insertEntity(options.entities, options.sql, target.definition, prepared)
}

/**
 * Read one persisted identity.
 * @param options - Canonical definitions and transaction client.
 * @param identity - Persisted identity.
 * @returns The hydrated record.
 */
async function readTarget(
  options: MutationOptions,
  identity: RecordIdentity,
): Promise<MutationRecord> {
  const target = identityTarget(options.entities, identity)
  if (target.kind === 'relationship') {
    return readRelationshipRecord(options, target, identity.keys)
  }
  return readRecord(options, target.definition, identity.keys[0] as string)
}

/**
 * Snapshot selected identities before or after a mutation.
 * @param options - Canonical definitions and transaction client.
 * @param matches - Selected identities.
 * @returns Hydrated records in selected order.
 */
async function snapshotTarget(
  options: MutationOptions,
  matches: readonly RecordIdentity[],
): Promise<readonly MutationRecord[]> {
  if (matches.length === 0) return []
  const records = new Map<string, MutationRecord>()
  for (const [name, identities] of groupByIdentity(matches)) {
    const first = identities[0]
    if (first === undefined) continue
    const target = identityTarget(options.entities, first)
    if (target.kind === 'relationship') {
      const hydrated = await readRelationshipSnapshots(options, target, identities)
      for (const [index, identity] of identities.entries()) {
        const record = hydrated[index]
        if (record === undefined) {
          throw new MutationError(
            'infrastructure',
            `Persisted ${name} record was not found`,
          )
        }
        records.set(identityKey(identity), record)
      }
      continue
    }
    const definition = target.definition
    let chunk: RecordIdentity[] = []
    const flush = async (): Promise<void> => {
      if (chunk.length === 0) return
      const ids = chunk.map(identity => identity.keys[0] as string)
      let compiled: ReturnType<typeof compileEntityRecordQuery>
      try {
        compiled = compileEntityRecordQuery(options.entities, definition, ids)
      } catch (error) {
        throw filterFailure(error)
      }
      const rows = await execute(options.sql, { sql: compiled.sql, values: compiled.values })
      const byId = new Map<string, MutationRecord>()
      for (const row of rows) {
        const hydrated = compiled.hydrate(row) as MutationRecord
        byId.set(String(hydrated.id), hydrated)
      }
      for (const identity of chunk) {
        const id = identity.keys[0] as string
        const hydrated = byId.get(id)
        if (hydrated === undefined) {
          throw new MutationError(
            'infrastructure',
            `Persisted ${definition.name} record was not found`,
          )
        }
        records.set(
          identityKey(identity),
          finalizeEntityRecord(options, definition, id, hydrated),
        )
      }
      chunk = []
    }
    for (const identity of identities) {
      const candidate = [...chunk, identity]
      let compiled: ReturnType<typeof compileEntityRecordQuery>
      try {
        compiled = compileEntityRecordQuery(
          options.entities,
          definition,
          candidate.map(match => match.keys[0] as string),
        )
      } catch (error) {
        throw filterFailure(error)
      }
      if (
        compiled.values.length > KEYED_POPULATION_PARAMETER_LIMIT
        && chunk.length > 0
      ) {
        await flush()
        chunk = [identity]
      } else {
        chunk = candidate
      }
    }
    await flush()
  }
  return matches.map(match => {
    const record = records.get(identityKey(match))
    if (record === undefined) {
      throw new MutationError('infrastructure', `Persisted ${match.target} record was not found`)
    }
    return record
  })
}

/**
 * Establish write authorization for selected identities.
 * @param options - Canonical definitions and transaction client.
 * @param target - Persisted target.
 * @param matches - Selected identities.
 * @returns Identities PostgreSQL allowed to update.
 */
async function authorizeTarget(
  options: MutationOptions,
  target: PersistedTarget,
  matches: readonly RecordIdentity[],
): Promise<readonly RecordIdentity[]> {
  const transitions = await writeTargetIdentities(options, target, matches, new Map(), false)
  return transitions.map(transition => transition.after)
}

/**
 * Order identities deterministically for physical row locking.
 * @param identities - Identities to order.
 * @returns A copy ordered by canonical key tuple.
 */
function orderedIdentities(
  identities: readonly RecordIdentity[],
): readonly RecordIdentity[] {
  return identities
    .map(identity => ({ identity, key: JSON.stringify(identity.keys) }))
    .sort((left, right) => (
      left.key < right.key ? -1 : left.key > right.key ? 1 : 0
    ))
    .map(entry => entry.identity)
}

/**
 * Group identities by concrete target in deterministic physical order.
 * @param matches - Frozen identities.
 * @returns Concrete target groups sorted by target then identity keys.
 */
function orderedIdentityGroups(
  matches: readonly RecordIdentity[],
): readonly (readonly [string, readonly RecordIdentity[]])[] {
  return [...groupByIdentity(matches).entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([target, identities]) => [target, orderedIdentities(identities)] as const)
}

/**
 * Acquire row locks for all physical rows required by an entity or relationship.
 * @param options - Canonical definitions and transaction client.
 * @param target - Persisted target.
 * @param matches - Identities whose complete physical rows must be locked.
 */
async function lockTargetRows(
  options: MutationOptions,
  target: PersistedTarget,
  matches: readonly RecordIdentity[],
): Promise<void> {
  if (matches.length === 0) return
  if (target.kind === 'relationship') {
    await lockKeyedRows(options.sql, {
      keyColumns: target.keyColumns,
      table: target.relationship.name,
    }, orderedIdentities(matches))
    return
  }
  for (const [leaf, identities] of orderedIdentityGroups(matches)) {
    for (const table of options.entities.ancestry(leaf)) {
      await lockKeyedRows(options.sql, {
        keyColumns: ['id'],
        table,
      }, identities)
    }
  }
}

/**
 * Acquire locks in deterministic physical order and establish update authorization.
 * @param options - Canonical definitions and transaction client.
 * @param target - Persisted target.
 * @param matches - Selected identities.
 * @returns Identities PostgreSQL allowed to update, in their original order.
 */
async function authorizeAndLockTarget(
  options: MutationOptions,
  target: PersistedTarget,
  matches: readonly RecordIdentity[],
): Promise<readonly RecordIdentity[]> {
  if (matches.length === 0) return []
  if (target.kind === 'relationship') {
    const allowed = await authorizeTarget(options, target, orderedIdentities(matches))
    const allowedSet = new Set(allowed.map(identityKey))
    return matches.filter(match => allowedSet.has(identityKey(match)))
  }
  const allowed: RecordIdentity[] = []
  for (const [leaf, identities] of orderedIdentityGroups(matches)) {
    const leafAllowed = await authorizeTarget(options, target, identities)
    allowed.push(...leafAllowed)
    if (leafAllowed.length === 0) continue
    for (const table of options.entities.ancestry(leaf).slice(1)) {
      await lockKeyedRows(options.sql, {
        keyColumns: ['id'],
        table,
      }, leafAllowed)
    }
  }
  const allowedSet = new Set(allowed.map(identityKey))
  return matches.filter(match => allowedSet.has(identityKey(match)))
}

/**
 * Whether one target filter has no persisted preconditions to recheck.
 * @param filter - Existing filter form.
 * @param scope - Optional owning-collection constraint.
 * @param restriction - Optional authored collection predicate.
 * @returns Whether the filter is unconditional.
 */
function unconditionalTargetFilter(
  filter: MutationFilter,
  scope: ScopeCondition | undefined,
  restriction: MutationFilter | undefined,
): boolean {
  return scope === undefined
    && restriction === undefined
    && isPlainRecord(filter)
    && Object.keys(filter).length === 0
}

/**
 * Re-evaluate a mutation filter against the current locked row state without
 * admitting identities outside the originally selected population.
 * @param options - Canonical definitions and transaction client.
 * @param target - Persisted target.
 * @param filter - Original selection filter.
 * @param scope - Optional owning-collection constraint.
 * @param restriction - Optional authored collection predicate.
 * @param mutable - Originally selected and authorized identities.
 * @returns The retained subset in its original order.
 */
async function recheckTargetMatches(
  options: MutationOptions,
  target: PersistedTarget,
  filter: MutationFilter,
  scope: ScopeCondition | undefined,
  restriction: MutationFilter | undefined,
  mutable: readonly RecordIdentity[],
): Promise<readonly RecordIdentity[]> {
  if (mutable.length === 0) return []
  if (unconditionalTargetFilter(filter, scope, restriction)) return mutable
  const current = await selectTarget(options, target, filter, scope, restriction)
  const retained = new Set(current.map(identityKey))
  return mutable.filter(identity => retained.has(identityKey(identity)))
}

/**
 * Verify that written identities remain authorized for update.
 * @param options - Canonical definitions and transaction client.
 * @param target - Persisted target.
 * @param matches - Written identities.
 */
async function verifyTarget(
  options: MutationOptions,
  target: PersistedTarget,
  matches: readonly RecordIdentity[],
): Promise<void> {
  const allowed = await authorizeTarget(options, target, matches)
  if (allowed.length !== matches.length) {
    throw new MutationError(
      'authorization',
      target.kind === 'relationship'
        ? 'The resulting relationship state is not authorized for update'
        : 'The resulting entity state is not authorized for update',
    )
  }
}

const EMPTY_CHANGES: ReadonlyMap<string, unknown> = new Map()

/**
 * Resolve one identity's logical changes from a common or row-specific plan.
 * @param assignments - Planned changes.
 * @param identity - Frozen identity.
 * @returns Normalized changes for this identity.
 */
function changesFor(
  assignments: TargetAssignments,
  identity: RecordIdentity,
): ReadonlyMap<string, unknown> {
  return assignments.rows?.get(identityKey(identity)) ??
    assignments.common ??
    EMPTY_CHANGES
}

/**
 * Whether two logical change maps have identical field presence and values.
 * @param left - First changes.
 * @param right - Second changes.
 * @returns Whether both maps are equivalent.
 */
function sameChanges(
  left: ReadonlyMap<string, unknown>,
  right: ReadonlyMap<string, unknown>,
): boolean {
  if (left.size !== right.size) return false
  for (const [name, value] of left) {
    if (!right.has(name) || !sameWriteValue(value, right.get(name))) return false
  }
  return true
}

/**
 * Apply normalized changes to one target and return resulting identities.
 * @param options - Canonical definitions and transaction client.
 * @param target - Persisted target.
 * @param matches - Mutable identities.
 * @param assignments - Common or row-specific normalized field patches.
 * @param intrinsic - Internal assignments outside caller input.
 * @returns Written identities in selected order.
 */
async function applyTarget(
  options: MutationOptions,
  target: PersistedTarget,
  matches: readonly RecordIdentity[],
  assignments: TargetAssignments,
  intrinsic: readonly WriteColumn[] = [],
): Promise<AppliedTarget> {
  if (matches.length === 0) return { changed: [], transitions: [] }
  const changed = new Map<string, RecordIdentity>()
  const audited = new Set<string>()
  const logical = new Map<string, IdentityTransition>()
  for (const match of matches) {
    logical.set(identityKey(match), {
      after: match,
      before: match,
      changed: false,
    })
  }
  const apply = async (
    table: string,
    writtenTarget: string,
    identities: readonly RecordIdentity[],
    columns: readonly WriteColumn[],
    rowColumns?: ReadonlyMap<string, readonly WriteColumn[]>,
    rootAudit = false,
  ): Promise<readonly IdentityTransition[]> => {
    if (identities.length === 0) return []
    if (columns.length === 0 && rowColumns === undefined) return []
    if (
      rowColumns !== undefined
      && columns.length === 0
      && [...rowColumns.values()].every(writes => writes.length === 0)
    ) {
      return []
    }
    const written = await writeKeyedIdentities(options.sql, {
      definition: target.definition,
      keyColumns: target.kind === 'relationship' ? target.keyColumns : ['id'],
      table,
      target: writtenTarget,
    }, identities, columns, true, rowColumns)
    for (const transition of written) {
      const afterKey = identityKey(transition.after)
      if (transition.changed) {
        changed.set(afterKey, transition.after)
        if (rootAudit) audited.add(afterKey)
      }
      const beforeKey = identityKey(transition.before)
      const current = logical.get(beforeKey)
      if (current !== undefined) {
        logical.set(beforeKey, {
          after: transition.after,
          before: current.before,
          changed: current.changed || transition.changed,
        })
      }
    }
    return written
  }
  if (target.kind === 'relationship') {
    const relationship = target.relationship
    const normalMatches: RecordIdentity[] = []
    const keyChanging: RecordIdentity[] = []
    const changesByKey = new Map<string, ReadonlyMap<string, unknown>>()
    for (const match of matches) {
      const changes = changesFor(assignments, match)
      if (changes.size === 0) continue
      changesByKey.set(identityKey(match), changes)
      const keyChanged = target.keys.some((name, index) => (
        changes.has(name) && changes.get(name) !== match.keys[index]
      ))
      if (keyChanged) keyChanging.push(match)
      else normalMatches.push(match)
    }
    const applyRelationship = async (
      identities: readonly RecordIdentity[],
    ): Promise<void> => {
      if (identities.length === 0) return
      const columns = auditWrites()
      let rowColumns: Map<string, readonly WriteColumn[]> | undefined
      if (assignments.rows === undefined && assignments.common !== undefined) {
        const fields = fieldWrites(target.definition, assignments.common)
        if (fields.length > 0) columns.unshift(...fields)
      } else {
        rowColumns = new Map()
        for (const identity of identities) {
          rowColumns.set(
            identityKey(identity),
            fieldWrites(target.definition, changesByKey.get(identityKey(identity)) ?? EMPTY_CHANGES),
          )
        }
        if ([...rowColumns.values()].every(writes => writes.length === 0)) return
      }
      await apply(
        relationship.name,
        relationship.name,
        identities,
        columns,
        rowColumns,
      )
    }
    if (keyChanging.length === 0) {
      await applyRelationship(matches)
    } else {
      let updated = false
      try {
        await mutationSavepoint(options, async () => {
          await applyRelationship(matches)
          updated = true
        })
      } catch (error) {
        if (
          !(error instanceof MutationError)
          || error.code !== 'authorization'
          || !/row-level security/u.test(error.message)
        ) {
          throw error
        }
      }
      if (!updated) {
        await applyRelationship(normalMatches)
        const rewritten = await rewriteRelationshipRows(
          options,
          target,
          keyChanging,
          changesByKey,
        )
        for (const transition of rewritten) {
          const beforeKey = identityKey(transition.before)
          const current = logical.get(beforeKey)
          if (current !== undefined) {
            logical.set(beforeKey, {
              after: transition.after,
              before: current.before,
              changed: true,
            })
          }
          changed.set(identityKey(transition.after), transition.after)
        }
      }
    }
    return {
      changed: [...changed.values()],
      transitions: matches.map(match => {
        const transition = logical.get(identityKey(match))
        if (transition === undefined) {
          throw new MutationError('infrastructure', 'Edit transition was not materialized')
        }
        return transition
      }),
    }
  }
  const groups = new Map<string, {
    readonly identities: RecordIdentity[],
    readonly leaf: string,
    readonly owner: string,
    readonly rows: Map<string, ReadonlyMap<string, unknown>>,
  }>()
  const groupFor = (owner: string, leaf: string) => {
    const key = `${owner}\u0000${leaf}`
    let group = groups.get(key)
    if (group === undefined) {
      group = { identities: [], leaf, owner, rows: new Map() }
      groups.set(key, group)
    }
    return group
  }
  for (const match of matches) {
    const changes = changesFor(assignments, match)
    if (changes.size === 0) continue
    const owners = new Map<string, Map<string, unknown>>()
    for (const [name, value] of changes) {
      const field = findField(target.definition, name)
      const ownerChanges = owners.get(field.owner) ?? new Map<string, unknown>()
      ownerChanges.set(name, value)
      owners.set(field.owner, ownerChanges)
    }
    for (const [owner, ownerChanges] of owners) {
      const group = groupFor(owner, match.target)
      if (!group.rows.has(identityKey(match))) group.identities.push(match)
      group.rows.set(identityKey(match), ownerChanges)
    }
  }
  for (const group of [...groups.values()].sort((left, right) => (
    left.owner.localeCompare(right.owner) || left.leaf.localeCompare(right.leaf)
  ))) {
    const first = group.identities[0]
    if (first === undefined) continue
    const shared = group.rows.get(identityKey(first))
    const identical = shared !== undefined && group.identities.every(identity => {
      const changes = group.rows.get(identityKey(identity))
      return changes !== undefined && sameChanges(shared, changes)
    })
    if (identical && shared !== undefined) {
      const columns = fieldWrites(target.definition, shared)
      if (group.owner === 'Entity' && columns.length > 0) columns.push(...auditWrites())
      await apply(
        group.owner,
        group.leaf,
        group.identities,
        columns,
        undefined,
        group.owner === 'Entity',
      )
      continue
    }
    const unionFields = target.definition.effectiveFields.filter(field => (
      field.owner === group.owner
      && group.identities.some(identity => (
        group.rows.get(identityKey(identity))?.has(field.name) === true
      ))
    ))
    const rowColumns = new Map<string, readonly WriteColumn[]>()
    for (const identity of group.identities) {
      const changes = group.rows.get(identityKey(identity)) ?? EMPTY_CHANGES
      const writes: WriteColumn[] = []
      for (const field of unionFields) {
        if (!changes.has(field.name)) continue
        writes.push({
          column: fieldColumn(field),
          compare: true,
          field,
          value: changes.get(field.name),
        })
      }
      rowColumns.set(identityKey(identity), writes)
    }
    const columns = group.owner === 'Entity' ? auditWrites() : []
    await apply(
      group.owner,
      group.leaf,
      group.identities,
      columns,
      rowColumns,
      group.owner === 'Entity',
    )
  }
  if (intrinsic.length > 0) {
    await apply(
      target.table ?? target.name,
      target.name,
      matches,
      intrinsic,
    )
  }
  const pending = [...changed].filter(([key]) => !audited.has(key)).map(([, identity]) => identity)
  if (pending.length > 0) {
    const rootAudit = await writeCommonKeyedIdentities(options.sql, {
      definition: target.definition,
      keyColumns: ['id'],
      table: 'Entity',
      target: 'Entity',
    }, pending, auditWrites())
    if (rootAudit.some(transition => !transition.changed)) {
      throw new MutationError(
        'authorization',
        'The resulting entity state is not authorized for update',
      )
    }
  }
  return {
    changed: [...changed.values()],
    transitions: matches.map(match => {
      const transition = logical.get(identityKey(match))
      if (transition === undefined) {
        throw new MutationError('infrastructure', 'Edit transition was not materialized')
      }
      return transition
    }),
  }
}

/**
 * Rewrite relationship rows whose endpoint identity changes while preserving
 * canonical field ownership, creation audit, and RLS boundaries.
 * @param options - Canonical definitions and transaction client.
 * @param target - Relationship persistence target.
 * @param matches - Frozen old identities whose endpoint keys change.
 * @param changesByKey - Normalized row-specific changes by old identity key.
 * @returns Ordered identity transitions from old to new endpoint tuples.
 */
async function rewriteRelationshipRows(
  options: MutationOptions,
  target: RelationshipPersistedTarget,
  matches: readonly RecordIdentity[],
  changesByKey: ReadonlyMap<string, ReadonlyMap<string, unknown>>,
): Promise<readonly IdentityTransition[]> {
  if (matches.length === 0) return []
  const relationship = target.relationship
  const fields = relationshipRecordFields(relationship)
  const byName = new Map(fields.map(field => [field.name, field]))
  const rawRows: (Record<string, unknown> | undefined)[] = matches.map(() => undefined)
  let offset = 0
  for (const population of keyedPopulations(target.keyColumns, matches)) {
    const projections = fields.map(field => (
      `${quote('r')}.${quote(field.column)} AS ${quote(field.column)}`
    ))
    const statement = sqlFragment`WITH ${population.cte} SELECT ${
      sqlText(`${quote('population')}.${quote('ord')} AS ${quote('ord')}`)}, ${
      sqlText(projections.join(', '))}
      FROM ${sqlText(quote(relationship.name))} AS ${sqlText(quote('r'))}
      JOIN ${sqlText(quote('population'))} ON ${sqlText(population.join)}
      ORDER BY ${sqlText(`${quote('population')}.${quote('ord')}`)}`
    const rows = await execute(options.sql, fragmentStatement(statement))
    for (const row of rows) {
      rawRows[offset + Number(row.ord)] = row
    }
    offset += population.matches.length
  }
  const rows: Map<string, unknown>[] = []
  const afterIdentities: RecordIdentity[] = []
  for (const [index, match] of matches.entries()) {
    const raw = rawRows[index]
    if (raw === undefined) {
      throw new MutationError(
        'authorization',
        `The resulting ${relationship.name} state is not authorized for update`,
      )
    }
    const values = new Map<string, unknown>()
    for (const field of fields) values.set(field.column, raw[field.column])
    const changes = changesByKey.get(identityKey(match)) ?? EMPTY_CHANGES
    for (const [name, value] of changes) {
      const field = byName.get(name)
      if (field === undefined) {
        throw new MutationError('infrastructure', `Unknown relationship field "${name}"`)
      }
      values.set(field.column, value)
    }
    const keys = target.keys.map(name => {
      const field = byName.get(name)
      if (field === undefined) {
        throw new MutationError('infrastructure', `Unknown relationship endpoint "${name}"`)
      }
      const value = values.get(field.column)
      if (typeof value !== 'string' || value.length === 0) {
        throw new MutationError(
          'validation',
          `Relationship endpoint "${name}" must be a canonical identity`,
        )
      }
      return value
    })
    rows.push(values)
    afterIdentities.push({ keys, target: relationship.name })
  }
  const insertedColumns: InsertColumn[] = fields.map(field => {
    if (field.name === 'lastUpdatedAt') {
      return { column: field.column, expression: auditTimestamp() }
    }
    if (field.name === 'lastUpdatedBy') {
      return { column: field.column, expression: auditActor() }
    }
    return { column: field.column, field: field.field }
  })
  const deleted = await deleteKeyedIdentities(options.sql, {
    keyColumns: target.keyColumns,
    table: relationship.name,
    target: relationship.name,
  }, matches)
  if (deleted.length !== matches.length) {
    throw new MutationError(
      'authorization',
      `The resulting ${relationship.name} state is not authorized for update`,
    )
  }
  await insertPopulation(options.sql, relationship.name, insertedColumns, rows)
  return matches.map((before, index) => ({
    after: afterIdentities[index] as RecordIdentity,
    before,
    changed: true,
  }))
}

/**
 * Delete one target's selected identities.
 * @param options - Canonical definitions and transaction client.
 * @param target - Persisted target.
 * @param matches - Selected identities.
 * @param deleteOptions - Identity deletion mode.
 * @returns Identities PostgreSQL allowed to delete.
 */
async function deleteTarget(
  options: MutationOptions,
  target: PersistedTarget,
  matches: readonly RecordIdentity[],
  deleteOptions?: DeleteOptions,
): Promise<readonly IdentityTransition[]> {
  if (matches.length === 0) return []
  if (deleteOptions?.hard === true && !options.entities.isA(target.name, 'User')) {
    throw new MutationError('operation', 'Hard deletion is only valid for User identities')
  }
  if (target.kind === 'relationship') {
    return deleteKeyedIdentities(options.sql, {
      keyColumns: target.keyColumns,
      table: target.relationship.name,
      target: target.relationship.name,
    }, matches)
  }
  const deleted: IdentityTransition[] = []
  for (const [leaf, identities] of groupByIdentity(matches)) {
    if (options.entities.isA(leaf, 'User')) {
      const [authorization] = await options.sql<{
        actor: string | null,
        admin: boolean,
        trusted: boolean,
      }[]>`
        WITH target AS (
          SELECT n.nspname AS "schema"
          FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE c.oid = to_regclass('"User"')
        )
        SELECT
          nullif(current_setting('actor.id', true), '') AS "actor",
          basis.has_role(target."schema", ${ADMIN_ROLE_ID}) AS "admin",
          EXISTS (
            SELECT 1
            FROM pg_roles r
            WHERE r.rolname = current_user AND (r.rolsuper OR r.rolbypassrls)
          ) AS "trusted"
        FROM target
      `
      if (authorization?.trusted !== true) {
        throw new MutationError(
          'authorization',
          'User deletion requires an explicit owner-scoped transaction',
        )
      }
      const actor = authorization.actor
      const admin = authorization.admin
      const hard = deleteOptions?.hard === true
      if (hard && !admin) {
        throw new MutationError('authorization', 'Administrator required to hard-delete a User')
      }
      const allowed = identities.every(identity => admin || (
        actor !== null && identity.keys[0] === actor
      ))
      if (!allowed) {
        throw new MutationError('authorization', 'Only the User or an administrator can delete a User')
      }
      if (!hard) {
        const resolved = resolveTarget(options.entities, leaf)
        if (resolved.kind !== 'entity') {
          throw new MutationError('operation', `Unknown entity "${leaf}"`)
        }
        const userTarget: EntityPersistedTarget = { ...resolved, table: 'User' }
        const deletedAt = sqlFragment`COALESCE(${sqlText(quote('deletedAt'))}, statement_timestamp())`
        const applied = await applyTarget(options, userTarget, identities, { common: new Map() }, [{
          column: 'deletedAt',
          compare: true,
          expression: deletedAt,
        }])
        await verifyTarget(options, userTarget, identities)
        deleted.push(...applied.transitions.map(transition => ({
          ...transition,
          retained: true,
        })))
        continue
      }
    }
    const ancestry = options.entities.ancestry(leaf).slice(1).filter(table => table !== 'Entity')
    const deletedIds = await deleteChain(
      options.sql,
      leaf,
      ancestry,
      identities.map(identity => identity.keys[0] as string),
    )
    for (const id of deletedIds) {
      const identity = { keys: [id], target: leaf }
      deleted.push({ after: identity, before: identity, changed: true })
    }
  }
  return deleted
}

/**
 * Build physical assignments for normalized logical changes.
 * @param definition - Entity definition owning the fields.
 * @param changes - Normalized logical field changes.
 * @returns Assignments participating in actual-change detection.
 */
function fieldWrites(
  definition: EntityDefinition,
  changes: ReadonlyMap<string, unknown>,
): WriteColumn[] {
  return [...changes].map(([name, value]) => {
    const field = findField(definition, name)
    return {
      column: fieldColumn(field),
      compare: true,
      field,
      value,
    }
  })
}

/**
 * Build the intrinsic last-update assignments shared by entities and edges.
 * @returns Audit assignments excluded from actual-change detection.
 */
function auditWrites(): WriteColumn[] {
  return [
    { column: 'lastUpdatedAt', compare: false, expression: auditTimestamp() },
    { column: 'lastUpdatedBy.id', compare: false, expression: auditActor() },
  ]
}

/**
 * Probe or update rows by one target's canonical key tuple.
 * @param options - Canonical definitions and transaction client.
 * @param target - Persisted target.
 * @param matches - Identities to write.
 * @param changes - Normalized field changes.
 * @param requireComplete - Whether every selected identity must be written.
 * @param audit - Whether to include last-update assignments in the write.
 * @returns Written identities in selected order.
 */
async function writeTargetIdentities(
  options: MutationOptions,
  target: PersistedTarget,
  matches: readonly RecordIdentity[],
  changes: ReadonlyMap<string, unknown>,
  requireComplete = true,
  audit = false,
): Promise<readonly IdentityTransition[]> {
  if (matches.length === 0) return []
  if (target.kind === 'entity') {
    const written: IdentityTransition[] = []
    for (const [leaf, identities] of groupByIdentity(matches)) {
      const columns = fieldWrites(target.definition, changes)
      if (audit && columns.length > 0) columns.push(...auditWrites())
      written.push(...await writeKeyedIdentities(options.sql, {
        definition: target.definition,
        keyColumns: ['id'],
        table: target.table ?? leaf,
        target: leaf,
      }, identities, columns, requireComplete))
    }
    return written
  }
  const relationship = target.relationship
  const columns = fieldWrites(target.definition, changes)
  if (audit && columns.length > 0) columns.push(...auditWrites())
  return writeKeyedIdentities(options.sql, {
    definition: target.definition,
    keyColumns: target.keyColumns,
    table: relationship.name,
    target: relationship.name,
  }, matches, columns, requireComplete)
}

/**
 * Validate one value against canonical field metadata.
 * @param entities - Canonical definitions.
 * @param definition - Owning entity or abstract ancestor.
 * @param field - Effective field definition.
 * @param value - Submitted value.
 * @param path - Payload-rooted JSON Pointer.
 * @returns The normalized value.
 */
function validateValue(
  entities: EntityDefinitions,
  definition: EntityDefinition,
  field: EffectiveFieldDefinition,
  value: unknown,
  path: string,
): unknown {
  if (value === null) {
    if (field.nullable === true || (field.type === FieldType.Entity && field.nullable !== false)) {
      return null
    }
    throw new MutationError('validation', `Field "${field.name}" must not be null`, { path })
  }
  if (field.type === FieldType.Entity) {
    const identity = referenceIdentity(entities, field.target, value)
    if (identity === undefined) {
      throw new MutationError(
        'validation',
        `Field "${field.name}" must be an identity or compatible ${field.target} record`,
        { path },
      )
    }
    return identity
  }
  if (field.type === FieldType.Array) return validateArray(field, value, path)
  if (field.type === FieldType.JSON) {
    try {
      return normalizeJSON(value)
    } catch (error) {
      throw new MutationError('validation', `Field "${field.name}" must be valid JSON`, {
        cause: error,
        path,
      })
    }
  }
  if (field.type === FieldType.String) {
    if (typeof value !== 'string') {
      throw new MutationError('validation', `Field "${field.name}" must be a string`, { path })
    }
    const length = [...value].length
    if (field.minLength !== undefined && length < field.minLength) {
      throw new MutationError(
        'validation',
        `Field "${field.name}" must contain at least ${field.minLength} characters`,
        { path },
      )
    }
    if (field.maxLength !== undefined && length > field.maxLength) {
      throw new MutationError(
        'validation',
        `Field "${field.name}" must contain at most ${field.maxLength} characters`,
        { path },
      )
    }
    return value
  }
  if (field.type === FieldType.Number) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new MutationError('validation', `Field "${field.name}" must be a finite number`, { path })
    }
    if (field.minimum !== undefined && value < field.minimum) {
      throw new MutationError(
        'validation',
        `Field "${field.name}" must be at least ${field.minimum}`,
        { path },
      )
    }
    if (field.maximum !== undefined && value > field.maximum) {
      throw new MutationError(
        'validation',
        `Field "${field.name}" must be at most ${field.maximum}`,
        { path },
      )
    }
    return value
  }
  if (field.type === FieldType.Boolean) {
    if (typeof value !== 'boolean') {
      throw new MutationError('validation', `Field "${field.name}" must be a boolean`, { path })
    }
    return value
  }
  if (field.type === FieldType.Date) {
    if (value instanceof Date) return value.toISOString().slice(0, 10)
    if (typeof value !== 'string' || !isCalendarDate(value)) {
      throw new MutationError('validation', `Field "${field.name}" must be a date`, { path })
    }
    return value
  }
  if (field.type === FieldType.Timestamp) {
    if (value instanceof Date) return value
    if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
      throw new MutationError('validation', `Field "${field.name}" must be a timestamp`, { path })
    }
    return value
  }
  if (field.type === FieldType.Enum) {
    if (typeof value !== 'string') {
      throw new MutationError('validation', `Field "${field.name}" must be a string enum value`, { path })
    }
    return value
  }
  if (field.type === FieldType.ID) {
    return validateIdentity(definition, value, path)
  }
  throw new MutationError('validation', `Field "${field.name}" is not writable`, { path })
}

/**
 * Validate one native array value.
 * @param field - Array field definition.
 * @param value - Submitted value.
 * @param path - Payload-rooted JSON Pointer.
 * @returns The normalized array.
 */
function validateArray(
  field: ArrayFieldDefinition,
  value: unknown,
  path: string,
): readonly unknown[] {
  if (!Array.isArray(value)) {
    throw new MutationError('validation', `Field "${field.name}" must be an array`, { path })
  }
  return value.map((element, index) => {
    const elementPath = `${path}/${index}`
    if (element === null) {
      throw new MutationError('validation', 'Array element must not be null', { path: elementPath })
    }
    return validateScalarElement(field.items, field.name, element, elementPath)
  })
}

/**
 * Validate one array element against its declared scalar type.
 * @param item - Array element metadata.
 * @param field - Owning array field name.
 * @param value - Submitted element.
 * @param path - Payload-rooted JSON Pointer.
 * @returns The normalized element.
 */
function validateScalarElement(
  item: ScalarArrayElementDefinition,
  field: string,
  value: unknown,
  path: string,
): unknown {
  if (item.type === FieldType.String) {
    if (typeof value !== 'string') {
      throw new MutationError('validation', `Array "${field}" elements must be strings`, { path })
    }
    return value
  }
  if (item.type === FieldType.Number) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new MutationError('validation', `Array "${field}" elements must be finite numbers`, { path })
    }
    return value
  }
  if (item.type === FieldType.Boolean) {
    if (typeof value !== 'boolean') {
      throw new MutationError('validation', `Array "${field}" elements must be booleans`, { path })
    }
    return value
  }
  if (item.type === FieldType.ID) {
    if (typeof value !== 'string' || !matchesFormat(value, item.format)) {
      throw new MutationError('validation', `Array "${field}" elements must be identities`, { path })
    }
    return value
  }
  if (item.type === FieldType.Date) {
    if (value instanceof Date) return value.toISOString().slice(0, 10)
    if (typeof value !== 'string' || !isCalendarDate(value)) {
      throw new MutationError('validation', `Array "${field}" elements must be dates`, { path })
    }
    return value
  }
  if (item.type === FieldType.Timestamp) {
    if (value instanceof Date) return value
    if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
      throw new MutationError('validation', `Array "${field}" elements must be timestamps`, { path })
    }
    return value
  }
  throw new MutationError('validation', `Array "${field}" elements are not writable`, { path })
}

/**
 * Validate one root identity against the entity's declared format.
 * @param definition - Owning entity.
 * @param value - Submitted identity.
 * @param path - Payload-rooted JSON Pointer.
 * @returns The canonical identity text.
 */
function validateIdentity(definition: EntityDefinition, value: unknown, path: string): string {
  if (typeof value !== 'string' || !matchesFormat(value, definition.idFormat)) {
    throw new MutationError(
      'validation',
      `Field "id" must be a canonical ${definition.idFormat ?? 'UUID or Snowflake'} identity`,
      { path },
    )
  }
  return value
}

/**
 * Generate one canonical identity for a create.
 * @param definition - Concrete target entity.
 * @param path - Payload-rooted JSON Pointer.
 * @returns A canonical UUID identity.
 */
function generateIdentity(definition: EntityDefinition, path: string): string {
  if (definition.idFormat === 'Snowflake') {
    throw new MutationError(
      'validation',
      'Field "id" is required for entities with a Snowflake identity format',
      { path },
    )
  }
  return randomUUID()
}

/**
 * Whether an identity matches a declared format.
 * @param value - Identity text.
 * @param format - Declared format, or undefined for either supported format.
 * @returns Whether the value is canonical for the format.
 */
function matchesFormat(value: string, format: EntityDefinition['idFormat']): boolean {
  if (format === 'UUID') return isCanonicalUUID(value)
  if (format === 'Snowflake') return isCanonicalSnowflake(value)
  return isCanonicalUUID(value) || isCanonicalSnowflake(value)
}

/**
 * Whether an effective field is required on create.
 * @param field - Effective field.
 * @returns Whether a value must be supplied.
 */
function requiredField(field: EffectiveFieldDefinition): boolean {
  if (field.name === 'id' || READONLY_FIELDS.has(field.name)) return false
  if (field.default !== undefined) return false
  if (field.type === FieldType.Entity) return field.nullable === false
  return field.nullable !== true
}

/** One physical insert column. */
interface WriteColumn {
  /** Physical column name. */
  readonly column: string,
  /** Whether this assignment participates in keyed-update change detection. */
  readonly compare?: boolean,
  /** Explicit SQL expression, used for intrinsic audit columns. */
  readonly expression?: SqlFragment,
  /** Canonical field metadata, absent for root special columns. */
  readonly field?: FieldDefinition,
  /** Normalized value. */
  readonly value?: unknown,
}

/**
 * Insert one prepared entity population and its complete MTI chain.
 *
 * Physical tables execute in ancestor-to-descendant dependency order. Each
 * table receives one parameter-bounded multi-row INSERT per chunk, with
 * PostgreSQL DEFAULT for fields omitted by an individual row.
 * @param entities - Canonical definitions.
 * @param sql - Transaction-scoped SQL client.
 * @param definition - Concrete target entity.
 * @param prepared - Prepared create values.
 */
async function insertEntity(
  entities: EntityDefinitions,
  sql: BunSQL,
  definition: EntityDefinition,
  prepared: readonly PreparedRecord[],
): Promise<void> {
  if (prepared.length === 0) return
  const rootColumns: InsertColumn[] = [
    { column: 'id' },
    { column: 'name' },
    { column: 'entity' },
    { column: 'createdAt', expression: auditTimestamp() },
    { column: 'createdBy.id', expression: auditActor() },
    { column: 'lastUpdatedAt', expression: auditTimestamp() },
    { column: 'lastUpdatedBy.id', expression: auditActor() },
  ]
  const rootRows = prepared.map(item => new Map<string, unknown>([
    ['id', item.identity.keys[0] as string],
    ['name', item.values.name],
    ['entity', definition.name],
  ]))
  await insertPopulation(sql, 'Entity', rootColumns, rootRows)
  const ancestry = entities.ancestry(definition.name)
    .filter(table => table !== 'Entity')
    .reverse()
  for (const table of ancestry) {
    const owned = definition.effectiveFields.filter(field => (
      field.owner === table && field.name !== 'id'
    ))
    const used = owned.filter(field => (
      prepared.some(item => Object.hasOwn(item.values, field.name))
    ))
    const columns: InsertColumn[] = [
      { column: 'id' },
      ...used.map(field => ({ column: fieldColumn(field), field })),
    ]
    const rows = prepared.map(item => {
      const values = new Map<string, unknown>([['id', item.identity.keys[0] as string]])
      for (const field of used) {
        if (!Object.hasOwn(item.values, field.name)) continue
        values.set(fieldColumn(field), item.values[field.name])
      }
      return values
    })
    await insertPopulation(sql, table, columns, rows)
  }
}

/**
 * Build the verified transaction actor expression.
 * @returns The actor id SQL expression.
 */
function auditActor(): SqlFragment {
  return sqlText(
    '(SELECT u."id" FROM "User" u ' +
    "WHERE u.\"id\" = nullif(current_setting('actor.id', true), '') LIMIT 1)",
  )
}

/**
 * Build the intrinsic audit timestamp expression.
 * @returns The statement-stable timestamp expression.
 */
function auditTimestamp(): SqlFragment {
  return sqlText('statement_timestamp()')
}

/**
 * Bind one normalized value as a field-aware SQL fragment.
 * @param value - Normalized value.
 * @param field - Field metadata, when known.
 * @returns The value expression and its ordered bindings.
 */
function valueFragment(value: unknown, field: FieldDefinition | undefined): SqlFragment {
  if (field?.type === FieldType.Array) {
    const type = postgresScalarType(field.items.type)
    if (value === null) return sqlFragment`${sqlValue(null)}::${sqlText(type)}[]`
    const array = value as readonly unknown[]
    if (array.length === 0) return sqlText(`ARRAY[]::${type}[]`)
    return sqlFragment`ARRAY[${sqlConcat(array.map(element => (
      sqlFragment`${sqlValue(element)}::${sqlText(postgresScalarType(field.items.type))}`
    )), ', ')}]`
  }
  const type = field?.type === FieldType.JSON ? '::jsonb' : ''
  return sqlFragment`${sqlValue(value)}${sqlText(type)}`
}

/**
 * Resolve the canonical PostgreSQL type for one field definition.
 * @param field - Canonical field metadata.
 * @returns PostgreSQL type text.
 */
function fieldSqlType(field: FieldDefinition | undefined): string | undefined {
  if (field === undefined) return undefined
  if (field.type === FieldType.Array) {
    return `${postgresScalarType(field.items.type)}[]`
  }
  if (field.type === FieldType.JSON) return 'jsonb'
  if (field.type === FieldType.Entity) return 'text'
  if (field.type === FieldType.Enum) return 'text'
  if (field.type === FieldType.String || field.type === FieldType.ID) return 'text'
  switch (field.type) {
    case FieldType.Boolean:
    case FieldType.Date:
    case FieldType.Number:
    case FieldType.Timestamp:
      return postgresScalarType(field.type)
    default:
      return undefined
  }
}

/**
 * Bind one normalized value with the canonical cast from field metadata.
 * @param value - Normalized value.
 * @param field - Canonical field metadata.
 * @returns The typed value expression and parameter bindings.
 */
function typedValueFragment(value: unknown, field: FieldDefinition | undefined): SqlFragment {
  const type = fieldSqlType(field)
  const base = valueFragment(value, field)
  if (type === undefined) return base
  if (field?.type === FieldType.Array && (value === null || (value as readonly unknown[]).length === 0)) {
    return base
  }
  if (field?.type === FieldType.JSON) return base
  return sqlFragment`${base}::${sqlText(type)}`
}

/**
 * Whether two normalized mutation values are equivalent for common-form folding.
 * @param left - Left value.
 * @param right - Right value.
 * @returns Whether both values bind identically.
 */
function sameWriteValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (left instanceof Date && right instanceof Date) {
    return left.getTime() === right.getTime()
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((value, index) => (
      sameWriteValue(value, right[index])
    ))
  }
  if (
    typeof left === 'object' && left !== null
    && typeof right === 'object' && right !== null
    && !Array.isArray(left) && !Array.isArray(right)
  ) {
    const leftKeys = Object.keys(left)
    const rightKeys = Object.keys(right)
    if (leftKeys.length !== rightKeys.length) return false
    return leftKeys.every(key => (
      Object.hasOwn(right, key)
      && sameWriteValue(
        (left as Record<string, unknown>)[key],
        (right as Record<string, unknown>)[key],
      )
    ))
  }
  return false
}

/**
 * Build one physical row tuple for a prepared insert population.
 * @param columns - Shared physical columns.
 * @param row - Present values by physical column.
 * @returns The row tuple fragment.
 */
function insertRowFragment(
  columns: readonly InsertColumn[],
  row: ReadonlyMap<string, unknown>,
): SqlFragment {
  const cells = columns.map(column => {
    if (column.expression !== undefined) return column.expression
    if (!row.has(column.column)) return sqlText('DEFAULT')
    return valueFragment(row.get(column.column), column.field)
  })
  return sqlFragment`(${sqlConcat(cells, ', ')})`
}

/**
 * Build one parameterized multi-row INSERT statement for a prepared population.
 * @param table - Physical table name.
 * @param columns - Shared physical columns.
 * @param rows - Prepared row tuples.
 * @returns The write statement.
 */
function insertStatement(
  table: string,
  columns: readonly InsertColumn[],
  rows: readonly SqlFragment[],
): WriteStatement {
  return fragmentStatement(sqlFragment`INSERT INTO ${sqlText(quote(table))} (${
    sqlText(columns.map(column => quote(column.column)).join(', '))}) VALUES ${
    sqlConcat(rows, ', ')}`)
}

/**
 * Insert one prepared population in parameter-bounded chunks.
 * @param sql - Transaction-scoped SQL client.
 * @param table - Physical table name.
 * @param columns - Shared physical columns.
 * @param rows - Present values by physical column.
 */
async function insertPopulation(
  sql: BunSQL,
  table: string,
  columns: readonly InsertColumn[],
  rows: readonly ReadonlyMap<string, unknown>[],
): Promise<void> {
  if (rows.length === 0) return
  const fragments = rows.map(row => insertRowFragment(columns, row))
  const chunks: SqlFragment[][] = []
  let current: SqlFragment[] = []
  let count = 0
  for (const fragment of fragments) {
    const values = fragment.values.length
    if (values > KEYED_POPULATION_PARAMETER_LIMIT) {
      throw new MutationError(
        'validation',
        `Inserted ${table} row exceeds the mutation parameter budget`,
      )
    }
    if (current.length > 0 && count + values > KEYED_POPULATION_PARAMETER_LIMIT) {
      chunks.push(current)
      current = []
      count = 0
    }
    current.push(fragment)
    count += values
  }
  if (current.length > 0) chunks.push(current)
  for (const chunk of chunks) {
    const statement = insertStatement(table, columns, chunk)
    if (statement.values.length > KEYED_POPULATION_PARAMETER_LIMIT) {
      throw new MutationError('infrastructure', 'Insert statement exceeds the parameter budget')
    }
    await execute(sql, statement)
  }
}

/** One physical keyed-write target. */
interface KeyedWriteTarget {
  /** Field metadata used to build assignments. */
  readonly definition: EntityDefinition,
  /** Physical key columns in identity order. */
  readonly keyColumns: readonly string[],
  /** Physical table receiving the write. */
  readonly table: string,
  /** Concrete entity or relationship name for returned identities. */
  readonly target: string,
}

/** One physical keyed-delete target. */
interface KeyedDeleteTarget {
  /** Physical key columns in identity order. */
  readonly keyColumns: readonly string[],
  /** Physical table receiving the delete. */
  readonly table: string,
  /** Concrete entity or relationship name for returned identities. */
  readonly target: string,
}

/** One reusable selected identity population. */
interface KeyedPopulation {
  /** Population CTE definition. */
  readonly cte: SqlFragment,
  /** Correlation from the physical row alias to the population. */
  readonly join: string,
  /** Physical key columns in identity order. */
  readonly keyColumns: readonly string[],
  /** Selected identities in ordinal order. */
  readonly matches: readonly RecordIdentity[],
}

/**
 * Render one selected scalar or composite identity population once.
 * @param keyColumns - Physical key columns in identity order.
 * @param matches - Selected identities.
 * @returns The reusable population fragment and correlation.
 */
function keyedPopulation(
  keyColumns: readonly string[],
  matches: readonly RecordIdentity[],
): KeyedPopulation {
  const keyNames = keyColumns.map((_column, index) => `k${index}`)
  const rows = matches.map((identity, index) => sqlFragment`(${
    sqlText(String(index))}, ${
    sqlConcat(keyColumns.map((_column, keyIndex) => sqlValue(identity.keys[keyIndex])), ', ')})`)
  const cte = sqlFragment`${sqlText(quote('population'))}(${
    sqlText(['ord', ...keyNames].map(column => quote(column)).join(', '))}) AS (VALUES ${
    sqlConcat(rows, ', ')})`
  const join = keyColumns.map((column, index) => (
    `${quote('r')}.${quote(column)} = ${quote('population')}.${quote(keyNames[index] as string)}`
  )).join(' AND ')
  return { cte, join, keyColumns, matches }
}

/**
 * Split one selected identity population into parameter-safe chunks.
 * @param keyColumns - Physical key columns in identity order.
 * @param matches - Selected identities.
 * @param reserved - Parameters reserved for the statement's assignments.
 * @returns One population per executable statement.
 */
function keyedPopulations(
  keyColumns: readonly string[],
  matches: readonly RecordIdentity[],
  reserved = 0,
): readonly KeyedPopulation[] {
  if (matches.length === 0) return []
  const keyCount = Math.max(1, keyColumns.length)
  const capacity = Math.max(
    1,
    Math.floor((KEYED_POPULATION_PARAMETER_LIMIT - reserved) / keyCount),
  )
  const populations: KeyedPopulation[] = []
  for (let offset = 0; offset < matches.length; offset += capacity) {
    populations.push(keyedPopulation(keyColumns, matches.slice(offset, offset + capacity)))
  }
  return populations
}

/**
 * Acquire row locks for one keyed physical row population.
 * @param sql - Transaction-scoped SQL client.
 * @param target - Physical table and key metadata.
 * @param target.keyColumns - Physical key columns in identity order.
 * @param target.table - Physical table receiving the row locks.
 * @param identities - Frozen identities in deterministic lock order.
 */
async function lockKeyedRows(
  sql: BunSQL,
  target: { readonly keyColumns: readonly string[], readonly table: string },
  identities: readonly RecordIdentity[],
): Promise<void> {
  if (identities.length === 0) return
  for (const population of keyedPopulations(target.keyColumns, identities)) {
    const keys = target.keyColumns.map(column => (
      `${quote('r')}.${quote(column)} AS ${quote(column)}`
    ))
    const statement = sqlFragment`WITH ${population.cte} SELECT ${
      sqlText(`${quote('population')}.${quote('ord')} AS ${quote('ord')}`)}, ${
      sqlText(keys.join(', '))}
      FROM ${sqlText(quote(target.table))} AS ${sqlText(quote('r'))}
      JOIN ${sqlText(quote('population'))} ON ${sqlText(population.join)}
      ORDER BY ${sqlText(`${quote('population')}.${quote('ord')}`)}
      FOR UPDATE`
    await execute(sql, fragmentStatement(statement))
  }
}

/**
 * Map one keyed statement's returned rows back to their explicit identity correspondence.
 * @param population - Population used by the statement.
 * @param rows - Returned rows ordered by population ordinal.
 * @param target - Concrete entity or relationship name.
 * @param failure - Authorization failure message.
 * @param requireComplete - Whether every selected identity must be written.
 * @returns One transition per selected identity.
 */
function keyedTransitions(
  population: KeyedPopulation,
  rows: readonly Record<string, unknown>[],
  target: string,
  failure: string,
  requireComplete = true,
): readonly IdentityTransition[] {
  const transitions = new Map<number, IdentityTransition>()
  for (const row of rows) {
    const ordinal = Number(row.ord)
    const before = population.matches[ordinal]
    if (before === undefined || transitions.has(ordinal)) {
      throw new MutationError('authorization', failure)
    }
    transitions.set(ordinal, {
      after: {
        keys: population.keyColumns.map(column => String(row[column])),
        target,
      },
      before,
      changed: row.changed === undefined ? true : Boolean(row.changed),
    })
  }
  if (requireComplete && transitions.size !== population.matches.length) {
    throw new MutationError('authorization', failure)
  }
  return [...transitions.entries()]
    .sort(([left], [right]) => left - right)
    .map(([, transition]) => transition)
}

/**
 * Convert one compiled SQL fragment into a write statement.
 * @param fragment - Compiled fragment.
 * @returns SQL text and ordered bindings.
 */
function fragmentStatement(fragment: SqlFragment): WriteStatement {
  return { sql: fragment.sql, values: fragment.values }
}

/**
 * Update one keyed population with one common assignment set and return
 * explicit before/after correspondence.
 * @param sql - Transaction-scoped SQL client.
 * @param target - Physical table and key metadata.
 * @param identities - Frozen identities.
 * @param columns - Bound values and intrinsic expressions to assign.
 * @param requireComplete - Whether every selected identity must be written.
 * @returns Written identity transitions in selected order.
 */
async function writeCommonKeyedIdentities(
  sql: BunSQL,
  target: KeyedWriteTarget,
  identities: readonly RecordIdentity[],
  columns: readonly WriteColumn[],
  requireComplete = true,
): Promise<readonly IdentityTransition[]> {
  if (identities.length === 0) return []
  const probe = columns.length === 0
  let writes: readonly WriteColumn[] = columns
  if (probe) {
    const column = target.keyColumns[0] as string
    writes = [{
      column,
      compare: false,
      expression: sqlText(quote(column)),
    }]
  }
  const assignments = writes.map(write => ({
    value: write.expression ?? valueFragment(write.value, write.field),
    write,
  }))
  const sets = assignments.map(({ value, write }) => (
    sqlFragment`${sqlText(quote(write.column))} = ${value}`
  ))
  const comparisons = assignments
    .filter(({ write }) => write.compare !== false)
    .map(({ value, write }) => (
      sqlFragment`${sqlText(`${quote('r')}.${quote(write.column)}`)} IS DISTINCT FROM ${value}`
    ))
  const assignmentValues = assignments.reduce((total, assignment) => (
    total + assignment.value.values.length
  ), 0)
  const comparisonValues = comparisons.reduce((total, comparison) => (
    total + comparison.values.length
  ), 0)
  const changedKeys = target.keyColumns.map((column, index) => {
    const original = `${quote('population')}.${quote(`k${index}`)}`
    const updated = `${quote('updated')}.${quote(column)}`
    return `CASE WHEN ${quote('updated')}.${quote('ord')} IS NULL THEN ${original} ` +
      `ELSE ${updated} END AS ${quote(column)}`
  })
  const updatedKeys = target.keyColumns.map(column => (
    `${quote('r')}.${quote(column)} AS ${quote(column)}`
  ))
  const changed = comparisons.length === 0
    ? sqlFragment``
    : sqlFragment` AND (${sqlConcat(comparisons, ' OR ')})`
  const join = probe ? sqlFragment`JOIN` : sqlFragment`LEFT JOIN`
  const filter = probe
    ? sqlFragment` WHERE ${sqlText(quote('updated'))}.${sqlText(quote('ord'))} IS NOT NULL`
    : sqlFragment``
  const transitions: IdentityTransition[] = []
  const failure = `The resulting ${target.target} state is not authorized for update`
  for (const population of keyedPopulations(
    target.keyColumns,
    identities,
    assignmentValues + comparisonValues,
  )) {
    const targeting = comparisons.length === 0
      ? sqlFragment``
      : sqlFragment`, ${sqlText(quote('targeted'))} AS (
        SELECT ${sqlText(quote('population'))}.${sqlText(quote('ord'))} AS ${sqlText(quote('ord'))}
        FROM ${sqlText(quote(target.table))} AS ${sqlText(quote('r'))}
        JOIN ${sqlText(quote('population'))} ON ${sqlText(population.join)}
        WHERE ${sqlConcat(comparisons, ' OR ')}
      )`
    const targeted = comparisons.length === 0
      ? sqlFragment`FALSE AS ${sqlText(quote('targeted'))}`
      : sqlFragment`EXISTS (
        SELECT 1 FROM ${sqlText(quote('targeted'))} ${sqlText(quote('t'))}
        WHERE ${sqlText(quote('t'))}.${sqlText(quote('ord'))} = ${
          sqlText(quote('population'))}.${sqlText(quote('ord'))}
      ) AS ${sqlText(quote('targeted'))}`
    const statement = sqlFragment`WITH ${population.cte}${targeting}, ${
      sqlText(quote('updated'))} AS (UPDATE ${sqlText(quote(target.table))} AS ${
      sqlText(quote('r'))} SET ${sqlConcat(sets, ', ')} FROM ${
      sqlText(quote('population'))} WHERE ${sqlText(population.join)}${changed} RETURNING ${
      sqlText(quote('population'))}.${sqlText(quote('ord'))} AS ${sqlText(quote('ord'))}, ${
      sqlText(updatedKeys.join(', '))})
      SELECT ${sqlText(quote('population'))}.${sqlText(quote('ord'))} AS ${sqlText(quote('ord'))},
        ${sqlText(changedKeys.join(', '))},
        ${targeted},
        (${sqlText(quote('updated'))}.${sqlText(quote('ord'))} IS NOT NULL) AS ${
          sqlText(quote('changed'))}
      FROM ${sqlText(quote('population'))}
      ${join} ${sqlText(quote('updated'))} ON ${sqlText(quote('updated'))}.${
        sqlText(quote('ord'))} = ${sqlText(quote('population'))}.${sqlText(quote('ord'))}${filter}`
    const rows = await execute(sql, fragmentStatement(statement))
    if (requireComplete && rows.some(row => row.targeted === true && row.changed !== true)) {
      throw new MutationError('authorization', failure)
    }
    transitions.push(...keyedTransitions(
      population,
      rows,
      target.target,
      failure,
      requireComplete,
    ))
  }
  return transitions
}

/** One resolved assignment in a row-specific keyed update population. */
interface ResolvedKeyedColumn {
  /** Whether the assignment folds to the common form. */
  readonly common: boolean,
  /** Common value fragment when this column uses the common form. */
  readonly commonValue?: SqlFragment,
  /** Whether this column is present for each identity row. */
  readonly present: readonly boolean[],
  /** Per-row value fragments for heterogeneous columns. */
  readonly values: readonly SqlFragment[],
  /** Canonical write metadata. */
  readonly write: WriteColumn,
}

/**
 * Compare two row-specific write columns for common-form folding.
 * @param left - First write.
 * @param right - Second write.
 * @returns Whether both writes are equivalent.
 */
function sameWriteColumn(left: WriteColumn, right: WriteColumn): boolean {
  if (left.column !== right.column) return false
  if ((left.compare !== false) !== (right.compare !== false)) return false
  if (left.expression !== undefined || right.expression !== undefined) {
    if (left.expression === undefined || right.expression === undefined) return false
    return left.expression.sql === right.expression.sql
      && sameWriteValue(left.expression.values, right.expression.values)
  }
  return sameWriteValue(left.value, right.value)
}

/**
 * Update one keyed population with optional row-specific assignment values.
 * @param sql - Transaction-scoped SQL client.
 * @param target - Physical table and key metadata.
 * @param identities - Frozen identities.
 * @param columns - Common bound values and intrinsic expressions.
 * @param requireComplete - Whether every selected identity must be written.
 * @param rowColumns - Row-specific assignment sets by identity key.
 * @returns Written identity transitions in selected order.
 */
async function writeKeyedIdentities(
  sql: BunSQL,
  target: KeyedWriteTarget,
  identities: readonly RecordIdentity[],
  columns: readonly WriteColumn[],
  requireComplete = true,
  rowColumns?: ReadonlyMap<string, readonly WriteColumn[]>,
): Promise<readonly IdentityTransition[]> {
  if (identities.length === 0) return []
  if (rowColumns === undefined) {
    return writeCommonKeyedIdentities(sql, target, identities, columns, requireComplete)
  }
  const commonByColumn = new Map(columns.map(write => [write.column, write]))
  const ordered: {
    readonly common: boolean,
    readonly rowWrites: (WriteColumn | undefined)[],
    readonly write: WriteColumn,
  }[] = []
  const byColumn = new Map<string, number>()
  for (const write of columns) {
    byColumn.set(write.column, ordered.length)
    ordered.push({
      common: true,
      rowWrites: identities.map(() => undefined),
      write,
    })
  }
  for (const [identityIndex, identity] of identities.entries()) {
    const writes = rowColumns.get(identityKey(identity)) ?? []
    for (const write of writes) {
      const existingIndex = byColumn.get(write.column)
      if (existingIndex === undefined) {
        byColumn.set(write.column, ordered.length)
        ordered.push({
          common: false,
          rowWrites: identities.map((_candidate, index) => (
            index === identityIndex ? write : undefined
          )),
          write,
        })
        continue
      }
      const existing = ordered[existingIndex]
      if (existing === undefined) continue
      if (existing.common) {
        const commonWrite = commonByColumn.get(write.column)
        if (commonWrite === undefined || !sameWriteColumn(commonWrite, write)) {
          throw new MutationError('infrastructure', 'Conflicting keyed update assignments')
        }
        continue
      }
      const rowWrites = [...existing.rowWrites]
      rowWrites[identityIndex] = write
      ordered[existingIndex] = { ...existing, rowWrites }
    }
  }
  const resolved: ResolvedKeyedColumn[] = ordered.map(entry => {
    if (entry.common) {
      return {
        common: true,
        commonValue: entry.write.expression ?? valueFragment(entry.write.value, entry.write.field),
        present: identities.map(() => true),
        values: [],
        write: entry.write,
      }
    }
    const present = entry.rowWrites.map(write => write !== undefined)
    const first = entry.rowWrites.find((write): write is WriteColumn => write !== undefined)
    if (first === undefined) {
      return {
        common: true,
        commonValue: valueFragment(entry.write.value, entry.write.field),
        present,
        values: [],
        write: entry.write,
      }
    }
    if (present.every(Boolean)) {
      const same = entry.rowWrites.every(write => (
        write !== undefined && sameWriteColumn(first, write)
      ))
      if (same) {
        return {
          common: true,
          commonValue: first.expression ?? valueFragment(first.value, first.field),
          present,
          values: [],
          write: first,
        }
      }
    }
    const values = entry.rowWrites.map(write => {
      if (write === undefined) {
        const type = fieldSqlType(first.field)
        return type === undefined ? sqlText('NULL') : sqlText(`NULL::${type}`)
      }
      return write.expression ?? typedValueFragment(write.value, write.field ?? first.field)
    })
    return {
      common: false,
      present,
      values,
      write: first,
    }
  })
  if (resolved.every(column => column.common)) {
    return writeCommonKeyedIdentities(
      sql,
      target,
      identities,
      resolved.map(column => column.write),
      requireComplete,
    )
  }
  const heterogeneous = resolved.filter(column => !column.common)
  const common = resolved.filter(column => column.common)
  const sets: SqlFragment[] = []
  const comparisons: SqlFragment[] = []
  let commonParameterCount = 0
  for (const column of common) {
    const value = column.commonValue as SqlFragment
    const compare = column.write.compare !== false
    sets.push(sqlFragment`${sqlText(quote(column.write.column))} = ${value}`)
    if (compare) {
      comparisons.push(sqlFragment`${
        sqlText(`${quote('r')}.${quote(column.write.column)}`)} IS DISTINCT FROM ${value}`)
      commonParameterCount += value.values.length * 3
    } else {
      commonParameterCount += value.values.length
    }
  }
  for (const [index, column] of heterogeneous.entries()) {
    const presence = `${quote('population')}.${quote(`p${index}`)}`
    const value = `${quote('population')}.${quote(`v${index}`)}`
    sets.push(sqlFragment`${sqlText(quote(column.write.column))} = CASE WHEN ${
      sqlText(presence)} THEN ${sqlText(value)} ELSE ${
      sqlText(`${quote('r')}.${quote(column.write.column)}`)} END`)
    if (column.write.compare !== false) {
      comparisons.push(sqlFragment`(${sqlText(presence)} AND (${
        sqlText(`${quote('r')}.${quote(column.write.column)}`)} IS DISTINCT FROM ${
        sqlText(value)}))`)
    }
  }
  const extraColumns = heterogeneous.flatMap((_column, index) => [`p${index}`, `v${index}`])
  const cteColumns = ['ord', ...target.keyColumns.map((_column, index) => `k${index}`), ...extraColumns]
  const keyNames = target.keyColumns.map((_column, index) => `k${index}`)
  const join = target.keyColumns.map((column, index) => (
    `${quote('r')}.${quote(column)} = ${quote('population')}.${quote(keyNames[index] as string)}`
  )).join(' AND ')
  const rowFragments = identities.map((identity, rowIndex) => {
    const cells: SqlFragment[] = [sqlText(String(rowIndex))]
    for (const key of identity.keys) {
      cells.push(sqlFragment`${sqlValue(key)}::text`)
    }
    for (const column of heterogeneous) {
      cells.push(sqlText(column.present[rowIndex] === true ? 'TRUE' : 'FALSE'))
      cells.push(column.values[rowIndex] as SqlFragment)
    }
    return sqlFragment`(${sqlConcat(cells, ', ')})`
  })
  const changedKeys = target.keyColumns.map((column, index) => {
    const original = `${quote('population')}.${quote(`k${index}`)}`
    const updated = `${quote('updated')}.${quote(column)}`
    return `CASE WHEN ${quote('updated')}.${quote('ord')} IS NULL THEN ${original} ` +
      `ELSE ${updated} END AS ${quote(column)}`
  })
  const updatedKeys = target.keyColumns.map(column => (
    `${quote('r')}.${quote(column)} AS ${quote(column)}`
  ))
  const failure = `The resulting ${target.target} state is not authorized for update`
  const buildStatement = (rows: readonly SqlFragment[]): WriteStatement => {
    const cte = sqlFragment`${sqlText(quote('population'))}(${
      sqlText(cteColumns.map(column => quote(column)).join(', '))}) AS (VALUES ${
      sqlConcat(rows, ', ')})`
    const targeting = comparisons.length === 0
      ? sqlFragment``
      : sqlFragment`, ${sqlText(quote('targeted'))} AS (
        SELECT ${sqlText(quote('population'))}.${sqlText(quote('ord'))} AS ${sqlText(quote('ord'))}
        FROM ${sqlText(quote(target.table))} AS ${sqlText(quote('r'))}
        JOIN ${sqlText(quote('population'))} ON ${sqlText(join)}
        WHERE ${sqlConcat(comparisons, ' OR ')}
      )`
    const targeted = comparisons.length === 0
      ? sqlFragment`FALSE AS ${sqlText(quote('targeted'))}`
      : sqlFragment`EXISTS (
        SELECT 1 FROM ${sqlText(quote('targeted'))} ${sqlText(quote('t'))}
        WHERE ${sqlText(quote('t'))}.${sqlText(quote('ord'))} = ${
          sqlText(quote('population'))}.${sqlText(quote('ord'))}
      ) AS ${sqlText(quote('targeted'))}`
    const changed = comparisons.length === 0
      ? sqlFragment``
      : sqlFragment` AND (${sqlConcat(comparisons, ' OR ')})`
    const statement = sqlFragment`WITH ${cte}${targeting}, ${
      sqlText(quote('updated'))} AS (UPDATE ${sqlText(quote(target.table))} AS ${
      sqlText(quote('r'))} SET ${sqlConcat(sets, ', ')} FROM ${
      sqlText(quote('population'))} WHERE ${sqlText(join)}${changed} RETURNING ${
      sqlText(quote('population'))}.${sqlText(quote('ord'))} AS ${sqlText(quote('ord'))}, ${
      sqlText(updatedKeys.join(', '))})
      SELECT ${sqlText(quote('population'))}.${sqlText(quote('ord'))} AS ${sqlText(quote('ord'))},
        ${sqlText(changedKeys.join(', '))},
        ${targeted},
        (${sqlText(quote('updated'))}.${sqlText(quote('ord'))} IS NOT NULL) AS ${
          sqlText(quote('changed'))}
      FROM ${sqlText(quote('population'))}
      LEFT JOIN ${sqlText(quote('updated'))} ON ${sqlText(quote('updated'))}.${
        sqlText(quote('ord'))} = ${sqlText(quote('population'))}.${sqlText(quote('ord'))}`
    return fragmentStatement(statement)
  }
  const capacity = KEYED_POPULATION_PARAMETER_LIMIT - commonParameterCount
  if (capacity <= 0) {
    throw new MutationError('validation', `Keyed update for ${target.target} exceeds the parameter budget`)
  }
  const chunks: SqlFragment[][] = []
  let current: SqlFragment[] = []
  let count = 0
  for (const fragment of rowFragments) {
    const values = fragment.values.length
    if (values > capacity) {
      throw new MutationError('validation', `Keyed update row for ${target.target} exceeds the parameter budget`)
    }
    if (current.length > 0 && count + values > capacity) {
      chunks.push(current)
      current = []
      count = 0
    }
    current.push(fragment)
    count += values
  }
  if (current.length > 0) chunks.push(current)
  const transitions: IdentityTransition[] = []
  let offset = 0
  for (const rows of chunks) {
    const populationIdentities = identities.slice(offset, offset + rows.length)
    const population: KeyedPopulation = {
      cte: sqlFragment`${sqlText(quote('population'))}(${
        sqlText(cteColumns.map(column => quote(column)).join(', '))}) AS (VALUES ${
        sqlConcat(rows, ', ')})`,
      join,
      keyColumns: target.keyColumns,
      matches: populationIdentities,
    }
    const statement = buildStatement(rows)
    if (statement.values.length > KEYED_POPULATION_PARAMETER_LIMIT) {
      throw new MutationError('infrastructure', 'Keyed update statement exceeds the parameter budget')
    }
    const result = await execute(sql, statement)
    if (
      requireComplete
      && (
        result.some(row => row.targeted === true && row.changed !== true)
        || (comparisons.length === 0 && result.some(row => row.changed !== true))
      )
    ) {
      throw new MutationError('authorization', failure)
    }
    transitions.push(...keyedTransitions(
      population,
      result,
      target.target,
      failure,
      requireComplete,
    ))
    offset += rows.length
  }
  return transitions
}

/**
 * Delete one keyed population and return explicit before/after correspondence.
 * @param sql - Transaction-scoped SQL client.
 * @param target - Physical table and key metadata.
 * @param identities - Frozen identities.
 * @returns Deleted identity transitions in selected order.
 */
async function deleteKeyedIdentities(
  sql: BunSQL,
  target: KeyedDeleteTarget,
  identities: readonly RecordIdentity[],
): Promise<readonly IdentityTransition[]> {
  if (identities.length === 0) return []
  const returning = target.keyColumns.map(column => `${quote('r')}.${quote(column)}`)
  const transitions: IdentityTransition[] = []
  for (const population of keyedPopulations(target.keyColumns, identities)) {
    const statement = sqlFragment`WITH ${population.cte} DELETE FROM ${
      sqlText(quote(target.table))} AS ${sqlText(quote('r'))} USING ${
      sqlText(quote('population'))} WHERE ${sqlText(population.join)} RETURNING ${
      sqlText(quote('population'))}.${sqlText(quote('ord'))} AS ${
      sqlText(quote('ord'))}, ${sqlText(returning.join(', '))}`
    const rows = await execute(sql, fragmentStatement(statement))
    transitions.push(...keyedTransitions(
      population,
      rows,
      target.target,
      `The resulting ${target.target} state is not authorized for delete`,
      false,
    ))
  }
  return transitions
}

/**
 * Delete one complete MTI chain in parameter-safe statements.
 *
 * The concrete leaf delete runs first so its RLS policy is the authorization
 * boundary. The root and ancestor deletes are restricted to the leaf rows the
 * policy returned; every chunk remains one atomic CTE statement. Deferred
 * foreign keys are checked against the final transaction state.
 * @param sql - Transaction-scoped SQL client.
 * @param leaf - Concrete leaf table.
 * @param ancestry - Intermediate parent tables from leaf toward the root.
 * @param ids - Frozen identities.
 * @returns The leaf identities PostgreSQL allowed to delete.
 */
async function deleteChain(
  sql: BunSQL,
  leaf: string,
  ancestry: readonly string[],
  ids: readonly string[],
): Promise<readonly string[]> {
  if (ids.length === 0) return []
  const deleted: string[] = []
  const parents = ancestry.map((table, index) => (
    `"parent_${index}_deleted" AS (` +
    `DELETE FROM ${quote(table)} WHERE ${quote('id')} IN (SELECT ${quote('id')} FROM "leaf_deleted") ` +
    `RETURNING ${quote('id')})`
  ))
  const identities = ids.map(id => ({ keys: [id], target: leaf }))
  for (const population of keyedPopulations(['id'], identities)) {
    const chain = '"leaf_deleted" AS (' +
      `DELETE FROM ${quote(leaf)} AS ${quote('r')} USING ${quote('population')} ` +
      `WHERE ${population.join} RETURNING ${quote('id')}), ` +
      '"root_deleted" AS (' +
      `DELETE FROM ${quote('Entity')} WHERE ${quote('id')} IN (SELECT ${quote('id')} FROM "leaf_deleted") ` +
      `RETURNING ${quote('id')})` +
      (parents.length === 0 ? '' : `, ${parents.join(', ')}`) +
      ` SELECT ${quote('id')} FROM "leaf_deleted"`
    const statement = sqlFragment`WITH ${population.cte}, ${sqlText(chain)}`
    const rows = await execute(sql, fragmentStatement(statement))
    deleted.push(...rows.map(row => String(row.id)))
  }
  return deleted
}

/**
 * Select relationship composite identities for one filter and optional owner scope.
 * @param options - Canonical definitions and transaction client.
 * @param relationship - Target relationship.
 * @param filter - Existing filter form.
 * @param scope - Optional owning-collection constraint.
 * @param restriction - Optional authored collection predicate.
 * @returns Selected composite identities in stable order.
 */
async function selectRelationshipMatches(
  options: MutationOptions,
  relationship: RelationshipDefinition,
  filter: MutationFilter,
  scope?: ScopeCondition,
  restriction?: MutationFilter,
): Promise<readonly RecordIdentity[]> {
  return await selectTarget(options, relationshipTarget(relationship), filter, scope, restriction)
}

/**
 * Read one persisted relationship record.
 * @param options - Canonical definitions and transaction client.
 * @param target - Resolved relationship target.
 * @param endpoints - Composite endpoint identities.
 * @returns The hydrated record.
 */
async function readRelationshipRecord(
  options: MutationOptions,
  target: RelationshipPersistedTarget,
  endpoints: readonly string[],
): Promise<MutationRecord> {
  const [record] = await readRelationshipSnapshots(
    options,
    target,
    [{ keys: endpoints, target: target.name }],
  )
  if (!record) {
    throw new MutationError(
      'infrastructure',
      `Persisted ${target.name} record was not found`,
    )
  }
  return record
}

/**
 * Read persisted relationship records by composite identity.
 * @param options - Canonical definitions and transaction client.
 * @param target - Resolved relationship target.
 * @param matches - Composite identities.
 * @returns Hydrated records in the submitted order.
 */
async function readRelationshipSnapshots(
  options: MutationOptions,
  target: RelationshipPersistedTarget,
  matches: readonly RecordIdentity[],
): Promise<readonly MutationRecord[]> {
  if (matches.length === 0) return []
  const { sql } = options
  const relationship = target.relationship
  const fields = relationshipRecordFields(relationship)
  const projections = fields.map(field => (
    `${quote('r')}.${quote(field.column)} AS ${quote(field.name)}`
  ))
  const records: MutationRecord[] = []
  for (const population of keyedPopulations(target.keyColumns, matches)) {
    const statement = sqlFragment`WITH ${population.cte} SELECT ${
      sqlText(`${quote('population')}.${quote('ord')} AS ${quote('ord')}`)}, ${
      sqlText(projections.join(', '))} FROM ${sqlText(quote(relationship.name))} AS ${
      sqlText(quote('r'))} JOIN ${sqlText(quote('population'))} ON ${
      sqlText(population.join)} ORDER BY ${sqlText(`${quote('population')}.${quote('ord')}`)}`
    const rows = await execute(sql, fragmentStatement(statement))
    for (const row of rows) {
      const ordinal = Number(row.ord)
      const identity = population.matches[ordinal]
      if (identity === undefined) continue
      const record = hydrateRelationshipRow(relationship, row)
      attachRecordEdit(options, record, identity)
      records.push(record)
    }
  }
  return records
}

/**
 * Hydrate one flat relationship row.
 * @param relationship - Target relationship.
 * @param row - Flat SQL row.
 * @returns The hydrated record.
 */
function hydrateRelationshipRow(
  relationship: RelationshipDefinition,
  row: Record<string, unknown>,
): MutationRecord {
  const values: Record<string, unknown> = {}
  for (const field of relationshipRecordFields(relationship)) {
    values[field.name] = field.field.type === FieldType.Entity
      ? String(row[field.name])
      : row[field.name]
  }
  markRecord(values as MutationRecord, {
    identity: {
      keys: relationship.between.map(endpoint => String(values[endpoint.field])),
      target: relationship.name,
    },
    kind: 'relationship',
  })
  return values as MutationRecord
}

/**
 * Acquire one transaction-scoped advisory lock for a target's upserts.
 *
 * A conservative per-entity lock guarantees that semantically equivalent
 * string and structured filters cannot race each other into duplicate creates.
 * @param sql - Transaction-scoped SQL client.
 * @param target - Target entity or relationship.
 */
async function lockTarget(sql: BunSQL, target: string): Promise<void> {
  await execute(sql, {
    sql: 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
    values: [target],
  })
}

/**
 * Execute one parameterized write and return its rows.
 * @param sql - Transaction-scoped SQL client.
 * @param statement - Write statement.
 * @returns Returned rows.
 */
async function execute(
  sql: BunSQL,
  statement: WriteStatement,
): Promise<Record<string, unknown>[]> {
  try {
    return await sql.unsafe<Record<string, unknown>[]>(statement.sql, [...statement.values])
  } catch (error) {
    throw databaseFailure(error)
  }
}

/**
 * Resolve one exact entity.
 * @param entities - Canonical definitions.
 * @param name - Entity name.
 * @returns The entity definition.
 */
function requireEntity(entities: EntityDefinitions, name: string): EntityDefinition {
  const definition = entities.entity(name)
  if (!definition) throw new MutationError('operation', `Unknown entity "${name}"`)
  return definition
}

/**
 * Resolve one concrete entity.
 * @param entities - Canonical definitions.
 * @param name - Entity name.
 * @returns The concrete entity definition.
 */
function requireConcrete(entities: EntityDefinitions, name: string): EntityDefinition {
  const definition = requireEntity(entities, name)
  if (definition.abstract) {
    throw new MutationError('operation', `Entity "${name}" is abstract and cannot hold rows`)
  }
  return definition
}

/**
 * Resolve one logical field's physical column.
 * @param field - Effective field metadata.
 * @returns The physical column name.
 */
function fieldColumn(field: EffectiveFieldDefinition): string {
  return field.type === FieldType.Entity ? field.column : field.name
}

/**
 * Resolve one previously validated effective field.
 * @param definition - Entity or abstract ancestor.
 * @param name - Logical field name.
 * @returns The effective field.
 */
function findField(definition: EntityDefinition, name: string): EffectiveFieldDefinition {
  const field = definition.effectiveFields.find(candidate => candidate.name === name)
  if (!field) throw new Error(`Unknown validated field "${definition.name}.${name}"`)
  return field
}

/**
 * Materialize one create input exactly once.
 * @param input - One value or finite synchronous iterable.
 * @returns Bounded value array.
 */
function materialize(input: MutationValues | Iterable<MutationValues>): readonly MutationValues[] {
  if (isPlainRecord(input)) return [input]
  if (input instanceof Map) {
    throw new MutationError(
      'operation',
      'Map create inputs are not implicit values; pass map.values()',
    )
  }
  if (
    input === null
    || typeof input !== 'object'
    || typeof (input as Iterable<unknown>)[Symbol.iterator] !== 'function'
  ) {
    throw new MutationError('validation', 'Create values must be an object or finite iterable')
  }
  const values: MutationValues[] = []
  for (const value of input as Iterable<unknown>) {
    if (values.length >= MAX_MUTATION_BATCH) {
      throw new MutationError(
        'validation',
        `Create input exceeds the maximum batch of ${MAX_MUTATION_BATCH} values`,
      )
    }
    if (!isPlainRecord(value)) {
      throw new MutationError('validation', 'Create iterable values must be plain objects', {
        path: `/values/${values.length}`,
      })
    }
    values.push(value)
  }
  return values
}

/**
 * Read one persisted record through the canonical query compiler and hydrator.
 * @param options - Canonical definitions and transaction client.
 * @param options.entities - Canonical entity definitions.
 * @param options.sql - Transaction-scoped SQL client.
 * @param definition - Concrete entity definition.
 * @param id - Canonical identity.
 * @returns The hydrated record.
 * @throws {MutationError} When the persisted row cannot be read.
 */
async function readRecord(
  options: MutationOptions,
  definition: EntityDefinition,
  id: string,
): Promise<MutationRecord> {
  const { entities, sql } = options
  let compiled: ReturnType<typeof compileEntityRecordQuery>
  try {
    compiled = compileEntityRecordQuery(entities, definition, id)
  } catch (error) {
    throw filterFailure(error)
  }
  const rows = await execute(sql, { sql: compiled.sql, values: compiled.values })
  const [row] = rows
  if (!row) {
    throw new MutationError('infrastructure', `Persisted ${definition.name} record was not found`)
  }
  const record = compiled.hydrate(row) as MutationRecord
  return finalizeEntityRecord(options, definition, id, record)
}

/**
 * Attach canonical mutation metadata and navigators to one hydrated entity record.
 * @param options - Canonical definitions and transaction client.
 * @param definition - Concrete entity definition.
 * @param id - Canonical entity identity.
 * @param record - Hydrated canonical record.
 * @returns The same record with mutation capabilities.
 */
function finalizeEntityRecord(
  options: MutationOptions,
  definition: EntityDefinition,
  id: string,
  record: MutationRecord,
): MutationRecord {
  const identity: RecordIdentity = { keys: [id], target: definition.name }
  markRecord(record, { identity, kind: 'entity' })
  attachRecordEdit(options, record, identity)
  return attachCollections(options, definition, record)
}

/**
 * Mark one hydrated record with non-enumerable mutation metadata.
 * @param record - Hydrated record.
 * @param metadata - Record kind and owning name.
 */
function markRecord(record: MutationRecord, metadata: RecordMetadata): void {
  Object.defineProperty(record, RECORD_METADATA, {
    configurable: false,
    enumerable: false,
    value: metadata,
    writable: false,
  })
}

/**
 * Read one record's hidden mutation metadata.
 * @param value - Candidate value.
 * @returns The metadata, when the value is a Graph mutation record.
 */
function recordMetadata(value: unknown): RecordMetadata | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  return (value as Record<symbol, RecordMetadata | undefined>)[RECORD_METADATA]
}

/**
 * Attach identity-relative editing to one hydrated record.
 * @param options - Canonical definitions and transaction client.
 * @param record - Hydrated record.
 * @param identity - Canonical persisted identity.
 */
function attachRecordEdit(
  options: MutationOptions,
  record: MutationRecord,
  identity: RecordIdentity,
): void {
  if (Object.hasOwn(record, 'edit')) return
  Object.defineProperty(record, 'edit', {
    configurable: false,
    enumerable: false,
    value: async (changes: MutationValues) => {
      options.lifecycle.assertActive()
      if (retiredRecords.has(record)) {
        throw new MutationError('operation', 'This removed record can no longer be mutated')
      }
      const target = identityTarget(options.entities, identity)
      let filter: MutationFilter = { id: identity.keys[0] }
      if (target.kind === 'relationship') {
        filter = {
          filters: target.relationship.between.map((endpoint, index) => ({
            field: endpoint.field,
            operator: Operator.Comparison.Equal,
            value: identity.keys[index],
          })),
          operator: Operator.Logical.And,
        }
      }
      return editTarget(options, target, filter, changes)
    },
  })
}

/**
 * Retire one removed record handle.
 * @param record - Removed record snapshot.
 */
function retireRecord(record: MutationRecord): void {
  retiredRecords.add(record)
}

/**
 * Attach one record's declared collection navigators.
 * @param options - Canonical definitions and transaction client.
 * @param definition - Concrete entity definition.
 * @param record - Hydrated record.
 * @returns The same record with non-enumerable collection targets.
 */
function attachCollections(
  options: MutationOptions,
  definition: EntityDefinition,
  record: MutationRecord,
): MutationRecord {
  for (const collection of definition.collections) {
    if (Object.hasOwn(record, collection.name)) continue
    const target = collectionTarget(options, definition, record, collection)
    Object.defineProperty(record, collection.name, {
      configurable: false,
      enumerable: false,
      get: () => target,
    })
  }
  return record
}

/**
 * Build one collection mutation navigator.
 * @param options - Canonical definitions and transaction client.
 * @param owner - Concrete owner definition.
 * @param record - Hydrated owner record.
 * @param collection - Collection navigation.
 * @returns The collection target.
 */
function collectionTarget(
  options: MutationOptions,
  owner: EntityDefinition,
  record: MutationRecord,
  collection: DerivedCollectionDefinition,
): CollectionMutationTarget {
  const ownerId = record.id
  if (typeof ownerId !== 'string') {
    throw new MutationError('infrastructure', `Collection owner ${owner.name} has no identity`)
  }
  const target = (): CollectionMutationTarget => {
    options.lifecycle.assertActive()
    return {
      add: (...values) => addToCollection(options, owner, ownerId, collection, values),
      clear: () => clearCollection(options, owner, ownerId, collection),
      edit: (filter, changes) => editCollection(
        options,
        owner,
        ownerId,
        collection,
        filter,
        changes,
      ),
      remove: (...values) => removeFromCollection(
        options,
        owner,
        ownerId,
        collection,
        values,
      ),
    }
  }
  return {
    add: async (...values) => target().add(...values),
    clear: async () => target().clear(),
    edit: async (filter, changes) => target().edit(filter, changes),
    remove: async (...values) => target().remove(...values),
  }
}

/**
 * Add one or more values or persisted records to a collection.
 * @param options - Canonical definitions and transaction client.
 * @param owner - Owning entity.
 * @param ownerId - Owning identity.
 * @param collection - Collection navigation.
 * @param values - Creation values or persisted records.
 * @returns The collection mutation envelope.
 */
async function addToCollection(
  options: MutationOptions,
  owner: EntityDefinition,
  ownerId: string,
  collection: DerivedCollectionDefinition,
  values: readonly unknown[],
): Promise<CollectionMutationResult> {
  if (values.length === 0) return collectionResult(options, owner, ownerId, collection, [])
  return mutationSavepoint(options, async () => {
    const items = collection.kind === 'inverse'
      ? await addReferences(options, collection, ownerId, values)
      : await addRelationships(options, collection, ownerId, values)
    return collectionResult(options, owner, ownerId, collection, items)
  })
}

/** Prepared add-to-collection descriptor in submitted value order. */
type AddReferenceDescriptor =
  | { readonly id: string, readonly index: number, readonly kind: 'edit' }
  | { readonly index: number, readonly kind: 'create', readonly record: PreparedRecord }

/**
 * Add multiple reference-backed children through bounded populations.
 * @param options - Canonical definitions and transaction client.
 * @param collection - Resolved collection navigation.
 * @param ownerId - Owning identity.
 * @param values - Submitted values or persisted records.
 * @returns Affected entity records in submitted order.
 */
async function addReferences(
  options: MutationOptions,
  collection: DerivedCollectionDefinition,
  ownerId: string,
  values: readonly unknown[],
): Promise<readonly MutationRecord[]> {
  if (collection.kind !== 'inverse') {
    throw new MutationError('operation', 'Reference-backed collection is unresolved')
  }
  const reference = collection.reference
  const target = requireEntity(options.entities, collection.target)
  const descriptors: AddReferenceDescriptor[] = []
  for (const [index, value] of values.entries()) {
    const existing = resolveEntityIdentity(value, options.entities, target.name, true)
    const loose = resolveEntityIdentity(value, options.entities, target.name, false)
    const provenance = typeof value === 'object' && value !== null && !Array.isArray(value)
      && (recordMetadata(value) !== undefined || typeof (value as Record<string, unknown>).entity === 'string')
    if (provenance && loose === undefined) {
      throw new MutationError(
        'validation',
        `Collection value must be compatible with ${target.name}`,
      )
    }
    if (existing !== undefined) {
      descriptors.push({ id: existing.id, index, kind: 'edit' })
      continue
    }
    if (!isPlainRecord(value)) {
      throw new MutationError('validation', 'Collection values must be plain objects or records')
    }
    const concrete = requireConcrete(options.entities, target.name)
    const base = values.length === 1 ? '/values' : `/values/${index}`
    const record = prepareTargetCreate(options.entities, entityTarget(concrete), {
      ...value,
      [reference.name]: ownerId,
    }, base)
    descriptors.push({ index, kind: 'create', record })
  }
  const items: (MutationRecord | undefined)[] = descriptors.map(() => undefined)
  const edits = descriptors.filter((descriptor): descriptor is Extract<AddReferenceDescriptor, { kind: 'edit' }> => (
    descriptor.kind === 'edit'
  ))
  if (edits.length > 0) {
    const uniqueIds = [...new Set(edits.map(descriptor => descriptor.id))]
    let filter: Filter
    if (uniqueIds.length === 1) {
      filter = { field: 'id', operator: Operator.Comparison.Equal, value: uniqueIds[0] }
    } else {
      filter = {
        filters: uniqueIds.map(id => ({
          field: 'id',
          operator: Operator.Comparison.Equal,
          value: id,
        })),
        operator: Operator.Logical.Or,
      }
    }
    const edited = await editTarget(
      options,
      entityTarget(target),
      filter,
      { [reference.name]: ownerId },
      undefined,
      true,
    )
    const records = edited.records ?? []
    if (records.length !== uniqueIds.length) {
      throw new MutationError(
        'authorization',
        `The existing ${target.name} is not authorized for collection association`,
      )
    }
    const byId = new Map<string, MutationRecord>()
    for (const record of records) {
      if (typeof record.id === 'string') byId.set(record.id, record)
    }
    for (const descriptor of edits) {
      const record = byId.get(descriptor.id)
      if (record === undefined) {
        throw new MutationError(
          'authorization',
          `The existing ${target.name} is not authorized for collection association`,
        )
      }
      items[descriptor.index] = record
    }
  }
  const creates = descriptors.filter((
    descriptor,
  ): descriptor is Extract<AddReferenceDescriptor, { kind: 'create' }> => (
    descriptor.kind === 'create'
  ))
  if (creates.length > 0) {
    const concrete = requireConcrete(options.entities, target.name)
    const prepared = creates.map(descriptor => descriptor.record)
    await insertTarget(options, entityTarget(concrete), prepared)
    const hydrated = await snapshotTarget(options, prepared.map(record => record.identity))
    for (const [offset, descriptor] of creates.entries()) {
      const record = hydrated[offset]
      if (record === undefined) {
        throw new MutationError('infrastructure', 'Collection created record was not materialized')
      }
      items[descriptor.index] = record
      recordSubject(options.sql, descriptor.record.identity)
    }
  }
  return items.filter((item): item is MutationRecord => item !== undefined)
}

/**
 * Prepare one relationship-backed collection addition input.
 * @param options - Canonical definitions and transaction client.
 * @param collection - Resolved collection navigation.
 * @param ownerId - Owning identity.
 * @param value - Submitted relationship value or persisted remote record.
 * @returns The prepared creation input.
 */
function relationshipAdditionInput(
  options: MutationOptions,
  collection: DerivedCollectionDefinition,
  ownerId: string,
  value: unknown,
): Record<string, unknown> {
  if (collection.kind === 'inverse') {
    throw new MutationError('operation', 'Relationship-backed collection is unresolved')
  }
  const persistence = collection.persistence
  if (persistence.kind === 'reference') {
    throw new MutationError('operation', 'Relationship-backed collection has reference persistence')
  }
  const relationship = collection.relationship
  const remote = persistence.remote
  let relationshipValues: Record<string, unknown> = {}
  let remoteId: string | undefined
  const relationshipRecord = resolveRelationshipIdentity(value, relationship, true)
  const remoteRecord = remote === undefined
    ? undefined
    : resolveEntityIdentity(value, options.entities, remote.target, true)
  const provenance = typeof value === 'object' && value !== null && !Array.isArray(value)
    && (recordMetadata(value) !== undefined || typeof (value as Record<string, unknown>).entity === 'string')
  if (relationshipRecord !== undefined) {
    relationshipValues = { ...(value as Record<string, unknown>) }
  } else if (remoteRecord !== undefined) {
    remoteId = remoteRecord.id
  } else if (provenance) {
    throw new MutationError('validation', 'Collection value is not a compatible persisted record')
  } else if (isPlainRecord(value)) {
    relationshipValues = { ...value }
  } else {
    throw new MutationError('validation', 'Collection values must be plain objects or records')
  }
  if (remote !== undefined && remoteId === undefined) {
    const explicit = relationshipValues[remote.field]
    if (explicit !== undefined) {
      remoteId = referenceIdentity(options.entities, remote.target, explicit)
      relationshipValues = omitKey(relationshipValues, remote.field)
    }
  }
  if (remote !== undefined && remoteId === undefined) {
    throw new MutationError(
      'validation',
      `Collection value must identify ${remote.field}`,
    )
  }
  return {
    ...relationshipValues,
    [persistence.ownerField]: ownerId,
    ...(remote === undefined || remoteId === undefined ? {} : { [remote.field]: remoteId }),
  }
}

/**
 * Add multiple relationship edges through one populated insert and snapshot.
 * @param options - Canonical definitions and transaction client.
 * @param collection - Resolved collection navigation.
 * @param ownerId - Owning identity.
 * @param values - Submitted relationship values or persisted remote records.
 * @returns Affected relationship records in submitted order.
 */
async function addRelationships(
  options: MutationOptions,
  collection: DerivedCollectionDefinition,
  ownerId: string,
  values: readonly unknown[],
): Promise<readonly MutationRecord[]> {
  if (collection.kind === 'inverse') {
    throw new MutationError('operation', 'Relationship-backed collection is unresolved')
  }
  const persistence = collection.persistence
  if (persistence.kind === 'reference') {
    throw new MutationError('operation', 'Relationship-backed collection has reference persistence')
  }
  const relationship = collection.relationship
  const target = relationshipTarget(relationship)
  const prepared = values.map((value, index) => (
    prepareTargetCreate(
      options.entities,
      target,
      relationshipAdditionInput(options, collection, ownerId, value),
      values.length === 1 ? '/values' : `/values/${index}`,
    )
  ))
  await insertTarget(options, target, prepared)
  if (persistence.restriction !== undefined) {
    const matches = await selectRelationshipMatches(
      options,
      relationship,
      persistence.restriction,
      { column: `${persistence.ownerField}.id`, value: ownerId },
    )
    const allowed = new Set(matches.map(identityKey))
    for (const item of prepared) {
      if (!allowed.has(identityKey(item.identity))) {
        throw new MutationError(
          'operation',
          'Collection value does not satisfy the authored collection predicate',
        )
      }
    }
  }
  const records = await snapshotTarget(options, prepared.map(item => item.identity))
  for (const item of prepared) recordSubject(options.sql, item.identity)
  return records
}

/**
 * Remove one or more records from a collection.
 * @param options - Canonical definitions and transaction client.
 * @param owner - Owning entity.
 * @param ownerId - Owning identity.
 * @param collection - Collection navigation.
 * @param values - Persisted records or identities.
 * @returns The collection mutation envelope.
 */
async function removeFromCollection(
  options: MutationOptions,
  owner: EntityDefinition,
  ownerId: string,
  collection: DerivedCollectionDefinition,
  values: readonly unknown[],
): Promise<CollectionMutationResult> {
  if (values.length === 0) return collectionResult(options, owner, ownerId, collection, [])
  return mutationSavepoint(options, async () => {
    const items = collection.kind === 'inverse'
      ? await removeReferences(options, collection, ownerId, values)
      : await removeRelationships(options, collection, ownerId, values)
    return collectionResult(options, owner, ownerId, collection, items)
  })
}

/**
 * Remove multiple reference associations without deleting their entities.
 * @param options - Canonical definitions and transaction client.
 * @param collection - Resolved collection navigation.
 * @param ownerId - Owning identity.
 * @param values - Persisted records or identities.
 * @returns Pre-removal snapshots in submitted order.
 */
async function removeReferences(
  options: MutationOptions,
  collection: DerivedCollectionDefinition,
  ownerId: string,
  values: readonly unknown[],
): Promise<readonly MutationRecord[]> {
  if (collection.kind !== 'inverse') {
    throw new MutationError('operation', 'Reference-backed collection is unresolved')
  }
  const reference = collection.reference
  const target = requireEntity(options.entities, collection.target)
  const ids = values.map(value => {
    const id = resolveEntityIdentity(value, options.entities, target.name, false)?.id
    if (id === undefined) {
      throw new MutationError('validation', 'Collection removal requires a persisted record or identity')
    }
    return id
  })
  const uniqueIds = [...new Set(ids)]
  let filter: Filter
  if (uniqueIds.length === 1) {
    filter = { field: 'id', operator: Operator.Comparison.Equal, value: uniqueIds[0] }
  } else {
    filter = {
      filters: uniqueIds.map(id => ({
        field: 'id',
        operator: Operator.Comparison.Equal,
        value: id,
      })),
      operator: Operator.Logical.Or,
    }
  }
  const edited = await editTarget(
    options,
    entityTarget(target),
    filter,
    { [reference.name]: null },
    { column: reference.column, value: ownerId },
    true,
    true,
  )
  const byId = new Map<string, MutationRecord>()
  for (const record of edited.records ?? []) {
    if (typeof record.id === 'string') byId.set(record.id, record)
  }
  const items: MutationRecord[] = []
  for (const id of ids) {
    const record = byId.get(id)
    if (record === undefined) continue
    byId.delete(id)
    items.push(record)
  }
  return items
}

/** One relationship-removal selector in submitted value order. */
interface RemoveRelationshipDescriptor {
  readonly filter: Filter,
  readonly matches: (record: MutationRecord) => boolean,
}

/**
 * Remove relationship edges for multiple records, identities, or remote targets.
 * @param options - Canonical definitions and transaction client.
 * @param collection - Resolved collection navigation.
 * @param ownerId - Owning identity.
 * @param values - Persisted records, relationship records, or identities.
 * @returns Removed relationship snapshots ordered by submitted values.
 */
async function removeRelationships(
  options: MutationOptions,
  collection: DerivedCollectionDefinition,
  ownerId: string,
  values: readonly unknown[],
): Promise<readonly MutationRecord[]> {
  if (collection.kind === 'inverse') {
    throw new MutationError('operation', 'Relationship-backed collection is unresolved')
  }
  const persistence = collection.persistence
  if (persistence.kind === 'reference') {
    throw new MutationError('operation', 'Relationship-backed collection has reference persistence')
  }
  const relationship = collection.relationship
  const remote = persistence.remote
  const descriptors: RemoveRelationshipDescriptor[] = values.map(value => {
    const relationshipIdentity = resolveRelationshipIdentity(value, relationship)
    if (relationshipIdentity !== undefined) {
      const endpoints = relationshipIdentity.keys
      return {
        filter: {
          filters: relationship.between.map((endpoint, index) => ({
            field: endpoint.field,
            operator: Operator.Comparison.Equal,
            value: endpoints[index],
          })),
          operator: Operator.Logical.And,
        },
        matches: record => relationship.between.every((endpoint, index) => (
          String(record[endpoint.field]) === endpoints[index]
        )),
      }
    }
    if (remote === undefined) {
      throw new MutationError(
        'validation',
        'Collection removal requires a persisted relationship or identity tuple',
      )
    }
    const id = resolveEntityIdentity(value, options.entities, remote.target, false)?.id
    if (id === undefined) {
      throw new MutationError('validation', 'Collection removal requires a persisted record or identity')
    }
    return {
      filter: {
        field: remote.field,
        operator: Operator.Comparison.Equal,
        value: id,
      },
      matches: record => String(record[remote.field]) === id,
    }
  })
  let filter: Filter
  if (descriptors.length === 1) {
    filter = (descriptors[0] as RemoveRelationshipDescriptor).filter
  } else {
    filter = {
      filters: descriptors.map(descriptor => descriptor.filter),
      operator: Operator.Logical.Or,
    }
  }
  const removed = await removeTarget(
    options,
    relationshipTarget(relationship),
    filter,
    { column: `${persistence.ownerField}.id`, value: ownerId },
    true,
    persistence.restriction,
  )
  const available = [...(removed.records ?? [])]
  const used = new Set<number>()
  const items: MutationRecord[] = []
  for (const descriptor of descriptors) {
    for (const [index, record] of available.entries()) {
      if (used.has(index) || !descriptor.matches(record)) continue
      used.add(index)
      items.push(record)
    }
  }
  for (const [index, record] of available.entries()) {
    if (!used.has(index)) items.push(record)
  }
  return items
}

/**
 * Clear every association in one collection within the actor's mutation population.
 * @param options - Canonical definitions and transaction client.
 * @param owner - Owning entity.
 * @param ownerId - Owning identity.
 * @param collection - Collection navigation.
 * @returns The collection mutation envelope.
 */
async function clearCollection(
  options: MutationOptions,
  owner: EntityDefinition,
  ownerId: string,
  collection: DerivedCollectionDefinition,
): Promise<CollectionMutationResult> {
  return mutationSavepoint(options, async () => {
    const items: MutationRecord[] = []
    if (collection.kind === 'inverse') {
      const reference = collection.reference
      const target = requireEntity(options.entities, collection.target)
      const edited = await editTarget(
        options,
        entityTarget(target),
        {},
        { [reference.name]: null },
        { column: reference.column, value: ownerId },
        true,
        true,
      )
      items.push(...(edited.records ?? []))
    } else {
      const persistence = collection.persistence
      if (persistence.kind === 'reference') {
        throw new MutationError('operation', 'Relationship-backed collection has reference persistence')
      }
      const removed = await removeTarget(
        options,
        relationshipTarget(collection.relationship),
        {},
        { column: `${persistence.ownerField}.id`, value: ownerId },
        true,
        persistence.restriction,
      )
      items.push(...(removed.records ?? []))
    }
    return collectionResult(options, owner, ownerId, collection, items)
  })
}

/**
 * Edit records through one collection's owning scope.
 * @param options - Canonical definitions and transaction client.
 * @param owner - Owning entity.
 * @param ownerId - Owning identity.
 * @param collection - Collection navigation.
 * @param filter - Existing filter form.
 * @param changes - Field values to patch.
 * @returns The collection mutation envelope.
 */
async function editCollection(
  options: MutationOptions,
  owner: EntityDefinition,
  ownerId: string,
  collection: DerivedCollectionDefinition,
  filter: MutationFilter,
  changes: MutationValues,
): Promise<CollectionMutationResult> {
  const items: MutationRecord[] = []
  if (collection.kind === 'inverse') {
    const reference = collection.reference
    const target = requireEntity(options.entities, collection.target)
    const edited = await editTarget(
      options,
      entityTarget(target),
      filter,
      changes,
      { column: reference.column, value: ownerId },
      true,
    )
    items.push(...(edited.records ?? []))
  } else {
    const persistence = collection.persistence
    if (persistence.kind === 'reference') {
      throw new MutationError('operation', 'Relationship-backed collection has reference persistence')
    }
    const edited = await editTarget(
      options,
      relationshipTarget(collection.relationship),
      filter,
      changes,
      { column: `${persistence.ownerField}.id`, value: ownerId },
      true,
      false,
      persistence.restriction,
    )
    items.push(...(edited.records ?? []))
  }
  return collectionResult(options, owner, ownerId, collection, items)
}

/**
 * Build a collection mutation envelope with authoritative totals.
 * @param options - Canonical definitions and transaction client.
 * @param owner - Owning entity.
 * @param ownerId - Owning identity.
 * @param collection - Collection navigation.
 * @param items - Actual affected records.
 * @returns The collection envelope.
 */
async function collectionResult(
  options: MutationOptions,
  owner: EntityDefinition,
  ownerId: string,
  collection: DerivedCollectionDefinition,
  items: readonly MutationRecord[],
): Promise<CollectionMutationResult> {
  const total = await collectionTotal(options, owner, ownerId, collection)
  return { $matched: items.length, $total: total, items }
}

/**
 * Read one collection's authorized total through the canonical query compiler.
 * @param options - Canonical definitions and transaction client.
 * @param owner - Owning entity.
 * @param ownerId - Owning identity.
 * @param collection - Collection navigation.
 * @returns The resulting collection population.
 */
async function collectionTotal(
  options: MutationOptions,
  owner: EntityDefinition,
  ownerId: string,
  collection: DerivedCollectionDefinition,
): Promise<number> {
  const { entities, sql } = options
  const fields = [collection.name]
  const compiled = compilePolymorphicQuery(entities, owner, {
    fields,
    limit: 1,
    where: { id: ownerId },
  })
  const rows = await execute(sql, { sql: compiled.sql, values: compiled.values })
  const [row] = rows
  const envelope = row === undefined
    ? undefined
    : compiled.hydrate(row)[collection.name] as { readonly $total?: number } | undefined
  return envelope?.$total ?? 0
}

/** One entity identity resolved from an identity value or persisted record. */
interface ResolvedEntityIdentity {
  /** Concrete entity name, when the input carried record provenance. */
  readonly entity?: string,
  /** Referenced entity identity. */
  readonly id: string,
}

/**
 * Resolve an entity identity or compatible persisted record.
 * @param value - Identity string or record.
 * @param entities - Canonical definitions.
 * @param target - Expected target entity, when known.
 * @param requireRecord - Whether object inputs must carry compatible record provenance.
 * @returns The resolved identity, or undefined when incompatible.
 */
function resolveEntityIdentity(
  value: unknown,
  entities: EntityDefinitions,
  target?: string,
  requireRecord = false,
): ResolvedEntityIdentity | undefined {
  if (typeof value === 'string') {
    return value.length === 0 ? undefined : { id: value }
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  if (typeof record.id !== 'string' || record.id.length === 0) return undefined
  const metadata = recordMetadata(value)
  if (metadata?.kind === 'relationship') return undefined
  const entity = typeof record.entity === 'string'
    ? record.entity
    : metadata?.kind === 'entity' ? metadata.identity.target : undefined
  if (entity === undefined) {
    if (requireRecord) return undefined
    return { id: record.id }
  }
  if (!entities.entity(entity)) return undefined
  if (target !== undefined && target !== 'Entity' && !entities.isA(entity, target)) return undefined
  return { entity, id: record.id }
}

/**
 * Resolve one persisted relationship record or endpoint identity tuple.
 * @param value - Candidate value.
 * @param relationship - Target relationship.
 * @param requireRecord - Whether metadata must identify the relationship record.
 * @returns The canonical relationship identity, when present.
 */
function resolveRelationshipIdentity(
  value: unknown,
  relationship: RelationshipDefinition,
  requireRecord = false,
): RecordIdentity | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const metadata = recordMetadata(value)
  if (metadata !== undefined && (metadata.kind !== 'relationship' || metadata.identity.target !== relationship.name)) {
    return undefined
  }
  if (requireRecord && metadata?.kind !== 'relationship') return undefined
  const record = value as Record<string, unknown>
  const keys: string[] = []
  for (const endpoint of relationship.between) {
    const identity = record[endpoint.field]
    if (typeof identity !== 'string') return undefined
    keys.push(identity)
  }
  return { keys, target: relationship.name }
}

/**
 * Resolve a reference value from an identity or compatible persisted record.
 * @param entities - Canonical definitions.
 * @param target - Referenced entity or `Entity`.
 * @param value - Submitted reference value.
 * @returns The identity, or undefined when incompatible.
 */
function referenceIdentity(
  entities: EntityDefinitions,
  target: string,
  value: unknown,
): string | undefined {
  return resolveEntityIdentity(value, entities, target, true)?.id
}

/**
 * Normalize a JSON-compatible mutation value.
 *
 * /**
 * Group selected identities by concrete leaf entity.
 * @param matches - Frozen identities.
 * @returns Identities grouped by leaf.
 */
function groupByIdentity(
  matches: readonly RecordIdentity[],
): ReadonlyMap<string, readonly RecordIdentity[]> {
  const groups = new Map<string, RecordIdentity[]>()
  for (const match of matches) {
    const group = groups.get(match.target) ?? []
    group.push(match)
    groups.set(match.target, group)
  }
  return groups
}

/**
 * Convert a predicate/filter failure into the stable filter category.
 * @param error - Compiler failure.
 * @returns The stable mutation error.
 */
function filterFailure(error: unknown): MutationError {
  if (error instanceof MutationError) return error
  const message = error instanceof Error ? error.message : String(error)
  return new MutationError('filter', `Invalid mutation filter: ${message}`, { cause: error })
}

/**
 * Convert a PostgreSQL failure into a stable mutation category.
 * @param error - Database failure.
 * @returns The stable mutation error.
 */
function databaseFailure(error: unknown): MutationError {
  if (error instanceof MutationError) return error
  const message = error instanceof Error ? error.message : String(error)
  const errno = typeof error === 'object' && error !== null
    ? (error as { errno?: unknown }).errno
    : undefined
  if (errno === '42501') return new MutationError('authorization', message, { cause: error })
  if (errno === '23505' || errno === '23503' || errno === '23514') {
    return new MutationError('constraint', message, { cause: error })
  }
  if (
    errno === '23502'
    || errno === '22001'
    || errno === '22P02'
    || errno === '22007'
    || errno === '22008'
  ) {
    return new MutationError('validation', message, { cause: error })
  }
  return new MutationError('infrastructure', message, { cause: error })
}

/**
 * Normalize a JSON-compatible mutation value.
 * @param value - Candidate value.
 * @param seen - Cycle detector.
 * @returns A JSON-compatible clone.
 */
function normalizeJSON(value: unknown, seen = new Set<object>()): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('JSON numbers must be finite')
    if (Number.isInteger(value) && !Number.isSafeInteger(value)) {
      throw new Error('JSON integers exceed the safe integer range')
    }
    return value
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) throw new Error('JSON values cannot be cyclic')
    seen.add(value)
    const normalized = value.map(item => normalizeJSON(item, seen))
    seen.delete(value)
    return normalized
  }
  if (typeof value !== 'object') throw new Error('JSON values must be JSON-compatible')
  if (seen.has(value)) throw new Error('JSON values cannot be cyclic')
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) {
    throw new Error('JSON values must contain only plain objects')
  }
  seen.add(value)
  const normalized = Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, normalizeJSON(entry, seen)]),
  )
  seen.delete(value)
  return normalized
}

/**
 * Copy one record without a computed key.
 * @param record - Source record.
 * @param key - Key to omit.
 * @returns A shallow copy without the key.
 */
function omitKey(record: Readonly<Record<string, unknown>>, key: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([name]) => name !== key))
}

/**
 * Whether a value is a plain object.
 * @param value - Candidate value.
 * @returns Whether it is a non-array plain object.
 */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/**
 * Whether a string is a valid calendar date.
 * @param value - Candidate date.
 * @returns Whether it is an ISO calendar date.
 */
function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

/**
 * Escape one JSON Pointer segment.
 * @param value - Raw segment.
 * @returns Escaped segment.
 */
function pointer(value: string): string {
  return value.replaceAll('~', '~0').replaceAll('/', '~1')
}

/**
 * Quote one PostgreSQL identifier.
 * @param identifier - Identifier text.
 * @returns The quoted identifier.
 */
function quote(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`
}
