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
interface RecordIdentity {
  /** Ordered key values: one entity id, or relationship endpoint identities. */
  readonly keys: readonly string[],
  /** Concrete entity or relationship name. */
  readonly target: string,
}

/** One explicit before/after identity correspondence for a keyed write. */
interface IdentityTransition {
  /** Persisted identity returned by PostgreSQL. */
  readonly after: RecordIdentity,
  /** Selected identity supplied to the write. */
  readonly before: RecordIdentity,
  /** Whether the persisted row actually changed. */
  readonly changed: boolean,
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
    edit: (target, filter, changes) => edit(options, target, filter, changes),
    upsert: (target, filter, values) => upsert(options, target, filter, values),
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
    for (const subject of states.values()) {
      if (subject.state === 'deleted') continue
      await validateSubject(sql, constraints, subject.identity.keys)
    }
  }
}

/**
 * Validate one surviving subject against every applicable validator.
 * @param sql - Native transaction client.
 * @param constraints - Validation constraints for the subject owner.
 * @param args - Validator arguments.
 * @throws {MutationError} When one validator is missing or returns false.
 */
async function validateSubject(
  sql: BunSQL,
  constraints: ReturnType<EntityDefinitions['validationConstraints']>,
  args: readonly string[],
): Promise<void> {
  for (const constraint of constraints) {
    if (!constraint.validator) {
      throw new MutationError(
        'infrastructure',
        `Validation constraint "${constraint.name}" has no Graph-managed validator`,
      )
    }
    const placeholders = args.map((_value, index) => `$${index + 1}`)
    const [result] = await execute(sql, {
      sql: `SELECT ${constraint.validator}(${placeholders.join(', ')}) AS "valid"`,
      values: args,
    })
    if (result?.valid !== true) {
      throw new MutationError(
        'constraint',
        `Validation constraint "${constraint.name}" on "${constraint.owner}" failed`,
      )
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
  const result = await options.sql.savepoint(async (): Promise<
    CreateResult | { readonly item: PreparedRecord, readonly record: MutationRecord }
  > => {
    for (const item of prepared) await insertTarget(options, target, item)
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
  const outcome = await options.sql.savepoint(async (): Promise<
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
    const mutable = await authorizeTarget(options, target, matches)
    const before = collect && snapshotBefore ? await snapshotTarget(options, mutable) : []
    const applied = await applyTarget(options, target, mutable, normalized)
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
  const outcome = await options.sql.savepoint(async () => {
    const snapshots = collect ? await snapshotTarget(options, matches) : []
    const deleted = await deleteTarget(options, target, matches, deleteOptions)
    return { deleted, snapshots }
  })
  for (const transition of outcome.deleted) {
    recordSubject(
      options.sql,
      transition.before,
      transition.retained === true ? 'written' : 'deleted',
    )
  }
  if (!collect) return { deleted: outcome.deleted.length }
  const snapshotByKey = new Map(matches.map((match, index) => (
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
  const outcome = await options.sql.savepoint(async (): Promise<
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
    const applied = await applyTarget(options, target, mutable, changes)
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
  const result = await options.sql.savepoint(async () => {
    const prepared = prepareTargetCreate(options.entities, target, values, '/values')
    await insertTarget(options, target, prepared)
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

/**
 * Insert one relationship record.
 * @param sql - Transaction-scoped SQL client.
 * @param relationship - Target relationship.
 * @param values - Prepared values.
 */
async function insertRelationship(
  sql: BunSQL,
  relationship: RelationshipDefinition,
  values: MutationValues,
): Promise<void> {
  const view = relationshipView(relationship)
  const columns: WriteColumn[] = []
  for (const [name, value] of Object.entries(values)) {
    const field = findField(view, name)
    columns.push({
      column: fieldColumn(field),
      field,
      value,
    })
  }
  columns.push(
    { column: 'createdAt', expression: auditTimestamp() },
    { column: 'createdBy.id', expression: auditActor() },
    { column: 'lastUpdatedAt', expression: auditTimestamp() },
    { column: 'lastUpdatedBy.id', expression: auditActor() },
  )
  await execute(sql, insertStatement(relationship.name, columns))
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
  if (target.kind === 'relationship') {
    return selectRelationshipMatches(options, target.relationship, filter, scope, restriction)
  }
  return selectMatches(options, target.definition, filter, scope)
}

/**
 * Insert one prepared entity or relationship record.
 * @param options - Canonical definitions and transaction client.
 * @param target - Persisted target.
 * @param prepared - Prepared record.
 */
async function insertTarget(
  options: MutationOptions,
  target: PersistedTarget,
  prepared: PreparedRecord,
): Promise<void> {
  if (target.kind === 'relationship') {
    await insertRelationship(options.sql, target.relationship, prepared.values)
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
  const [first] = matches
  if (first === undefined) return []
  const target = identityTarget(options.entities, first)
  if (
    target.kind === 'relationship'
    && matches.length > 0
    && matches.every(match => match.target === first.target)
  ) {
    return readRelationshipSnapshots(options, target, matches)
  }
  const records: MutationRecord[] = []
  for (const match of matches) records.push(await readTarget(options, match))
  return records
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

/**
 * Apply normalized changes to one target and return resulting identities.
 * @param options - Canonical definitions and transaction client.
 * @param target - Persisted target.
 * @param matches - Mutable identities.
 * @param changes - Normalized field patches.
 * @param intrinsic - Internal assignments outside caller input.
 * @returns Written identities in selected order.
 */
async function applyTarget(
  options: MutationOptions,
  target: PersistedTarget,
  matches: readonly RecordIdentity[],
  changes: ReadonlyMap<string, unknown>,
  intrinsic: readonly WriteColumn[] = [],
): Promise<AppliedTarget> {
  if (matches.length === 0) return { changed: [], transitions: [] }
  const changed = new Map<string, RecordIdentity>()
  const audited = new Set<string>()
  const logical = new Map<string, IdentityTransition>()
  if (target.kind === 'entity') {
    for (const match of matches) {
      logical.set(identityKey(match), {
        after: match,
        before: match,
        changed: false,
      })
    }
  }
  const apply = async (
    table: string,
    writtenTarget: string,
    identities: readonly RecordIdentity[],
    columns: readonly WriteColumn[],
    rootAudit = false,
  ): Promise<readonly IdentityTransition[]> => {
    if (columns.length === 0) return []
    const written = await writeKeyedIdentities(options.sql, {
      definition: target.definition,
      keyColumns: target.kind === 'relationship' ? target.keyColumns : ['id'],
      table,
      target: writtenTarget,
    }, identities, columns)
    for (const transition of written) {
      const key = identityKey(transition.after)
      if (transition.changed) {
        changed.set(key, transition.after)
        if (rootAudit) audited.add(key)
      }
      if (target.kind === 'entity') {
        const current = logical.get(key)
        if (current !== undefined) {
          logical.set(key, {
            after: transition.after,
            before: current.before,
            changed: current.changed || transition.changed,
          })
        }
      }
    }
    return written
  }
  if (target.kind === 'relationship') {
    const columns = fieldWrites(target.definition, changes)
    if (columns.length > 0) columns.push(...auditWrites())
    return {
      changed: [...changed.values()],
      transitions: await apply(
        target.relationship.name,
        target.relationship.name,
        matches,
        columns,
      ),
    }
  }
  const byOwner = new Map<string, Map<string, unknown>>()
  for (const [name, value] of changes) {
    const field = findField(target.definition, name)
    const ownerChanges = byOwner.get(field.owner) ?? new Map<string, unknown>()
    ownerChanges.set(name, value)
    byOwner.set(field.owner, ownerChanges)
  }
  for (const [owner, ownerChanges] of byOwner) {
    const columns = fieldWrites(target.definition, ownerChanges)
    if (owner === 'Entity' && columns.length > 0) columns.push(...auditWrites())
    for (const [leaf, identities] of groupByIdentity(matches)) {
      await apply(owner, leaf, identities, columns, owner === 'Entity')
    }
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
    const rootAudit = await writeKeyedIdentities(options.sql, {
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
  const logicalTransitions = matches.map(match => {
    const transition = logical.get(identityKey(match))
    if (transition === undefined) {
      throw new MutationError('infrastructure', 'Edit transition was not materialized')
    }
    return transition
  })
  return { changed: [...changed.values()], transitions: logicalTransitions }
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
        const applied = await applyTarget(options, userTarget, identities, new Map(), [{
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
 * Insert one entity and its complete MTI chain.
 * @param entities - Canonical definitions.
 * @param sql - Transaction-scoped SQL client.
 * @param definition - Concrete target entity.
 * @param item - Prepared create value.
 */
async function insertEntity(
  entities: EntityDefinitions,
  sql: BunSQL,
  definition: EntityDefinition,
  item: PreparedRecord,
): Promise<void> {
  const id = item.identity.keys[0] as string
  await execute(sql, insertStatement('Entity', [
    { column: 'id', value: id },
    { column: 'name', value: item.values.name },
    { column: 'entity', value: definition.name },
    { column: 'createdAt', expression: auditTimestamp() },
    { column: 'createdBy.id', expression: auditActor() },
    { column: 'lastUpdatedAt', expression: auditTimestamp() },
    { column: 'lastUpdatedBy.id', expression: auditActor() },
  ]))
  const ancestry = entities.ancestry(definition.name)
    .filter(table => table !== 'Entity')
    .reverse()
  for (const table of ancestry) {
    const columns: WriteColumn[] = [{ column: 'id', value: id }]
    for (const [name, value] of Object.entries(item.values)) {
      if (name === 'id') continue
      const field = findField(definition, name)
      if (field.owner !== table) continue
      columns.push({
        column: fieldColumn(field),
        field,
        value,
      })
    }
    await execute(sql, insertStatement(table, columns))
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
 * Build one parameterized INSERT statement.
 * @param table - Physical table name.
 * @param columns - Physical columns and normalized values.
 * @returns The write statement.
 */
function insertStatement(table: string, columns: readonly WriteColumn[]): WriteStatement {
  return fragmentStatement(sqlFragment`INSERT INTO ${sqlText(quote(table))} (${
    sqlText(columns.map(column => quote(column.column)).join(', '))}) VALUES (${
    sqlConcat(columns.map(column => column.expression ??
      valueFragment(column.value, column.field)), ', ')})`)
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
 * Update one keyed population and return explicit before/after correspondence.
 * @param sql - Transaction-scoped SQL client.
 * @param target - Physical table and key metadata.
 * @param identities - Frozen identities.
 * @param columns - Bound values and intrinsic expressions to assign.
 * @param requireComplete - Whether every selected identity must be written.
 * @returns Written identity transitions in selected order.
 */
async function writeKeyedIdentities(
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
 * Select the frozen set of visible root identities for one filter.
 * @param options - Canonical definitions and transaction client.
 * @param options.entities - Canonical entity definitions.
 * @param options.sql - Transaction-scoped SQL client.
 * @param definition - Entity or abstract ancestor.
 * @param filter - Existing filter form.
 * @param scope - Optional owning-collection constraint.
 * @returns Selected identities in stable order.
 */
async function selectMatches(
  { entities, sql }: MutationOptions,
  definition: EntityDefinition,
  filter: MutationFilter,
  scope?: ScopeCondition,
): Promise<readonly RecordIdentity[]> {
  let compiled: ReturnType<typeof compilePolymorphicQuery>
  const alias = 'mutation_scope'
  const scopeField = scope?.column.endsWith('.id') ? scope.column.slice(0, -3) : undefined
  const fields = scopeField === undefined || scopeField === 'id'
    ? ['id', 'entity']
    : ['id', 'entity', scopeField]
  try {
    compiled = compilePolymorphicQuery(entities, definition, {
      fields,
      limit: null,
      orderBy: 'id',
      ...(scope === undefined ? {} : {
        rawWhere: sqlFragment`${sqlText(`${quote(alias)}.${quote(scope.column)}`)} = ${sqlValue(scope.value)}`,
        rootAlias: alias,
      }),
      where: filter,
    })
  } catch (error) {
    throw filterFailure(error)
  }
  try {
    const rows = await sql.unsafe<Record<string, unknown>[]>(compiled.sql, [...compiled.values])
    return rows.map(row => ({ keys: [String(row.id)], target: String(row.entity) }))
  } catch (error) {
    throw databaseFailure(error)
  }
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
  let compiled: ReturnType<typeof compileRelationshipMutationQuery>
  try {
    compiled = compileRelationshipMutationQuery(
      options.entities,
      relationship,
      filter,
      scope,
      restriction,
    )
  } catch (error) {
    throw filterFailure(error)
  }
  try {
    const rows = await options.sql.unsafe<Record<string, unknown>[]>(compiled.sql, [...compiled.values])
    return rows.map(row => ({
      keys: relationship.between.map(endpoint => String(row[`${endpoint.field}.id`])),
      target: relationship.name,
    }))
  } catch (error) {
    throw databaseFailure(error)
  }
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
  markRecord(record, { identity: { keys: [id], target: definition.name }, kind: 'entity' })
  attachRecordEdit(options, record, { keys: [id], target: definition.name })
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
  return options.sql.savepoint(async () => {
    const items: MutationRecord[] = []
    for (const value of values) {
      if (collection.kind === 'inverse') {
        items.push(await addReference(options, collection, ownerId, value))
      } else {
        items.push(await addRelationship(options, collection, ownerId, value))
      }
    }
    return collectionResult(options, owner, ownerId, collection, items)
  })
}

/**
 * Add one child to a reference-backed collection.
 * @param options - Canonical definitions and transaction client.
 * @param collection - Resolved collection navigation.
 * @param ownerId - Owning identity.
 * @param value - Creation values or persisted record.
 * @returns The affected entity record.
 */
async function addReference(
  options: MutationOptions,
  collection: DerivedCollectionDefinition,
  ownerId: string,
  value: unknown,
): Promise<MutationRecord> {
  if (collection.kind !== 'inverse') {
    throw new MutationError('operation', 'Reference-backed collection is unresolved')
  }
  const reference = collection.reference
  const target = requireEntity(options.entities, collection.target)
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
    const id = existing.id
    const edited = await editTarget(
      options,
      entityTarget(target),
      { id },
      { [reference.name]: ownerId },
    )
    if (edited.edited !== 1 || !edited.record) {
      throw new MutationError(
        'authorization',
        `The existing ${target.name} is not authorized for collection association`,
      )
    }
    return edited.record
  }
  if (!isPlainRecord(value)) {
    throw new MutationError('validation', 'Collection values must be plain objects or records')
  }
  const concrete = requireConcrete(options.entities, target.name)
  return await createTarget(options, entityTarget(concrete), {
    ...value,
    [reference.name]: ownerId,
  }) as MutationRecord
}

/**
 * Add one relationship edge using the collection's resolved persistence.
 * @param options - Canonical definitions and transaction client.
 * @param collection - Resolved collection navigation.
 * @param ownerId - Owning identity.
 * @param value - Relationship creation values or persisted remote record.
 * @returns The affected relationship record.
 */
async function addRelationship(
  options: MutationOptions,
  collection: DerivedCollectionDefinition,
  ownerId: string,
  value: unknown,
): Promise<MutationRecord> {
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
  const relationshipInput: Record<string, unknown> = {
    ...relationshipValues,
    [persistence.ownerField]: ownerId,
    ...(remote === undefined || remoteId === undefined ? {} : { [remote.field]: remoteId }),
  }
  const created = await createTarget(
    options,
    relationshipTarget(relationship),
    relationshipInput,
  ) as MutationRecord
  if (persistence.restriction !== undefined) {
    const matches = await selectRelationshipMatches(
      options,
      relationship,
      persistence.restriction,
      { column: `${persistence.ownerField}.id`, value: ownerId },
    )
    const identity: RecordIdentity = {
      keys: relationship.between.map(endpoint => String(relationshipInput[endpoint.field])),
      target: relationship.name,
    }
    if (!matches.some(match => identityKey(match) === identityKey(identity))) {
      throw new MutationError(
        'operation',
        'Collection value does not satisfy the authored collection predicate',
      )
    }
  }
  return created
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
  return options.sql.savepoint(async () => {
    const items: MutationRecord[] = []
    for (const value of values) {
      if (collection.kind === 'inverse') {
        const removed = await removeReference(options, collection, ownerId, value)
        if (removed) items.push(removed)
      } else {
        const removed = await removeRelationshipValue(options, collection, ownerId, value)
        items.push(...removed)
      }
    }
    return collectionResult(options, owner, ownerId, collection, items)
  })
}

/**
 * Remove one reference association without deleting its entity.
 * @param options - Canonical definitions and transaction client.
 * @param collection - Resolved collection navigation.
 * @param ownerId - Owning identity.
 * @param value - Persisted record or identity.
 * @returns The pre-removal snapshot, or undefined when nothing matched.
 */
async function removeReference(
  options: MutationOptions,
  collection: DerivedCollectionDefinition,
  ownerId: string,
  value: unknown,
): Promise<MutationRecord | undefined> {
  if (collection.kind !== 'inverse') {
    throw new MutationError('operation', 'Reference-backed collection is unresolved')
  }
  const reference = collection.reference
  const target = requireEntity(options.entities, collection.target)
  const id = resolveEntityIdentity(value, options.entities, target.name, false)?.id
  if (id === undefined) {
    throw new MutationError('validation', 'Collection removal requires a persisted record or identity')
  }
  const edited = await editTarget(
    options,
    entityTarget(target),
    { id },
    { [reference.name]: null },
    { column: reference.column, value: ownerId },
    true,
    true,
  )
  const [snapshot] = edited.records ?? []
  return edited.edited === 1 ? snapshot : undefined
}

/**
 * Remove relationship edges for one record or identity.
 * @param options - Canonical definitions and transaction client.
 * @param collection - Resolved collection navigation.
 * @param ownerId - Owning identity.
 * @param value - Persisted record, relationship record, or identity.
 * @returns Removed relationship snapshots.
 */
async function removeRelationshipValue(
  options: MutationOptions,
  collection: DerivedCollectionDefinition,
  ownerId: string,
  value: unknown,
): Promise<readonly MutationRecord[]> {
  if (collection.kind === 'inverse') {
    throw new MutationError('operation', 'Relationship-backed collection is unresolved')
  }
  const persistence = collection.persistence
  if (persistence.kind === 'reference') {
    throw new MutationError('operation', 'Relationship-backed collection has reference persistence')
  }
  const relationship = collection.relationship
  const ownerField = persistence.ownerField
  const remote = persistence.remote
  const scope = { column: `${ownerField}.id`, value: ownerId }
  const relationshipIdentity = resolveRelationshipIdentity(value, relationship)
  if (relationshipIdentity !== undefined) {
    const endpoints = relationshipIdentity.keys
    const endpointFilter: Filter = {
      filters: relationship.between.map((endpoint, index) => ({
        field: endpoint.field,
        operator: Operator.Comparison.Equal,
        value: endpoints[index],
      })),
      operator: Operator.Logical.And,
    }
    const removed = await removeTarget(
      options,
      relationshipTarget(relationship),
      endpointFilter,
      scope,
      true,
      persistence.restriction,
    )
    return removed.records ?? []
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
  const remoteFilter: Filter = {
    field: remote.field,
    operator: Operator.Comparison.Equal,
    value: id,
  }
  const removed = await removeTarget(
    options,
    relationshipTarget(relationship),
    remoteFilter,
    scope,
    true,
    persistence.restriction,
  )
  return removed.records ?? []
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
  return options.sql.savepoint(async () => {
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
