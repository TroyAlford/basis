import { Operator } from '../../utilities/query/Operator'
import type { ComparisonFilter, Filter } from '../../utilities/query/ScalarPredicate'
import { ACTOR_FIELD_NAME, assertFieldPath, invalidOperand, isFieldOperand, MAX_ARRAY_OPERAND, SCALAR_FIELD_TYPES, scalarComparisonOperators, scalarOperand, ScalarPredicate } from '../../utilities/query/ScalarPredicate'
import type { ArrayFieldDefinition, EntityDefinition, QueryFieldDefinition, ScalarFieldDefinition } from './EntityDefinitions'
import { FieldType } from './FieldType'
import { isPlainRecord, normalizeJSON, normalizeScalar } from './ScalarNormalization'

export type { CollectionFilter, ComparisonFilter, FieldOperand } from '../../utilities/query/ScalarPredicate'
export type { Filter, LogicalFilter } from '../../utilities/query/ScalarPredicate'
export { ACTOR_FIELD_NAME, isActorOperand, isFieldOperand } from '../../utilities/query/ScalarPredicate'

/** Entity-shaped context used to normalize a collection's inner predicates. */
export interface CollectionFilterScope {
  /** Nested native-array navigations available to members. */
  readonly array?: ArrayResolver,
  /** Nested collection navigations available to members. */
  readonly collection?: CollectionResolver,
  /** Related item entity type. */
  readonly definition: EntityDefinition,
  /** Resolve one inner value field or path. */
  readonly field: (name: string) => QueryFieldDefinition,
}

/** Resolve a collection navigation for filter normalization. */
export type CollectionResolver = (name: string) => CollectionFilterScope | undefined

/** Entity-shaped context used to normalize a native-array member predicate. */
export interface ArrayFilterScope {
  /** Native array field. */
  readonly field: ArrayFieldDefinition,
  /** Scalar element definition. */
  readonly member: ScalarFieldDefinition,
}

/** Resolve a native array for filter normalization. */
export type ArrayResolver = (name: string) => ArrayFilterScope | undefined

/** The synthetic identity field used by actor-presence predicates. */
export const ACTOR_FIELD: ScalarFieldDefinition = Object.freeze({
  name: ACTOR_FIELD_NAME,
  type: 'ID' as FieldType.ID,
})

/** Primitive comparison operators retained in the canonical filter tree. */
const BASE_COMPARISON_OPERATORS = new Set<Operator.Comparison>([
  Operator.Comparison.Contains,
  Operator.Comparison.Equal,
  Operator.Comparison.In,
  Operator.Comparison.Overlaps,
  Operator.Comparison.SequenceEqual,
  Operator.Comparison.GreaterThan,
  Operator.Comparison.GreaterThanOrEqual,
  Operator.Comparison.LessThan,
  Operator.Comparison.LessThanOrEqual,
])

/** Scalar and native-array fields that support equality. */
const EQUAL_FIELD_TYPES = new Set<FieldType>([...SCALAR_FIELD_TYPES, FieldType.Array])
/** Native-array fields. */
const ARRAY_FIELD_TYPES = new Set<FieldType>([FieldType.Array])
/** Fields that support substring or membership containment. */
const CONTAINS_FIELD_TYPES = new Set<FieldType>([
  FieldType.Array,
  FieldType.JSON,
  FieldType.String,
])
/** The canonical operand and field-type contract for one comparison operator. */
export interface ComparisonOperatorDefinition {
  /** Field types the operator supports. */
  readonly allowedFieldTypes: ReadonlySet<FieldType>,
  /** Validate and normalize one raw operand. */
  readonly operand: (field: QueryFieldDefinition, raw: unknown) => unknown,
}

/**
 * The authoritative comparison-operator contract.
 *
 * SQL compilation supplies only the physical renderer; field-type
 * compatibility and operand semantics live here.
 */
const comparisonOperators = new Map<Operator.Comparison, ComparisonOperatorDefinition>([
  ...scalarComparisonOperators,
  [Operator.Comparison.Equal, { allowedFieldTypes: EQUAL_FIELD_TYPES, operand: equalOperand }],
  [Operator.Comparison.NotEqual, { allowedFieldTypes: EQUAL_FIELD_TYPES, operand: notEqualOperand }],
  [Operator.Comparison.SequenceEqual, {
    allowedFieldTypes: ARRAY_FIELD_TYPES,
    operand: sequenceEqualOperand,
  }],
  [Operator.Comparison.Contains, {
    allowedFieldTypes: CONTAINS_FIELD_TYPES,
    operand: containsOperand,
  }],
  [Operator.Comparison.Overlaps, { allowedFieldTypes: ARRAY_FIELD_TYPES, operand: overlapsOperand }],
  [Operator.Comparison.Empty, { allowedFieldTypes: ARRAY_FIELD_TYPES, operand: emptyOperand }],

])

/** Read the authoritative comparison-operator contract. */
export const ComparisonOperators = {
  /**
   * Return one operator's contract.
   * @param operator - Comparison operator identity.
   * @returns The contract, or undefined when unsupported.
   */
  definition(operator: Operator.Comparison): ComparisonOperatorDefinition | undefined {
    return comparisonOperators.get(operator)
  },

  /**
   * Whether a field supports one comparison operator.
   * @param field - Candidate query field.
   * @param operator - Comparison operator identity.
   * @returns `true` when the operator accepts the field type.
   */
  supports(field: QueryFieldDefinition, operator: Operator.Comparison): boolean {
    return comparisonOperators.get(operator)?.allowedFieldTypes.has(field.type) ?? false
  },
}

/**
 * Normalize structured and source-level shorthand into canonical predicates.
 *
 * This is the shared semantic expansion owner. SQL rendering and parameter
 * binding belong to the SQL construction owner.
 */
export const Predicate = {
  /**
   * Build canonical native-array containment for a scalar field or actor member.
   * @param field - Native array field.
   * @param operand - Scalar field reference or actor sentinel.
   * @param resolve - Resolve a logical field or path.
   * @returns The canonical `$contains` comparison filter.
   * @throws {Error} When the member is not a compatible scalar field.
   */
  arrayContains(
    field: ArrayFieldDefinition,
    operand: unknown,
    resolve: (name: string) => QueryFieldDefinition,
  ): ComparisonFilter {
    assertArrayMember(field, operand, resolve)
    return {
      field: field.name,
      operator: Operator.Comparison.Contains,
      value: operand === ACTOR_FIELD_NAME ? [ACTOR_FIELD_NAME] : operand,
    }
  },

  between: ScalarPredicate.between,

  /**
   * Expand the empty-string comparison into canonical equality nodes.
   * @param entity - Entity whose field is referenced.
   * @param field - String field definition.
   * @returns `Or(Equal(null), Equal(''))`.
   * @throws {Error} When the field is not a string.
   */
  empty(entity: EntityDefinition, field: QueryFieldDefinition): Filter {
    if (field.type === FieldType.Array) {
      return { field: field.name, operator: Operator.Comparison.Empty, value: null }
    }
    if (field.type !== FieldType.String) {
      throw new Error(
        `Query operator "${Operator.Comparison.Empty}" is not valid for field "${entity.name}.${field.name}"`,
      )
    }
    return ScalarPredicate.emptyText(field.name)
  },

  /**
   * Require a field from an entity definition.
   * @param entity - Entity whose fields are referenced.
   * @param name - Root field name.
   * @returns The scalar field definition.
   * @throws {Error} When the field is unknown or is an entity reference.
   */
  field(entity: EntityDefinition, name: string): QueryFieldDefinition {
    if (name === ACTOR_FIELD_NAME) return ACTOR_FIELD
    const field = entity.fields.find(candidate => candidate.name === name)
    if (!field) throw new Error(`Unknown field "${entity.name}.${name}"`)
    if (field.type === FieldType.Entity) {
      return { name: field.column, type: FieldType.ID }
    }
    if (field.type === FieldType.Collection) {
      throw new Error(
        `Query field "${entity.name}.${name}" is a collection navigation; ` +
        'navigation fields cannot be used in predicates or ordering',
      )
    }
    if (field.type === FieldType.Inverse) {
      throw new Error(
        `Query field "${entity.name}.${name}" is an inverse navigation; ` +
        'navigation fields cannot be used in predicates or ordering',
      )
    }
    return field
  },

  /**
   * Lower the inverse membership spelling into canonical native-array containment.
   *
   * `member $in arrayField` is the same predicate as `arrayField $contains member`.
   * Relationship collections keep their existing scoped `$contains` form.
   * @param leftPath - Original left-hand field path.
   * @param left - Resolved left-hand field.
   * @param rightPath - Right-hand field path that must resolve to a native array.
   * @param resolve - Resolve a logical field or path.
   * @returns The canonical `$contains` comparison filter.
   * @throws {Error} When the right-hand side is not a compatible native array.
   */
  invertMembership(
    leftPath: string,
    left: QueryFieldDefinition,
    rightPath: string,
    resolve: (name: string) => QueryFieldDefinition,
  ): ComparisonFilter {
    let right: QueryFieldDefinition
    try {
      right = resolve(rightPath)
    } catch {
      throw new Error(
        `Query operator "${Operator.Comparison.In}" requires a literal list or native array field; ` +
        `"${rightPath}" is not a native array`,
      )
    }
    if (right.type !== FieldType.Array) {
      throw new Error(
        `Query operator "${Operator.Comparison.In}" requires a literal list or native array field; ` +
        `"${rightPath}" is not a native array`,
      )
    }
    const member = left.name === ACTOR_FIELD_NAME
      ? ACTOR_FIELD_NAME
      : { $field: leftPath }
    return Predicate.arrayContains(right, member, resolve)
  },

  logical: ScalarPredicate.logical,

  /**
   * Normalize a where input.
   * @param entity - Entity whose fields are referenced.
   * @param input - A single-field equality shorthand or an explicit filter.
   * @param resolve - Resolve a logical field or path to its scalar definition.
   * @param collection - Resolve collection navigations to related-item metadata.
   * @param array - Resolve native arrays to member metadata.
   * @returns The canonical filter, or null for an empty object.
   * @throws {Error} When the input shape, field, or operator is invalid.
   */
  normalize(
    entity: EntityDefinition,
    input: Filter | Readonly<Record<string, unknown>>,
    resolve: (name: string) => QueryFieldDefinition = name => Predicate.field(entity, name),
    collection?: CollectionResolver,
    array?: ArrayResolver,
  ): Filter | null {
    if (!isPlainRecord(input)) throw new Error('Query where must be a plain object')
    if (Object.hasOwn(input, 'operator')) return explicit(entity, input, resolve, collection, array)
    return shorthand(entity, input, resolve)
  },

  not: ScalarPredicate.not,

  notEqual: ScalarPredicate.notEqual,

  /**
   * Validate and normalize one comparison operand against its field.
   * @param field - Target value field.
   * @param operator - Comparison operator identity.
   * @param raw - Raw structured or source operand.
   * @returns The canonical scalar, array, or JSON operand.
   * @throws {Error} When the operand is incompatible with the field.
   */
  operand(
    field: QueryFieldDefinition,
    operator: Operator.Comparison,
    raw: unknown,
  ): unknown {
    const definition = ComparisonOperators.definition(operator)
    if (!definition) throw new Error(`Query operator "${operator}" is not supported`)
    if (!definition.allowedFieldTypes.has(field.type)) {
      throw new Error(`Query operator "${operator}" is not valid for field "${field.name}"`)
    }
    return definition.operand(field, raw)
  },

  /**
   * Build a canonical universal collection predicate.
   *
   * The `All` operator remains explicit so eligibility lowering can guard the
   * member predicate and SQL can compile a universal counterexample without
   * confusing it with an authored `Not(Contains(Not(P)))`.
   * @param field - Collection navigation name.
   * @param filters - Exactly one member requirement.
   * @returns The canonical universal collection filter.
   * @throws {Error} When the requirement count is not one.
   */
  universal(field: string, filters: readonly Filter[]): Filter {
    if (filters.length !== 1) {
      throw new Error('Query $all requires exactly one member predicate')
    }
    return {
      field,
      filters: [filters[0] as Filter],
      operator: Operator.Collection.All,
    }
  },
}

/**
 * Normalize a single-field equality shorthand object.
 * @param entity - Entity whose fields are referenced.
 * @param input - Shorthand object.
 * @param resolve - Resolve a logical field or path to its scalar definition.
 * @returns The comparison filter, or null for an empty object.
 */
function shorthand(
  entity: EntityDefinition,
  input: Readonly<Record<string, unknown>>,
  resolve: (name: string) => QueryFieldDefinition,
): Filter | null {
  const entries = Object.entries(input)
  if (entries.length === 0) return null
  if (entries.length > 1) {
    throw new Error(
      'Query shorthand must contain exactly one field; use Operator.Logical.And with filters for multiple conditions',
    )
  }

  const [field, value] = entries[0] as [string, unknown]
  resolve(field)
  return { field, operator: Operator.Comparison.Equal, value }
}

/**
 * Normalize an explicit operator-tagged filter node.
 * @param entity - Entity whose fields are referenced.
 * @param input - Explicit node input.
 * @param resolve - Resolve a logical field or path to its scalar definition.
 * @param collection - Resolve collection navigations to related-item metadata.
 * @param array - Resolve native arrays to member metadata.
 * @returns The canonical filter node.
 */
function explicit(
  entity: EntityDefinition,
  input: Readonly<Record<string, unknown>>,
  resolve: (name: string) => QueryFieldDefinition,
  collection?: CollectionResolver,
  array?: ArrayResolver,
): Filter {
  const operator = input.operator
  if (typeof operator !== 'string') throw new Error('Query operator must be a string')

  const collectionScope = typeof input.field === 'string'
    ? collection?.(input.field)
    : undefined
  if (collectionScope) {
    if (operator === Operator.Comparison.Empty) {
      const canonical = Array.isArray(input.filters) && input.filters.length === 0
      assertKeys(input, canonical ? ['field', 'filters', 'operator'] : ['field', 'operator'])
      return { field: input.field as string, filters: [], operator }
    }
    if (operator === Operator.Comparison.Contains || operator === Operator.Collection.All) {
      assertKeys(input, ['field', 'filters', 'operator'])
      if (!Array.isArray(input.filters) || input.filters.length === 0) {
        throw new Error(`Query ${operator} requires a non-empty filters array`)
      }
      const filters = input.filters.map(filter => (
        child(
          collectionScope.definition,
          operator,
          filter,
          collectionScope.field,
          collectionScope.collection,
          collectionScope.array,
        )
      ))
      if (operator === Operator.Collection.All) return Predicate.universal(input.field as string, filters)
      return {
        field: input.field as string,
        filters,
        operator,
      }
    }
    throw new Error(
      `Query operator "${operator}" is not valid for collection navigation "${input.field}"`,
    )
  }
  const arrayScope = typeof input.field === 'string'
    ? array?.(input.field)
    : undefined
  if (arrayScope && Array.isArray(input.filters)
    && (operator === Operator.Comparison.Contains || operator === Operator.Collection.All)) {
    assertKeys(input, ['field', 'filters', 'operator'])
    if (!Array.isArray(input.filters) || input.filters.length === 0) {
      throw new Error(`Query ${operator} requires a non-empty filters array`)
    }
    const member = arrayMemberField(arrayScope.member)
    const memberEntity = arrayMemberEntity(arrayScope.field, member)
    const filters = input.filters.map(filter => (
      child(memberEntity, operator, filter, name => arrayMemberResolver(name, member))
    ))
    if (operator === Operator.Collection.All) return Predicate.universal(input.field as string, filters)
    return { field: input.field as string, filters, operator }
  }
  if (operator === Operator.Collection.All) {
    throw new Error(`Unknown collection navigation "${String(input.field)}"`)
  }

  if (operator === Operator.Logical.And || operator === Operator.Logical.Or) {
    assertKeys(input, ['operator', 'filters'])
    if (!Array.isArray(input.filters) || input.filters.length === 0) {
      throw new Error(`Query ${operator} requires a non-empty filters array`)
    }
    return Predicate.logical(
      operator,
      input.filters.map(filter => child(entity, operator, filter, resolve, collection, array)),
    )
  }

  if (operator === Operator.Logical.Not) {
    assertKeys(input, ['operator', 'filters'])
    if (!Array.isArray(input.filters) || input.filters.length !== 1) {
      throw new Error(`Query ${Operator.Logical.Not} requires exactly one filter`)
    }
    return Predicate.not(child(entity, operator, input.filters[0], resolve, collection, array))
  }

  if (operator === Operator.Comparison.NotEqual) {
    assertKeys(input, ['operator', 'field', 'value'])
    const definition = requireField(entity, input, resolve)
    return Predicate.notEqual(
      definition.name,
      Predicate.operand(definition, Operator.Comparison.NotEqual, input.value),
    )
  }

  if (operator === Operator.Comparison.In) {
    assertKeys(input, ['operator', 'field', 'value'])
    const definition = requireField(entity, input, resolve)
    if (isFieldOperand(input.value)) {
      return Predicate.invertMembership(
        input.field as string,
        definition,
        input.value.$field,
        resolve,
      )
    }
    return {
      field: definition.name,
      operator,
      value: Predicate.operand(definition, operator, input.value),
    }
  }

  if (operator === Operator.Comparison.Contains) {
    const definition = requireField(entity, input, resolve)
    if (definition.type === FieldType.Array
      && (isFieldOperand(input.value) || input.value === ACTOR_FIELD_NAME)) {
      assertKeys(input, ['operator', 'field', 'value'])
      return Predicate.arrayContains(definition, input.value, resolve)
    }
  }

  if (operator === Operator.Comparison.Between) {
    assertKeys(input, ['operator', 'field', 'values'])
    const definition = requireField(entity, input, resolve)
    if (definition.type === FieldType.Array || definition.type === FieldType.JSON) {
      throw new Error(`Query ${Operator.Comparison.Between} is not valid for field "${definition.name}"`)
    }
    if (!Array.isArray(input.values) || input.values.length !== 2) {
      throw new Error(`Query ${Operator.Comparison.Between} requires exactly two values`)
    }
    const [lower, upper] = input.values
    return Predicate.between(definition.name, lower, upper)
  }

  if (operator === Operator.Comparison.Empty) {
    const definition = requireField(entity, input, resolve)
    const canonical = definition.type === FieldType.Array
      && input.value === null
      && Object.hasOwn(input, 'value')
    assertKeys(input, canonical ? ['operator', 'field', 'value'] : ['operator', 'field'])
    return Predicate.empty(entity, definition)
  }

  if (!BASE_COMPARISON_OPERATORS.has(operator as Operator.Comparison)) {
    throw new Error(`Query operator "${operator}" is not supported`)
  }

  assertKeys(input, ['operator', 'field', 'value'])
  const definition = requireField(entity, input, resolve)
  return {
    field: definition.name,
    operator: operator as Operator.Comparison,
    value: Predicate.operand(definition, operator as Operator.Comparison, input.value),
  }
}

/**
 * Normalize one logical child.
 * @param entity - Entity whose fields are referenced.
 * @param operator - Parent logical operator identity.
 * @param filter - Child filter input.
 * @param resolve - Resolve a logical field or path to its scalar definition.
 * @param collection - Resolve collection navigations to related-item metadata.
 * @param array - Resolve native arrays to member metadata.
 * @returns The normalized child filter.
 */
function child(
  entity: EntityDefinition,
  operator: string,
  filter: unknown,
  resolve: (name: string) => QueryFieldDefinition,
  collection?: CollectionResolver,
  array?: ArrayResolver,
): Filter {
  if (!isPlainRecord(filter)) throw new Error(`Query ${operator} filters must be plain objects`)
  const normalized = Predicate.normalize(entity, filter, resolve, collection, array)
  if (!normalized) throw new Error(`Query ${operator} filters must be non-empty objects`)
  return normalized
}

/**
 * Require and return a field named by an explicit filter.
 * @param entity - Entity whose fields are referenced.
 * @param input - Explicit node input.
 * @param resolve - Resolve a logical field or path to its scalar definition.
 * @returns The field definition.
 */
function requireField(
  entity: EntityDefinition,
  input: Readonly<Record<string, unknown>>,
  resolve: (name: string) => QueryFieldDefinition,
): QueryFieldDefinition {
  if (typeof input.field !== 'string') throw new Error('Query comparison field must be a string')
  if (input.field === ACTOR_FIELD_NAME) return ACTOR_FIELD
  return resolve(input.field)
}

/**
 * Require an object's exact keys.
 * @param value - Object being checked.
 * @param keys - Required keys.
 */
function assertKeys(value: Readonly<Record<string, unknown>>, keys: readonly string[]): void {
  const actual = Object.keys(value).sort()
  const expected = [...keys].sort()
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new Error(`Query ${String(value.operator)} requires exactly ${keys.join(', ')}`)
  }
}

/**
 * Build the canonical synthetic entity for one array member predicate.
 * @param field - Native array field.
 * @param member - Canonical member field.
 * @returns A synthetic entity whose only field is the scoped member.
 */
export function arrayMemberEntity(
  field: ArrayFieldDefinition,
  member: ScalarFieldDefinition,
): EntityDefinition {
  return {
    abstract: false,
    collections: [],
    constraints: [],
    effectiveFields: [{ ...member, owner: 'Entity' }],
    fields: [member],
    inverseFields: [],
    name: field.name,
    parent: 'Entity',
    singularNavigations: [],
  }
}

/**
 * Build the canonical scoped member field.
 * @param member - Native array element definition.
 * @returns The member field named `@`.
 */
export function arrayMemberField(member: ScalarFieldDefinition): ScalarFieldDefinition {
  return { ...member, name: '@' }
}

/**
 * Resolve the only field allowed in a native-array member predicate.
 * @param name - Requested scoped path.
 * @param member - Canonical member field.
 * @returns The member field.
 */
export function arrayMemberResolver(
  name: string,
  member: ScalarFieldDefinition,
): ScalarFieldDefinition {
  if (name !== '@') throw new Error(`Unknown scoped member field "${name}"`)
  return member
}

/**
 * Normalize an equality operand.
 * @param field - Target field.
 * @param raw - Raw operand.
 * @returns The normalized operand.
 */
function equalOperand(field: QueryFieldDefinition, raw: unknown): unknown {
  return field.type === FieldType.Array
    ? arrayOperand(field, Operator.Comparison.Equal, raw)
    : scalarOperand(field, Operator.Comparison.Equal, raw, true)
}

/**
 * Normalize a not-equal operand before it lowers to `Not(Equal)`.
 * @param field - Target field.
 * @param raw - Raw operand.
 * @returns The normalized operand.
 */
function notEqualOperand(field: QueryFieldDefinition, raw: unknown): unknown {
  return field.type === FieldType.Array
    ? arrayOperand(field, Operator.Comparison.NotEqual, raw)
    : scalarOperand(field, Operator.Comparison.NotEqual, raw, true)
}

/**
 * Normalize a sequence-equality operand.
 * @param field - Target array field.
 * @param raw - Raw operand.
 * @returns The normalized element list.
 */
function sequenceEqualOperand(field: QueryFieldDefinition, raw: unknown): unknown {
  return arrayOperand(field as ArrayFieldDefinition, Operator.Comparison.SequenceEqual, raw)
}

/**
 * Normalize a containment operand.
 * @param field - Target array, JSON, or string field.
 * @param raw - Raw operand.
 * @returns The normalized operand.
 */
function containsOperand(field: QueryFieldDefinition, raw: unknown): unknown {
  if (field.type === FieldType.Array) {
    if (isFieldOperand(raw)) {
      assertFieldPath(raw.$field)
      return { $field: raw.$field }
    }
    if (raw === ACTOR_FIELD_NAME) {
      if (arrayItemField(field).type !== FieldType.ID) {
        throw new Error('Query operand "$me" is only valid for identity array members')
      }
      return [ACTOR_FIELD_NAME]
    }
    return arrayOperand(field, Operator.Comparison.Contains, raw, true)
  }
  if (field.type === FieldType.JSON) return normalizeJSON(raw, 'operand')
  return scalarOperand(field, Operator.Comparison.Contains, raw, false)
}

/**
 * Normalize an overlap operand.
 * @param field - Target array field.
 * @param raw - Raw operand.
 * @returns The normalized element list.
 */
function overlapsOperand(field: QueryFieldDefinition, raw: unknown): unknown {
  return arrayOperand(field as ArrayFieldDefinition, Operator.Comparison.Overlaps, raw)
}

/**
 * Normalize an empty operand.
 * @returns `null`; emptiness is decided by the physical renderer.
 */
function emptyOperand(): null {
  return null
}

/**
 * Assert that an operand is a compatible scalar member of a native array.
 * @param field - Native array field.
 * @param operand - Scalar field reference or actor sentinel.
 * @param resolve - Resolve a logical field or path.
 * @throws {Error} When the operand is not a compatible scalar member.
 */
function assertArrayMember(
  field: ArrayFieldDefinition,
  operand: unknown,
  resolve: (name: string) => QueryFieldDefinition,
): void {
  const item = arrayItemField(field)
  if (operand === ACTOR_FIELD_NAME) {
    if (item.type !== FieldType.ID) incompatibleArrayMember(field.name, ACTOR_FIELD_NAME)
    return
  }
  if (!isFieldOperand(operand)) {
    throw new Error(
      `Query operand for "${field.name}" must be a scalar field reference or $me`,
    )
  }
  const member = resolve(operand.$field)
  if (member.type !== item.type) incompatibleArrayMember(field.name, operand.$field)
  if (item.type === FieldType.ID
    && item.format !== undefined
    && member.format !== undefined
    && item.format !== member.format) {
    incompatibleArrayMember(field.name, operand.$field)
  }
}

/**
 * Throw the standard native-array member compatibility error.
 * @param field - Native array field name.
 * @param member - Referenced member path.
 * @throws {Error} Always.
 */
function incompatibleArrayMember(field: string, member: string): never {
  throw new Error(`Query membership operand "${member}" is not comparable with native array field "${field}"`)
}

/**
 * Normalize one array operand.
 * @param field - Native array field.
 * @param operator - Comparison operator identity.
 * @param raw - Raw scalar or array operand.
 * @param allowActor - Whether `$me` is valid for identity containment.
 * @returns Normalized element values in operand order.
 */
function arrayOperand(
  field: ArrayFieldDefinition,
  operator: Operator.Comparison,
  raw: unknown,
  allowActor = false,
): unknown {
  if (raw === null) {
    if (operator === Operator.Comparison.Equal || operator === Operator.Comparison.NotEqual) return null
    throw new Error(`Query operand for "${field.name}" must not be null`)
  }
  const allowScalar = operator === Operator.Comparison.Contains || operator === Operator.Comparison.Overlaps
  const values = Array.isArray(raw) ? raw : allowScalar ? [raw] : undefined
  if (!values) throw new Error(`Query operator "${operator}" requires an array operand for "${field.name}"`)
  if (values.length > MAX_ARRAY_OPERAND) {
    throw new Error(`Array operand for "${field.name}" exceeds the maximum of ${MAX_ARRAY_OPERAND} elements`)
  }
  const item = arrayItemField(field)
  return values.map(value => {
    if (value === null) throw new Error(`Array operands for "${field.name}" cannot contain null`)
    if (value === ACTOR_FIELD_NAME) {
      if (!allowActor) {
        throw new Error('Query operand "$me" is only valid for native-array containment')
      }
      if (item.type === FieldType.ID) return value
      throw new Error('Query operand "$me" is only valid for identity array members')
    }
    const normalized = normalizeScalar(item, value)
    if (normalized === undefined) invalidOperand(item)
    return normalized
  })
}

/**
 * Build the scalar definition for one array element.
 * @param field - Native array field.
 * @returns Its scalar element definition.
 */
export function arrayItemField(field: ArrayFieldDefinition): ScalarFieldDefinition {
  return {
    ...(field.items.format ? { format: field.items.format } : {}),
    name: field.name,
    type: field.items.type,
  }
}
