import { isISOCalendarDate } from '../functions/isISOCalendarDate'
import { FieldType } from './FieldType'
import { Operator } from './Operator'
import type { QueryComparison, QueryLiteral } from './QueryParser'
import type { IdentityFormat, ScalarArrayElementDefinition } from './ScalarField'
import { isPlainRecord, normalizeScalar } from './ScalarNormalization'

/** Metadata needed to normalize a scalar predicate, independently of storage. */
export interface ScalarQueryField {
  readonly format?: IdentityFormat,
  readonly name: string,
  readonly type: FieldType,
}

/** A canonical comparison filter. */
export interface ComparisonFilter {
  /** Root entity field name. */
  readonly field: string,
  /** Comparison operator identity. */
  readonly operator: Operator.Comparison,
  /** Comparison value. */
  readonly value: unknown,
}

/** A canonical logical filter group. */
export interface LogicalFilter {
  /** Child filters. */
  readonly filters: readonly Filter[],
  /** Logical operator identity. */
  readonly operator: Operator.Logical,
}

/** A canonical collection comparison filter. */
export interface CollectionFilter {
  /** Collection navigation name. */
  readonly field: string,
  /** Independent member requirements, or empty for an emptiness test. */
  readonly filters: readonly Filter[],
  /** Collection comparison identity. */
  readonly operator:
    | Operator.Collection.All
    | Operator.Comparison.Contains
    | Operator.Comparison.Empty,
}

/** Canonical field name for the authenticated-actor sentinel. */
export const ACTOR_FIELD_NAME = '$me'

/** A canonical right-hand field reference inside a comparison. */
export interface FieldOperand {
  /** Canonical logical path to the referenced field. */
  readonly $field: string,
}

/** A canonical serializable where filter. */
export type Filter = CollectionFilter | ComparisonFilter | LogicalFilter

/**
 * Whether an operand is a canonical field reference.
 * @param value - Candidate operand.
 * @returns `true` for a field-reference operand.
 */
export function isFieldOperand(value: unknown): value is FieldOperand {
  return isPlainRecord(value)
    && Object.keys(value).length === 1
    && typeof value.$field === 'string'
}

/**
 * Whether an operand is the canonical actor sentinel.
 * @param value - Candidate operand.
 * @returns `true` for `$me`.
 */
export function isActorOperand(value: unknown): boolean {
  return value === ACTOR_FIELD_NAME
}

/** Maximum number of elements accepted in one array operand. */
export const MAX_ARRAY_OPERAND = 128

/** Scalar field types that support equality. */
export const SCALAR_FIELD_TYPES = new Set<FieldType>([
  FieldType.Boolean,
  FieldType.Date,
  FieldType.Enum,
  FieldType.ID,
  FieldType.Number,
  FieldType.String,
  FieldType.Timestamp,
])
/** Ordered scalar field types. */
export const RANGE_FIELD_TYPES = new Set<FieldType>([
  FieldType.Date,
  FieldType.ID,
  FieldType.Number,
  FieldType.String,
  FieldType.Timestamp,
])

/**
 * Validate a calendar date shared by JavaScript and PostgreSQL.
 * @param value - Candidate date.
 * @returns Whether the date is a valid four-digit calendar date with a nonzero year.
 */
export function isQueryDate(value: unknown): value is string {
  return typeof value === 'string' && !value.startsWith('0000') && isISOCalendarDate(value)
}

/**
 * Whether a timestamp names an unambiguous instant at JavaScript precision.
 * @param value - Candidate timestamp.
 * @returns Whether the value is an ISO timestamp with explicit timezone.
 */
export function isQueryTimestamp(value: unknown): value is string {
  return typeof value === 'string'
    && /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:0\d|1[0-5]):[0-5]\d)$/
      .test(value)
    && isQueryDate(value.slice(0, 10))
    && Number.isFinite(Date.parse(value))
}

/** The operator contract shared by both query execution backends. */
export const scalarComparisonOperators = new Map<Operator.Comparison, {
  allowedFieldTypes: ReadonlySet<FieldType>,
  operand: (field: ScalarQueryField, raw: unknown) => unknown,
}>([
  [Operator.Comparison.Equal, {
    allowedFieldTypes: SCALAR_FIELD_TYPES,
    operand: (field, raw) => scalarOperand(field, Operator.Comparison.Equal, raw, true),
  }],
  [Operator.Comparison.NotEqual, {
    allowedFieldTypes: SCALAR_FIELD_TYPES,
    operand: (field, raw) => scalarOperand(field, Operator.Comparison.NotEqual, raw, true),
  }],
  [Operator.Comparison.Contains, {
    allowedFieldTypes: new Set([FieldType.String]),
    operand: rangeOperand(Operator.Comparison.Contains),
  }],
  [Operator.Comparison.In, { allowedFieldTypes: SCALAR_FIELD_TYPES, operand: inOperand }],
  ...[Operator.Comparison.GreaterThan, Operator.Comparison.GreaterThanOrEqual,
    Operator.Comparison.LessThan, Operator.Comparison.LessThanOrEqual].map(operator => (
    [operator, { allowedFieldTypes: RANGE_FIELD_TYPES, operand: rangeOperand(operator) }] as const
  )),
])

/** Canonical scalar query semantics. */
export const ScalarPredicate = {
  /**
   * Expand an inclusive range into primitive comparisons.
   * @param field - Root entity field name.
   * @param lower - Inclusive lower bound, or null for an open bound.
   * @param upper - Inclusive upper bound, or null for an open bound.
   * @returns The canonical range filter.
   * @throws {Error} When both bounds are null.
   */
  between(field: string, lower: unknown, upper: unknown): Filter {
    if (lower === null && upper === null) throw new Error('Between requires at least one non-null bound')
    const filters: Filter[] = []
    if (lower !== null) {
      filters.push({ field, operator: Operator.Comparison.GreaterThanOrEqual, value: lower })
    }
    if (upper !== null) {
      filters.push({ field, operator: Operator.Comparison.LessThanOrEqual, value: upper })
    }
    return filters.length === 1 ? filters[0] as Filter : ScalarPredicate.logical(Operator.Logical.And, filters)
  },

  /**
   * Normalize a source-level scalar comparison before either execution backend sees it.
   * @param field - Resolved scalar field.
   * @param node - Parsed comparison.
   * @returns The canonical predicate.
   */
  comparison(field: ScalarQueryField, node: QueryComparison): Filter {
    const { operator, values } = node
    if (operator === Operator.Comparison.Empty) {
      assertValues(node, 0)
      if (field.type !== FieldType.String) {
        throw new Error(`Query operator "${operator}" is not valid for field "${field.name}"`)
      }
      return ScalarPredicate.emptyText(field.name)
    }
    if (operator === Operator.Comparison.Between) {
      if (!RANGE_FIELD_TYPES.has(field.type)) {
        throw new Error(`Query ${operator} is not valid for field "${field.name}"`)
      }
      assertValues(node, 2)
      const bounds = values.map(value => {
        if (value.kind === 'null') return null
        const raw = value.kind === 'field' ? { $field: value.value } : scalarLiteral(field, value)
        return scalarOperand(field, Operator.Comparison.GreaterThanOrEqual, raw, false)
      })
      return ScalarPredicate.between(field.name, bounds[0], bounds[1])
    }
    const definition = scalarComparisonOperators.get(operator)
    if (!definition?.allowedFieldTypes.has(field.type)) {
      throw new Error(`Query operator "${operator}" is not valid for field "${field.name}"`)
    }
    assertValues(node, 1)
    const raw = values[0]
    let value: unknown
    if (operator === Operator.Comparison.In) {
      if (raw.kind !== 'array') {
        throw new Error(`Query operator "${operator}" requires an array list for "${field.name}"`)
      }
      value = definition.operand(field, raw.value.map(element => inElement(field, element)))
    } else {
      value = definition.operand(field, raw.kind === 'field' ? { $field: raw.value } : scalarLiteral(field, raw))
    }
    if (operator === Operator.Comparison.NotEqual) return ScalarPredicate.notEqual(field.name, value)
    return { field: field.name, operator, value }
  },

  /**
   * Build the canonical empty-text comparison.
   * @param field - The string field name.
   * @returns The canonical empty-string or null predicate.
   */
  emptyText(field: string): Filter {
    return ScalarPredicate.logical(Operator.Logical.Or, [
      { field, operator: Operator.Comparison.Equal, value: null },
      { field, operator: Operator.Comparison.Equal, value: '' },
    ])
  },

  /**
   * Build a validated logical filter group.
   * @param operator - Logical operator identity.
   * @param filters - Child filters.
   * @returns The logical filter group.
   * @throws {Error} When the operator's child count is invalid.
   */
  logical(operator: Operator.Logical, filters: readonly Filter[]): LogicalFilter {
    if (operator === Operator.Logical.Not && filters.length !== 1) {
      throw new Error(`Query ${Operator.Logical.Not} requires exactly one filter`)
    }
    if (operator !== Operator.Logical.Not && filters.length === 0) {
      throw new Error(`Query ${operator} requires a non-empty filters array`)
    }
    return { filters, operator }
  },

  /**
   * Negate one filter.
   * @param filter - Filter to negate.
   * @returns The one-child `Not` group.
   */
  not(filter: Filter): LogicalFilter {
    return ScalarPredicate.logical(Operator.Logical.Not, [filter])
  },

  /**
   * Expand a not-equal comparison into `Not(Equal)`.
   * @param field - Root entity field name.
   * @param value - Value that must not match.
   * @returns The canonical negated equality filter.
   */
  notEqual(field: string, value: unknown): LogicalFilter {
    return ScalarPredicate.not({ field, operator: Operator.Comparison.Equal, value })
  },
}

/**
 * Require one comparison's source argument count.
 * @param node - Comparison syntax expression.
 * @param count - Required argument count.
 */
export function assertValues(node: QueryComparison, count: number): void {
  if (node.values.length !== count) {
    throw new Error(`Query operator "${node.operator}" requires ${count} value(s)`)
  }
}

/**
 * Convert one scalar syntax literal using its target field.
 * @param field - Target scalar field.
 * @param node - Scalar syntax literal.
 * @returns The typed scalar value.
 */
export function scalarLiteral(field: ScalarQueryField, node: QueryLiteral): unknown {
  if (node.kind === 'array' || node.kind === 'object' || node.kind === 'field') {
    throw new Error(`Query operand for "${field.name}" must be a scalar literal`)
  }
  if (field.type === FieldType.Enum) {
    if (node.kind === 'string') return node.value
    invalidOperand(field)
  }
  if (node.kind === 'null') return null

  if (field.type === FieldType.ID) {
    if (node.kind === 'number') return node.raw
    if (node.kind === 'string') return node.value
  }

  if (field.type === FieldType.Number && node.kind === 'number') {
    const value = Number(node.raw)
    if (Number.isFinite(value)) return value
  }

  if (field.type === FieldType.Boolean && node.kind === 'boolean') return node.value

  if (
    (field.type === FieldType.Date
      || field.type === FieldType.String
      || field.type === FieldType.Timestamp)
    && node.kind === 'string'
  ) {
    if (field.type === FieldType.Date && !isQueryDate(node.value)) invalidOperand(field)
    if (field.type === FieldType.Timestamp && !isQueryTimestamp(node.value)) invalidOperand(field)
    return node.value
  }

  throw new Error(`Query operand for "${field.name}" is not a valid ${field.type.toLowerCase()} value`)
}

/**
 * Convert one source element of a scalar membership list.
 * @param field - Target scalar field.
 * @param node - Element syntax literal.
 * @returns The typed scalar value, or null so the canonical operand validator rejects it.
 */
function inElement(field: ScalarQueryField, node: QueryLiteral): unknown {
  if (node.kind === 'null') return null
  if (node.kind === 'array' || node.kind === 'object' || node.kind === 'field') {
    throw new Error(`Query operand for "${field.name}" must be a scalar literal`)
  }
  if (field.type === FieldType.Enum) {
    if (node.kind !== 'string') {
      throw new Error(`Query operand for "${field.name}" is not a valid enum value`)
    }
    return node.value
  }
  return scalarLiteral(field, node)
}

/**
 * Build one ordered-comparison operand strategy.
 * @param operator - Range operator identity.
 * @returns The operand strategy for that operator.
 */
export function rangeOperand(
  operator: Operator.Comparison,
): (field: ScalarQueryField, raw: unknown) => unknown {
  return (field, raw) => scalarOperand(field, operator, raw, false)
}

/**
 * Validate scalar query values before execution, without changing write normalization.
 * @param field - The resolved field.
 * @param value - Candidate operand.
 * @returns The canonical scalar, or undefined for an invalid operand.
 */
function normalizeQueryScalar(field: ScalarQueryField, value: unknown) {
  if (field.type === FieldType.Date && !isQueryDate(value)) return undefined
  if (field.type === FieldType.Timestamp && !(value instanceof Date) && !isQueryTimestamp(value)) return undefined
  return normalizeScalar(field as ScalarArrayElementDefinition, value)
}

/**
 * Normalize one scalar operand against its field.
 * @param field - Target scalar field.
 * @param operator - Comparison operator identity.
 * @param raw - Raw operand.
 * @param allowNull - Whether null is a valid equality operand.
 * @returns The normalized scalar or field-reference operand.
 */
export function scalarOperand(
  field: ScalarQueryField,
  operator: Operator.Comparison,
  raw: unknown,
  allowNull: boolean,
): unknown {
  if (raw === undefined) throw new Error(`Query operand for "${field.name}" must not be undefined`)
  if (field.name === ACTOR_FIELD_NAME) {
    if (allowNull && raw === null) return null
    throw new Error('Query operand for "$me" must compare actor presence with null')
  }
  if (isFieldOperand(raw)) {
    if (operator === Operator.Comparison.Contains) {
      throw new Error(`Query operator "${operator}" does not accept a field reference operand`)
    }
    assertFieldPath(raw.$field)
    return { $field: raw.$field }
  }
  if (raw === ACTOR_FIELD_NAME) {
    if (field.type === FieldType.ID) return raw
    throw new Error('Query operand "$me" is only valid for identity fields')
  }
  if (field.type === FieldType.Enum) {
    if (typeof raw !== 'string') invalidOperand(field)
    return raw
  }
  if (raw === null) {
    if (allowNull) return null
    throw new Error(`Query operand for "${field.name}" must not be null`)
  }
  const normalized = normalizeQueryScalar(field, raw)
  if (normalized === undefined) invalidOperand(field)
  return normalized
}

/**
 * Normalize one scalar membership operand.
 * @param field - Target scalar field.
 * @param raw - Raw array operand.
 * @returns Normalized element values in operand order.
 * @throws {Error} When the list shape or an element is invalid.
 */
export function inOperand(field: ScalarQueryField, raw: unknown): unknown {
  if (field.name === ACTOR_FIELD_NAME) {
    throw new Error('Query operand for "$me" must compare actor presence with null')
  }
  if (!Array.isArray(raw)) {
    throw new Error(`Query operator "${Operator.Comparison.In}" requires an array operand for "${field.name}"`)
  }
  if (raw.length === 0) {
    throw new Error(`Query operator "${Operator.Comparison.In}" requires a non-empty array operand for "${field.name}"`)
  }
  if (raw.length > MAX_ARRAY_OPERAND) {
    throw new Error(`Array operand for "${field.name}" exceeds the maximum of ${MAX_ARRAY_OPERAND} elements`)
  }
  return raw.map(value => {
    if (value === null) {
      throw new Error(`Query ${Operator.Comparison.In} operands for "${field.name}" cannot contain null`)
    }
    if (Array.isArray(value)) {
      throw new Error(
        `Query ${Operator.Comparison.In} operands for "${field.name}" must contain only scalar values`,
      )
    }
    if (isFieldOperand(value)) {
      throw new Error(
        `Query ${Operator.Comparison.In} operands for "${field.name}" must not contain field references`,
      )
    }
    if (value === ACTOR_FIELD_NAME) {
      if (field.type === FieldType.ID) return value
      throw new Error('Query operand "$me" is only valid for identity fields')
    }
    if (field.type === FieldType.Enum) {
      if (typeof value !== 'string') invalidOperand(field)
      return value
    }
    const normalized = normalizeQueryScalar(field, value)
    if (normalized === undefined) invalidOperand(field)
    return normalized
  })
}

/**
 * Throw the standard operand error.
 * @param field - Field whose operand is invalid.
 * @param field.name - Field name used in the diagnostic.
 * @param field.type - Field type used in the diagnostic.
 * @throws {Error} Always, naming the invalid operand.
 */
export function invalidOperand(field: { readonly name: string, readonly type: string }): never {
  throw new Error(`Query operand for "${field.name}" is not a valid ${field.type.toLowerCase()} value`)
}

/**
 * Require a syntactically valid field-reference path.
 * @param path - Candidate logical path.
 * @throws {Error} When the path is empty or has an empty segment.
 */
export function assertFieldPath(path: string): void {
  if (path.split('.').some(segment => segment.length === 0)) {
    throw new Error(`Query field reference "${path}" is not a valid path`)
  }
}
