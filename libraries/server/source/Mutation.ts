import type { SQL as BunSQL } from 'bun'
import { randomUUID } from 'node:crypto'
import type { ArrayFieldDefinition, DerivedCollectionDefinition, EffectiveFieldDefinition, EntityDefinition, EntityDefinitions, EntityReferenceFieldDefinition, FieldDefinition, RelationshipDefinition, ScalarArrayElementDefinition } from './EntityDefinitions'
import { FieldType, isCanonicalSnowflake, isCanonicalUUID, relationshipView } from './EntityDefinitions'
import { Operator } from './Operator'
import { compileEntityRecordQuery, compilePolymorphicQuery, compileRelationshipMutationQuery } from './PolymorphicQuery'
import { postgresScalarType } from './PostgresTypes'
import type { Filter } from './Predicate'
import { sqlFragment, sqlText, sqlValue } from './SQL'

/** Maximum records accepted by one bulk mutation. */
export const MAX_MUTATION_BATCH = 1_000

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
  /** Whether the record is an entity or relationship record. */
  readonly kind: 'entity' | 'relationship',
  /** Concrete entity or relationship name. */
  readonly name: string,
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

  /** Fail unless the originating transaction is still active. */
  assertActive(): void {
    if (!this.#active) {
      throw new MutationError(
        'operation',
        'Collection mutation targets cannot be used after their transaction completed',
      )
    }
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
 * Record an edit, retiring any superseded identity.
 * @param sql - Transaction-scoped SQL client.
 * @param previous - Selected pre-edit identities.
 * @param written - Resulting post-edit identities.
 */
function recordTransition(
  sql: object,
  previous: readonly RecordIdentity[],
  written: readonly RecordIdentity[],
): void {
  for (const [index, identity] of written.entries()) {
    const before = previous[index]
    if (before !== undefined && identityKey(before) !== identityKey(identity)) {
      recordSubject(sql, before, 'deleted')
    }
    recordSubject(sql, identity)
  }
}

/**
 * Build one stable composite identity key.
 * @param endpoints - Endpoint identities in authored order.
 * @returns A JSON-encoded key.
 */
function compositeKey(endpoints: readonly string[]): string {
  return JSON.stringify(endpoints)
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
   * @returns The deleted count.
   */
  delete(
    target: string,
    filter: MutationFilter,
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
  readonly sql: BunSQL,
}

/** Fields shared by every resolved persisted target. */
interface PersistedTargetBase {
  /** Entity definition, or the canonical relationship record view. */
  readonly definition: EntityDefinition,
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
const READONLY_FIELDS = new Set(['entity', 'lastUpdatedAt', 'lastUpdatedBy'])
/** Edit and upsert-edit fields that must never change. */
const EDIT_READONLY_FIELDS = new Set(['entity', 'id', 'lastUpdatedAt', 'lastUpdatedBy'])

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
  sql: BunSQL,
  lifecycle: MutationLifecycle = new MutationLifecycle(),
): MutationDatabase {
  const options: MutationOptions = { entities, lifecycle, sql }
  return {
    create: ((target: string, values: MutationValues | Iterable<MutationValues>) => (
      create(options, target, values)
    )) as MutationDatabase['create'],
    delete: (target, filter) => remove(options, target, filter),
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
  const result = await withMutationSavepoint(options.sql, async (): Promise<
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
  const outcome = await withMutationSavepoint(options.sql, async (): Promise<
    | {
      readonly mutable: readonly RecordIdentity[],
      readonly records: readonly MutationRecord[],
      readonly written: readonly RecordIdentity[],
    }
    | {
      readonly mutable: readonly RecordIdentity[],
      readonly record?: MutationRecord,
      readonly written: readonly RecordIdentity[],
    }
  > => {
    const mutable = await authorizeTarget(options, target, matches)
    const before = collect && snapshotBefore ? await snapshotTarget(options, mutable) : []
    const written = await applyTarget(options, target, mutable, normalized)
    await verifyTarget(options, target, written)
    if (collect) {
      return {
        mutable,
        records: snapshotBefore ? before : await snapshotTarget(options, written),
        written,
      }
    }
    const [match] = written
    return {
      mutable,
      ...(written.length === 1 && match !== undefined
        ? { record: await readTarget(options, match) }
        : {}),
      written,
    }
  })
  recordTransition(options.sql, outcome.mutable, outcome.written)
  if ('records' in outcome) return { edited: outcome.written.length, records: outcome.records }
  if (outcome.written.length !== 1) return { edited: outcome.written.length }
  if (!outcome.record) throw new MutationError('infrastructure', 'Edit record was not materialized')
  return { edited: 1, record: outcome.record }
}

/**
 * Delete every authorized entity or relationship selected by the filter.
 * @param options - Canonical definitions and transaction client.
 * @param target - Entity, abstract ancestor, or relationship name.
 * @param filter - Existing filter form.
 * @returns The deleted count.
 */
async function remove(
  options: MutationOptions,
  target: string,
  filter: MutationFilter,
): Promise<DeleteResult> {
  return removeTarget(options, resolveTarget(options.entities, target), filter)
}

/**
 * Run one delete operation through the shared mutation lifecycle.
 * @param options - Canonical definitions and transaction client.
 * @param target - Resolved persistence target.
 * @param filter - Existing filter form.
 * @param scope - Optional owning-collection constraint.
 * @param collect - Whether to snapshot every deleted record.
 * @param restriction - Optional authored collection predicate.
 * @returns The deleted count and records.
 */
async function removeTarget(
  options: MutationOptions,
  target: PersistedTarget,
  filter: MutationFilter,
  scope?: ScopeCondition,
  collect = false,
  restriction?: MutationFilter,
): Promise<DeleteResult & { readonly records?: readonly MutationRecord[] }> {
  const matches = await selectTarget(options, target, filter, scope, restriction)
  if (matches.length === 0) return collect ? { deleted: 0, records: [] } : { deleted: 0 }
  const outcome = await withMutationSavepoint(options.sql, async () => {
    const snapshots = collect ? await snapshotTarget(options, matches) : []
    const deleted = await deleteTarget(options, target, matches)
    return { deleted, snapshots }
  })
  for (const identity of outcome.deleted) recordSubject(options.sql, identity, 'deleted')
  if (!collect) return { deleted: outcome.deleted.length }
  const snapshotByKey = new Map(matches.map((match, index) => (
    [identityKey(match), outcome.snapshots[index]] as const
  )))
  const records = outcome.deleted.flatMap(match => {
    const snapshot = snapshotByKey.get(identityKey(match))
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
  const outcome = await withMutationSavepoint(options.sql, async (): Promise<
    | { readonly create: true }
    | {
      readonly mutable: readonly RecordIdentity[],
      readonly record: MutationRecord,
      readonly written: readonly RecordIdentity[],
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
    const written = await applyTarget(options, target, mutable, changes)
    await verifyTarget(options, target, written)
    const [match] = written
    if (match === undefined) {
      throw new MutationError('infrastructure', 'Upsert edit lost its mutable row')
    }
    return { mutable, record: await readTarget(options, match), written }
  })
  if ('create' in outcome) return createUpsertTarget(options, target, filter, values)
  recordTransition(options.sql, outcome.mutable, outcome.written)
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
  const result = await withMutationSavepoint(options.sql, async () => {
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
  if (!isPlainRecord(input)) {
    throw new MutationError('validation', 'Create values must be plain objects', { path: base })
  }
  const values: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(input)) {
    if (READONLY_FIELDS.has(name) || (name === 'id' && target.kind === 'relationship')) {
      throw new MutationError(
        'validation',
        target.kind === 'relationship'
          ? `Field "${name}" is not a relationship field`
          : `Field "${name}" is generated and cannot be written`,
        { path: `${base}/${pointer(name)}` },
      )
    }
    if (name === 'id') {
      values.id = validateIdentity(target.definition, value, `${base}/id`)
      continue
    }
    const field = target.definition.effectiveFields.find(candidate => candidate.name === name)
    if (!field) {
      throw new MutationError('validation', `Unknown field "${name}" on ${target.name}`, {
        path: `${base}/${pointer(name)}`,
      })
    }
    values[name] = validateValue(entities, target.definition, field, value, `${base}/${pointer(name)}`)
  }

  for (const field of target.definition.effectiveFields) {
    const key = target.kind === 'relationship' && target.keys.includes(field.name)
    if ((key || requiredField(field)) && !Object.hasOwn(values, field.name)) {
      throw new MutationError(
        'validation',
        `Field "${field.name}" is required`,
        { path: `${base}/${pointer(field.name)}` },
      )
    }
  }

  if (target.kind === 'relationship') {
    return {
      identity: {
        keys: target.keys.map(name => String(values[name])),
        target: target.name,
      },
      values,
    }
  }
  const id = values.id === undefined ? generateIdentity(target.definition, `${base}/id`) : String(values.id)
  return { identity: { keys: [id], target: target.name }, values }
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
      column: field.type === FieldType.Entity ? field.column : name,
      field,
      value,
    })
  }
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
  return prepareChanges(entities, target.definition, input, base)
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
    return readRelationshipRecord(options, target.relationship, identity.keys)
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
    return readRelationshipSnapshots(options, target.relationship, matches)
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
  return writeTargetIdentities(options, target, matches, new Map())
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
  if (target.kind === 'entity') {
    await writeTargetIdentities(options, { ...target, table: 'Entity' }, matches, new Map())
  }
}

/**
 * Apply normalized changes to one target and return resulting identities.
 * @param options - Canonical definitions and transaction client.
 * @param target - Persisted target.
 * @param matches - Mutable identities.
 * @param changes - Normalized field patches.
 * @returns Written identities in selected order.
 */
async function applyTarget(
  options: MutationOptions,
  target: PersistedTarget,
  matches: readonly RecordIdentity[],
  changes: ReadonlyMap<string, unknown>,
): Promise<readonly RecordIdentity[]> {
  if (matches.length === 0) return []
  if (target.kind === 'relationship') {
    return writeTargetIdentities(options, target, matches, changes)
  }
  const byOwner = new Map<string, Map<string, unknown>>()
  for (const [name, value] of changes) {
    const field = findField(target.definition, name)
    const ownerChanges = byOwner.get(field.owner) ?? new Map<string, unknown>()
    ownerChanges.set(name, value)
    byOwner.set(field.owner, ownerChanges)
  }
  if (byOwner.size === 0) return [...matches]
  for (const [owner, ownerChanges] of byOwner) {
    await writeTargetIdentities(options, { ...target, table: owner }, matches, ownerChanges)
  }
  return [...matches]
}

/**
 * Delete one target's selected identities.
 * @param options - Canonical definitions and transaction client.
 * @param target - Persisted target.
 * @param matches - Selected identities.
 * @returns Identities PostgreSQL allowed to delete.
 */
async function deleteTarget(
  options: MutationOptions,
  target: PersistedTarget,
  matches: readonly RecordIdentity[],
): Promise<readonly RecordIdentity[]> {
  if (matches.length === 0) return []
  if (target.kind === 'relationship') {
    const relationship = target.relationship
    return deleteKeyedIdentities(options.sql, {
      keyColumns: relationship.between.map(endpoint => `${endpoint.field}.id`),
      table: relationship.name,
      target: relationship.name,
    }, matches)
  }
  const deleted: RecordIdentity[] = []
  for (const [leaf, identities] of groupByIdentity(matches)) {
    const ancestry = options.entities.ancestry(leaf).slice(1).filter(table => table !== 'Entity')
    const deletedIds = await deleteChain(
      options.sql,
      leaf,
      ancestry,
      identities.map(identity => identity.keys[0] as string),
    )
    for (const id of deletedIds) deleted.push({ keys: [id], target: leaf })
  }
  return deleted
}

/**
 * Probe or update rows by one target's canonical key tuple.
 * @param options - Canonical definitions and transaction client.
 * @param target - Persisted target.
 * @param matches - Identities to write.
 * @param changes - Normalized field changes.
 * @returns Written identities in selected order.
 */
async function writeTargetIdentities(
  options: MutationOptions,
  target: PersistedTarget,
  matches: readonly RecordIdentity[],
  changes: ReadonlyMap<string, unknown>,
): Promise<readonly RecordIdentity[]> {
  if (matches.length === 0) return []
  if (target.kind === 'entity') {
    const written: RecordIdentity[] = []
    for (const [leaf, identities] of groupByIdentity(matches)) {
      written.push(...await writeKeyedIdentities(options.sql, {
        definition: target.definition,
        keyColumns: ['id'],
        table: target.table ?? leaf,
        target: leaf,
      }, identities, changes))
    }
    return written
  }
  const relationship = target.relationship
  return writeKeyedIdentities(options.sql, {
    definition: target.definition,
    keyColumns: relationship.between.map(endpoint => `${endpoint.field}.id`),
    table: relationship.name,
    target: relationship.name,
  }, matches, changes)
}

/**
 * Run work inside a mutation-local savepoint so a caught failure cannot leak changes.
 * @param sql - Transaction-scoped SQL client.
 * @param work - Work to apply and verify atomically.
 * @returns The work result.
 */
async function withMutationSavepoint<T>(
  sql: BunSQL,
  work: () => T | Promise<T>,
): Promise<T> {
  const name = `basis_mutation_${randomUUID().replaceAll('-', '')}`
  await execute(sql, { sql: `SAVEPOINT ${quote(name)}`, values: [] })
  try {
    const result = await work()
    await execute(sql, { sql: `RELEASE SAVEPOINT ${quote(name)}`, values: [] })
    return result
  } catch (error) {
    await sql.unsafe(`ROLLBACK TO SAVEPOINT ${quote(name)}`).catch(() => undefined)
    await sql.unsafe(`RELEASE SAVEPOINT ${quote(name)}`).catch(() => undefined)
    throw error
  }
}

/**
 * Prepare and validate edit changes.
 * @param entities - Canonical definitions.
 * @param definition - Entity or abstract ancestor.
 * @param input - Submitted changes.
 * @param base - Payload-rooted JSON Pointer.
 * @returns Normalized changes by logical field name.
 */
function prepareChanges(
  entities: EntityDefinitions,
  definition: EntityDefinition,
  input: MutationValues,
  base: string,
): ReadonlyMap<string, unknown> {
  if (!isPlainRecord(input)) {
    throw new MutationError('validation', 'Changes must be a plain object', { path: base })
  }
  const changes = new Map<string, unknown>()
  for (const [name, value] of Object.entries(input)) {
    if (EDIT_READONLY_FIELDS.has(name)) {
      throw new MutationError(
        'validation',
        `Field "${name}" is readonly and cannot be written`,
        { path: `${base}/${pointer(name)}` },
      )
    }
    const field = definition.effectiveFields.find(candidate => candidate.name === name)
    if (!field) {
      throw new MutationError('validation', `Unknown field "${name}" on ${definition.name}`, {
        path: `${base}/${pointer(name)}`,
      })
    }
    changes.set(name, validateValue(entities, definition, field, value, `${base}/${pointer(name)}`))
  }
  return changes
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
  /** Canonical field metadata, absent for root special columns. */
  readonly field?: FieldDefinition,
  /** Normalized value. */
  readonly value: unknown,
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
        column: field.type === FieldType.Entity ? field.column : name,
        field,
        value,
      })
    }
    await execute(sql, insertStatement(table, columns))
  }
}

/**
 * Build one parameterized INSERT statement.
 * @param table - Physical table name.
 * @param columns - Physical columns and normalized values.
 * @returns The write statement.
 */
function insertStatement(table: string, columns: readonly WriteColumn[]): WriteStatement {
  const bindings: unknown[] = []
  const placeholders = columns.map(column => bindValue(column.value, column.field, bindings))
  return {
    sql: `INSERT INTO ${quote(table)} (${columns.map(column => quote(column.column)).join(', ')}) ` +
      `VALUES (${placeholders.join(', ')})`,
    values: bindings,
  }
}

/**
 * Bind one value, adapting arrays and JSON to PostgreSQL text parameters.
 * @param value - Normalized value.
 * @param field - Field metadata, when known.
 * @param bindings - Binding sink.
 * @returns The placeholder expression.
 */
function bindValue(
  value: unknown,
  field: FieldDefinition | undefined,
  bindings: unknown[],
): string {
  if (field?.type === FieldType.Array) {
    const type = postgresScalarType(field.items.type)
    if (value === null) {
      bindings.push(null)
      return `$${bindings.length}::${type}[]`
    }
    const array = value as readonly unknown[]
    if (array.length === 0) {
      return `ARRAY[]::${type}[]`
    }
    const elements = array.map(element => {
      bindings.push(element)
      return `$${bindings.length}::${postgresScalarType(field.items.type)}`
    })
    return `ARRAY[${elements.join(', ')}]`
  }
  const type = field?.type === FieldType.JSON ? '::jsonb' : ''
  bindings.push(value)
  return `$${bindings.length}${type}`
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

/**
 * Update or no-op-update rows by scalar or composite key.
 * @param sql - Transaction-scoped SQL client.
 * @param target - Physical table and key metadata.
 * @param identities - Frozen identities.
 * @param changes - Logical field changes.
 * @returns Written identities in selected order.
 */
async function writeKeyedIdentities(
  sql: BunSQL,
  target: KeyedWriteTarget,
  identities: readonly RecordIdentity[],
  changes: ReadonlyMap<string, unknown>,
): Promise<readonly RecordIdentity[]> {
  if (identities.length === 0) return []
  const bindings: unknown[] = []
  const assignments = [...changes].map(([name, value]) => {
    const field = findField(target.definition, name)
    const column = field.type === FieldType.Entity ? field.column : name
    return `${quote(column)} = ${bindValue(value, field, bindings)}`
  })
  if (assignments.length === 0) {
    const column = target.keyColumns[0] as string
    assignments.push(`${quote(column)} = ${quote(column)}`)
  }
  const keyNames = target.keyColumns.map((_column, index) => `k${index}`)
  const targets = identities.map((identity, index) => {
    bindings.push(index)
    const ordinal = `$${bindings.length}`
    const keys = target.keyColumns.map((_column, keyIndex) => {
      bindings.push(identity.keys[keyIndex])
      return `$${bindings.length}`
    })
    return `(${ordinal}, ${keys.join(', ')})`
  })
  const join = target.keyColumns.map((column, index) => (
    `${quote('r')}.${quote(column)} = ${quote('t')}.${quote(keyNames[index] as string)}`
  )).join(' AND ')
  const returning = target.keyColumns.map(column => `${quote('r')}.${quote(column)}`)
  const rows = await execute(sql, {
    sql: `WITH ${quote('t')}(${['ord', ...keyNames].map(column => quote(column)).join(', ')}) AS (` +
      `VALUES ${targets.join(', ')}) ` +
      `UPDATE ${quote(target.table)} AS ${quote('r')} SET ${assignments.join(', ')} ` +
      `FROM ${quote('t')} WHERE ${join} ` +
      `RETURNING ${quote('t')}.${quote('ord')} AS ${quote('ord')}, ${returning.join(', ')}`,
    values: bindings,
  })
  return [...rows]
    .sort((left, right) => Number(left.ord) - Number(right.ord))
    .map(row => ({
      keys: target.keyColumns.map(column => String(row[column])),
      target: target.target,
    }))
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

/**
 * Delete rows by scalar or composite key.
 * @param sql - Transaction-scoped SQL client.
 * @param target - Physical table and key metadata.
 * @param identities - Frozen identities.
 * @returns Deleted identities in selected order.
 */
async function deleteKeyedIdentities(
  sql: BunSQL,
  target: KeyedDeleteTarget,
  identities: readonly RecordIdentity[],
): Promise<readonly RecordIdentity[]> {
  if (identities.length === 0) return []
  const keyColumns = target.keyColumns
  const bindings: unknown[] = []
  const keyNames = keyColumns.map((_column, index) => `k${index}`)
  const targets = identities.map((identity, index) => {
    bindings.push(index)
    const ordinal = `$${bindings.length}`
    const keys = keyColumns.map((_column, keyIndex) => {
      bindings.push(identity.keys[keyIndex])
      return `$${bindings.length}`
    })
    return `(${ordinal}, ${keys.join(', ')})`
  })
  const join = keyColumns.map((column, index) => (
    `${quote('r')}.${quote(column)} = ${quote('t')}.${quote(keyNames[index] as string)}`
  )).join(' AND ')
  const returning = keyColumns.map(column => `${quote('r')}.${quote(column)}`)
  const rows = await execute(sql, {
    sql: `WITH ${quote('t')}(${['ord', ...keyNames].map(column => quote(column)).join(', ')}) AS (` +
      `VALUES ${targets.join(', ')}) ` +
      `DELETE FROM ${quote(target.table)} AS ${quote('r')} USING ${quote('t')} WHERE ${join} ` +
      `RETURNING ${quote('t')}.${quote('ord')} AS ${quote('ord')}, ${returning.join(', ')}`,
    values: bindings,
  })
  return [...rows]
    .sort((left, right) => Number(left.ord) - Number(right.ord))
    .map(row => ({
      keys: keyColumns.map(column => String(row[column])),
      target: target.target,
    }))
}

/**
 * Build one canonical key predicate for a set of identities.
 * @param target - Persisted target.
 * @param matches - Identities.
 * @param bindings - Binding sink.
 * @returns The SQL predicate.
 */
function keySetCondition(
  target: PersistedTarget,
  matches: readonly RecordIdentity[],
  bindings: unknown[],
): string {
  const keyColumns = target.kind === 'relationship'
    ? target.relationship.between.map(endpoint => `${endpoint.field}.id`)
    : ['id']
  return matches.map(match => (
    `(${keyColumns.map((column, index) => {
      bindings.push(match.keys[index])
      return `${quote(column)} = $${bindings.length}`
    }).join(' AND ')})`
  )).join(' OR ')
}

/**
 * Delete one complete MTI chain in a single statement.
 *
 * The concrete leaf delete runs first so its RLS policy is the authorization
 * boundary. The root and ancestor deletes are restricted to the leaf rows the
 * policy returned; deferred foreign keys are checked against the final state.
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
  const bindings: unknown[] = []
  const placeholders = ids.map(id => {
    bindings.push(id)
    return `$${bindings.length}`
  })
  const condition = `${quote('id')} IN (${placeholders.join(', ')})`
  const parents = ancestry.map((table, index) => (
    `"parent_${index}_deleted" AS (` +
    `DELETE FROM ${quote(table)} WHERE ${quote('id')} IN (SELECT ${quote('id')} FROM "leaf_deleted") ` +
    `RETURNING ${quote('id')})`
  ))
  const rows = await execute(sql, {
    sql: 'WITH "leaf_deleted" AS (' +
      `DELETE FROM ${quote(leaf)} WHERE ${condition} RETURNING ${quote('id')}), ` +
      '"root_deleted" AS (' +
      `DELETE FROM ${quote('Entity')} WHERE ${quote('id')} IN (SELECT ${quote('id')} FROM "leaf_deleted") ` +
      `RETURNING ${quote('id')})` +
      (parents.length === 0 ? '' : `, ${parents.join(', ')}`) +
      ` SELECT ${quote('id')} FROM "leaf_deleted"`,
    values: bindings,
  })
  return rows.map(row => String(row.id))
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
 * @param relationship - Target relationship.
 * @param endpoints - Composite endpoint identities.
 * @returns The hydrated record.
 */
async function readRelationshipRecord(
  options: MutationOptions,
  relationship: RelationshipDefinition,
  endpoints: readonly string[],
): Promise<MutationRecord> {
  const [record] = await readRelationshipSnapshots(
    options,
    relationship,
    [{ keys: endpoints, target: relationship.name }],
  )
  if (!record) {
    throw new MutationError(
      'infrastructure',
      `Persisted ${relationship.name} record was not found`,
    )
  }
  return record
}

/**
 * Read persisted relationship records by composite identity.
 * @param options - Canonical definitions and transaction client.
 * @param relationship - Target relationship.
 * @param matches - Composite identities.
 * @returns Hydrated records in the submitted order.
 */
async function readRelationshipSnapshots(
  options: MutationOptions,
  relationship: RelationshipDefinition,
  matches: readonly RecordIdentity[],
): Promise<readonly MutationRecord[]> {
  if (matches.length === 0) return []
  const { sql } = options
  const bindings: unknown[] = []
  const condition = keySetCondition(relationshipTarget(relationship), matches, bindings)
  const columns = [
    ...relationship.between.map(endpoint => ({
      alias: endpoint.field,
      column: `${endpoint.field}.id`,
      field: undefined,
    })),
    ...relationship.fields.map(field => ({
      alias: field.name,
      column: field.name,
      field,
    })),
  ]
  const rows = await execute(sql, {
    sql: `SELECT ${columns.map(column => (
      `${quote(column.column)} AS ${quote(column.alias)}`
    )).join(', ')} FROM ${quote(relationship.name)} ` +
      `WHERE ${condition}`,
    values: bindings,
  })
  const byKey = new Map(rows.map(row => {
    const record = hydrateRelationshipRow(relationship, row)
    const endpoints = relationship.between.map(endpoint => String(row[endpoint.field]))
    attachRecordEdit(options, record, changes => (
      editTarget(
        options,
        relationshipTarget(relationship),
        {
          filters: relationship.between.map((endpoint, index) => ({
            field: endpoint.field,
            operator: Operator.Comparison.Equal,
            value: endpoints[index],
          })),
          operator: Operator.Logical.And,
        },
        changes,
      )
    ))
    return [compositeKey(endpoints), record]
  }))
  return matches.flatMap(match => {
    const record = byKey.get(compositeKey(match.keys))
    return record === undefined ? [] : [record]
  })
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
  for (const endpoint of relationship.between) values[endpoint.field] = String(row[endpoint.field])
  for (const field of relationship.fields) values[field.name] = row[field.name]
  markRecord(values as MutationRecord, { kind: 'relationship', name: relationship.name })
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
  markRecord(record, { kind: 'entity', name: definition.name })
  attachRecordEdit(options, record, changes => (
    editTarget(options, entityTarget(definition), { id }, changes)
  ))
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
 * @param apply - Bound edit operation.
 */
function attachRecordEdit(
  options: MutationOptions,
  record: MutationRecord,
  apply: (changes: MutationValues) => Promise<EditResult>,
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
      return apply(changes)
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

/** One collection operation context resolved from the authored Graph. */
interface CollectionContext {
  /** Owner endpoint column for relationship-backed collections. */
  readonly ownerColumn?: string,
  /** Owner endpoint field for relationship-backed collections. */
  readonly ownerField?: string,
  /** Forward reference for reference-backed collections. */
  readonly reference?: EntityReferenceFieldDefinition,
  /** Relationship for relationship-backed collections. */
  readonly relationship?: RelationshipDefinition,
  /** Remote endpoint for relationship-backed collections. */
  readonly remote?: RelationshipDefinition['between'][number],
  /** Target entity definition for entity creation. */
  readonly target?: EntityDefinition,
  /** Optional target endpoint for explicit Entity collections. */
  readonly targetEndpoint?: RelationshipDefinition['between'][number],
  /** Authored via filter for explicit collections. */
  readonly viaFilter?: Filter,
}

/**
 * Resolve the physical mutation behavior of one collection.
 * @param options - Canonical definitions and transaction client.
 * @param owner - Owning entity.
 * @param ownerId - Owning identity.
 * @param collection - Collection navigation.
 * @returns The collection mutation context.
 */
function collectionContext(
  options: MutationOptions,
  owner: EntityDefinition,
  ownerId: string,
  collection: DerivedCollectionDefinition,
): CollectionContext {
  void ownerId
  if (collection.kind === 'inverse') {
    const reference = owner.effectiveFields.find(field => (
      field.type === FieldType.Entity
      && field.name === collection.reference.name
    ))
    return {
      reference: reference?.type === FieldType.Entity ? reference : collection.reference,
      target: requireEntity(options.entities, collection.target),
    }
  }
  const relationship = collection.relationship
  if (collection.kind === 'relationship') {
    const remoteIndex = collection.endpoint === 0 ? 1 : 0
    return {
      ownerColumn: `${relationship.between[collection.endpoint]?.field ?? ''}.id`,
      ownerField: relationship.between[collection.endpoint]?.field,
      relationship,
      remote: relationship.between[remoteIndex],
      target: requireEntity(options.entities, relationship.between[remoteIndex]?.target ?? ''),
    }
  }
  return {
    ownerColumn: `${collection.ownerEndpoint.field}.id`,
    ownerField: collection.ownerEndpoint.field,
    relationship,
    remote: collection.targetEndpoint ?? (
      relationship.between.find(endpoint => endpoint.field !== collection.ownerEndpoint.field)
    ),
    target: collection.targetEndpoint === undefined
      ? undefined
      : requireEntity(options.entities, collection.targetEndpoint.target),
    targetEndpoint: collection.targetEndpoint,
    ...(collection.viaFilter === undefined ? {} : { viaFilter: collection.viaFilter }),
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
  const context = collectionContext(options, owner, ownerId, collection)
  return withMutationSavepoint(options.sql, async () => {
    const items: MutationRecord[] = []
    for (const value of values) {
      if (context.reference) {
        items.push(await addReference(options, context, ownerId, value))
      } else {
        items.push(await addRelationship(options, context, ownerId, value))
      }
    }
    return collectionResult(options, owner, ownerId, collection, items)
  })
}

/**
 * Add one child to a reference-backed collection.
 * @param options - Canonical definitions and transaction client.
 * @param context - Resolved collection context.
 * @param ownerId - Owning identity.
 * @param value - Creation values or persisted record.
 * @returns The affected entity record.
 */
async function addReference(
  options: MutationOptions,
  context: CollectionContext,
  ownerId: string,
  value: unknown,
): Promise<MutationRecord> {
  const target = context.target
  const reference = context.reference
  if (!target || !reference) {
    throw new MutationError('operation', 'Reference-backed collection is unresolved')
  }
  if (isPersistedEntity(value, options.entities, target.name)) {
    const id = String(value.id)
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
 * Add one relationship edge, creating its target when values describe an entity.
 * @param options - Canonical definitions and transaction client.
 * @param context - Resolved collection context.
 * @param ownerId - Owning identity.
 * @param value - Creation values or persisted record.
 * @returns The affected relationship record.
 */
async function addRelationship(
  options: MutationOptions,
  context: CollectionContext,
  ownerId: string,
  value: unknown,
): Promise<MutationRecord> {
  const relationship = context.relationship
  const ownerField = context.ownerField
  if (!relationship || ownerField === undefined) {
    throw new MutationError('operation', 'Relationship-backed collection is unresolved')
  }
  const recordKeys = new Set([
    ...relationship.between.map(endpoint => endpoint.field),
    ...relationship.fields.map(field => field.name),
  ])
  let remoteId: string | undefined
  let entityValues: Record<string, unknown> | undefined
  let relationshipValues: Record<string, unknown> = {}
  if (isPersistedRelationship(value, relationship.name)) {
    relationshipValues = { ...(value as Record<string, unknown>) }
  } else if (isPersistedEntity(value, options.entities, context.target?.name)) {
    remoteId = String(value.id)
  } else if (isPlainRecord(value)) {
    const input = { ...value }
    const remote = context.remote
    const explicit = remote === undefined ? undefined : input[remote.field]
    if (explicit !== undefined) {
      remoteId = referenceIdentity(options.entities, remote.target, explicit)
      relationshipValues = omitKey(input, remote.field)
    } else {
      const relValues: Record<string, unknown> = {}
      const targetValues: Record<string, unknown> = {}
      for (const [name, entry] of Object.entries(input)) {
        if (recordKeys.has(name)) relValues[name] = entry
        else targetValues[name] = entry
      }
      relationshipValues = relValues
      if (Object.keys(targetValues).length > 0) entityValues = targetValues
    }
  } else {
    throw new MutationError('validation', 'Collection values must be plain objects or records')
  }

  const remote = context.remote
  if (remoteId === undefined && remote !== undefined) {
    const explicit = relationshipValues[remote.field]
    if (explicit !== undefined) {
      remoteId = referenceIdentity(options.entities, remote.target, explicit)
      relationshipValues = omitKey(relationshipValues, remote.field)
    }
  }
  if (remoteId === undefined && entityValues !== undefined) {
    const target = context.target
    if (!target) {
      throw new MutationError(
        'operation',
        `Relationship ${relationship.name} cannot create an entity target`,
      )
    }
    const concrete = requireConcrete(options.entities, target.name)
    const created = await createTarget(
      options,
      entityTarget(concrete),
      entityValues,
    ) as MutationRecord
    remoteId = created.id
  }
  if (remoteId === undefined) {
    throw new MutationError(
      'validation',
      `Collection value must identify ${context.remote?.field ?? 'the related record'}`,
    )
  }
  if (!remote) {
    throw new MutationError('operation', 'Relationship-backed collection has no remote endpoint')
  }
  const relationshipInput: Record<string, unknown> = {
    ...relationshipValues,
    [ownerField]: ownerId,
    [remote.field]: remoteId,
  }
  const created = await createTarget(
    options,
    relationshipTarget(relationship),
    relationshipInput,
  ) as MutationRecord
  if (context.viaFilter !== undefined) {
    const matches = await selectRelationshipMatches(
      options,
      relationship,
      context.viaFilter,
      { column: `${ownerField}.id`, value: ownerId },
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
  return created as MutationRecord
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
  const context = collectionContext(options, owner, ownerId, collection)
  return withMutationSavepoint(options.sql, async () => {
    const items: MutationRecord[] = []
    for (const value of values) {
      if (context.reference) {
        const removed = await removeReference(options, context, ownerId, value)
        if (removed) items.push(removed)
      } else {
        const removed = await removeRelationshipValue(options, context, ownerId, value)
        items.push(...removed)
      }
    }
    return collectionResult(options, owner, ownerId, collection, items)
  })
}

/**
 * Remove one reference association without deleting its entity.
 * @param options - Canonical definitions and transaction client.
 * @param context - Resolved collection context.
 * @param ownerId - Owning identity.
 * @param value - Persisted record or identity.
 * @returns The pre-removal snapshot, or undefined when nothing matched.
 */
async function removeReference(
  options: MutationOptions,
  context: CollectionContext,
  ownerId: string,
  value: unknown,
): Promise<MutationRecord | undefined> {
  const target = context.target
  const reference = context.reference
  if (!target || !reference) {
    throw new MutationError('operation', 'Reference-backed collection is unresolved')
  }
  const id = identityFromValue(value)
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
 * @param context - Resolved collection context.
 * @param ownerId - Owning identity.
 * @param value - Persisted record, relationship record, or identity.
 * @returns Removed relationship snapshots.
 */
async function removeRelationshipValue(
  options: MutationOptions,
  context: CollectionContext,
  ownerId: string,
  value: unknown,
): Promise<readonly MutationRecord[]> {
  const relationship = context.relationship
  const ownerField = context.ownerField
  const remote = context.remote
  if (!relationship || ownerField === undefined || !remote) {
    throw new MutationError('operation', 'Relationship-backed collection is unresolved')
  }
  const scope = { column: `${ownerField}.id`, value: ownerId }
  const relationshipEndpoints = persistedRelationshipEndpoints(value, relationship)
  if (relationshipEndpoints !== undefined) {
    const endpoints = relationshipEndpoints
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
      context.viaFilter,
    )
    return removed.records ?? []
  }
  const id = identityFromValue(value)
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
    context.viaFilter,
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
  const context = collectionContext(options, owner, ownerId, collection)
  return withMutationSavepoint(options.sql, async () => {
    const items: MutationRecord[] = []
    if (context.reference) {
      const target = context.target
      const reference = context.reference
      if (!target || !reference) {
        throw new MutationError('operation', 'Reference-backed collection is unresolved')
      }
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
      const relationship = context.relationship
      const ownerField = context.ownerField
      if (!relationship || ownerField === undefined) {
        throw new MutationError('operation', 'Relationship-backed collection is unresolved')
      }
      const removed = await removeTarget(
        options,
        relationshipTarget(relationship),
        {},
        { column: `${ownerField}.id`, value: ownerId },
        true,
        context.viaFilter,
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
  const context = collectionContext(options, owner, ownerId, collection)
  const items: MutationRecord[] = []
  if (context.reference) {
    const target = context.target
    const reference = context.reference
    if (!target || !reference) {
      throw new MutationError('operation', 'Reference-backed collection is unresolved')
    }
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
    const relationship = context.relationship
    const ownerField = context.ownerField
    if (!relationship || ownerField === undefined) {
      throw new MutationError('operation', 'Relationship-backed collection is unresolved')
    }
    const edited = await editTarget(
      options,
      relationshipTarget(relationship),
      filter,
      changes,
      { column: `${ownerField}.id`, value: ownerId },
      true,
      false,
      context.viaFilter,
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
    projectionBudget: {
      paths: Number.MAX_SAFE_INTEGER,
      work: Number.MAX_SAFE_INTEGER,
    },
    where: { id: ownerId },
  })
  const rows = await execute(sql, { sql: compiled.sql, values: compiled.values })
  const [row] = rows
  const envelope = row === undefined
    ? undefined
    : compiled.hydrate(row)[collection.name] as { readonly $total?: number } | undefined
  return envelope?.$total ?? 0
}

/**
 * Whether a value is a compatible persisted entity record.
 * @param value - Candidate value.
 * @param entities - Canonical definitions.
 * @param target - Expected target entity, when known.
 * @returns Whether the value is a persisted record.
 */
function isPersistedEntity(
  value: unknown,
  entities: EntityDefinitions,
  target?: string,
): value is MutationRecord & { readonly id: string } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const metadata = recordMetadata(value)
  if (metadata?.kind === 'relationship') return false
  const record = value as Record<string, unknown>
  if (typeof record.id !== 'string') return false
  const entity = typeof record.entity === 'string'
    ? record.entity
    : metadata?.kind === 'entity' ? metadata.name : undefined
  if (entity === undefined || !entities.entity(entity)) return false
  if (target !== undefined && !entities.isA(entity, target)) return false
  return true
}

/**
 * Whether a value is a persisted relationship record.
 * @param value - Candidate value.
 * @param name - Relationship name.
 * @returns Whether the value is a relationship record.
 */
function isPersistedRelationship(
  value: unknown,
  name: string,
): value is MutationRecord {
  const metadata = recordMetadata(value)
  return metadata?.kind === 'relationship' && metadata.name === name
}

/**
 * Resolve a persisted relationship record's composite endpoints.
 * @param value - Candidate relationship record.
 * @param relationship - Target relationship.
 * @returns Endpoint identities, or undefined when the value is not a record.
 */
function persistedRelationshipEndpoints(
  value: unknown,
  relationship: RelationshipDefinition,
): readonly string[] | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const metadata = recordMetadata(value)
  const record = value as Record<string, unknown>
  if (
    metadata !== undefined
    && (metadata.kind !== 'relationship' || metadata.name !== relationship.name)
  ) {
    return undefined
  }
  const endpoints: string[] = []
  for (const endpoint of relationship.between) {
    const identity = record[endpoint.field]
    if (typeof identity !== 'string') return undefined
    endpoints.push(identity)
  }
  return endpoints
}

/**
 * Resolve one identity or persisted record to an identity string.
 * @param value - Identity string or record.
 * @returns The identity, when present.
 */
function identityFromValue(value: unknown): string | undefined {
  if (typeof value === 'string' && value.length > 0) return value
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  return typeof record.id === 'string' ? record.id : undefined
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
  if (typeof value === 'string') return value.length === 0 ? undefined : value
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  if (typeof record.id !== 'string' || record.id.length === 0) return undefined
  const metadata = recordMetadata(value)
  const entity = typeof record.entity === 'string'
    ? record.entity
    : metadata?.kind === 'entity' ? metadata.name : undefined
  if (entity === undefined) return undefined
  if (target !== 'Entity' && !entities.isA(entity, target)) return undefined
  return record.id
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
