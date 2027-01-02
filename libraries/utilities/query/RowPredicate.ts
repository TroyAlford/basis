import { get } from '../functions/get'
import { FieldType } from './FieldType'
import { Operator } from './Operator'
import type { QueryExpression } from './QueryParser'
import { QueryParser } from './QueryParser'
import { comparableFieldType } from './ScalarField'
import type { Filter } from './ScalarPredicate'
import { isFieldOperand, isQueryDate, isQueryTimestamp, ScalarPredicate } from './ScalarPredicate'

/** Scalar types a local table can resolve without entity or actor context. */
export type RowFieldType =
  | FieldType.Boolean
  | FieldType.Date
  | FieldType.Enum
  | FieldType.Number
  | FieldType.String
  | FieldType.Timestamp

type Scalar = boolean | number | string | null
type MatchRow = (row: object) => boolean

/**
 * Project a row value to its canonical comparison representation.
 * @param value - The source value.
 * @param type - The declared scalar type.
 * @returns A scalar, or null for a missing or invalid value.
 */
export function rowScalar(value: unknown, type: RowFieldType): Scalar {
  switch (type) {
    case FieldType.String:
    case FieldType.Enum: return typeof value === 'string' ? value : null
    case FieldType.Boolean: return typeof value === 'boolean' ? value : null
    case FieldType.Number: return typeof value === 'number' && Number.isFinite(value) ? value : null
    case FieldType.Date: {
      if (value instanceof Date && Number.isFinite(value.getTime())) {
        const iso = value.toISOString()
        return iso.endsWith('T00:00:00.000Z') && isQueryDate(iso.slice(0, 10)) ? iso.slice(0, 10) : null
      }
      return isQueryDate(value) ? value : null
    }
    case FieldType.Timestamp:
      if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null
      return isQueryTimestamp(value) ? Date.parse(value) : null
    default: return null
  }
}

/**
 * Compile a client-side filter using the shared canonical scalar predicate.
 * @param source - Query-language predicate string.
 * @param fields - Scalar field names and their types.
 * @returns A predicate that evaluates an in-memory row.
 */
export function compileRowPredicate(source: string, fields: ReadonlyMap<string, RowFieldType>): MatchRow {
  const result = QueryParser.parse(source)
  if (result.diagnostics.length) throw new Error(result.diagnostics[0].message)
  if (!result.expression) return () => true
  return compile(normalize(result.expression, fields), fields)
}

/**
 * Resolve local field metadata and delegate semantic lowering.
 * @param node - The parsed expression.
 * @param fields - Declared scalar fields.
 * @returns The canonical predicate.
 */
function normalize(node: QueryExpression, fields: ReadonlyMap<string, RowFieldType>): Filter {
  switch (node.kind) {
    case 'group': return normalize(node.expression, fields)
    case 'collection': throw new Error('Collection predicates require a server-backed table')
    case 'logical': return ScalarPredicate.logical(node.operator, node.filters.map(filter => normalize(filter, fields)))
    case 'comparison': {
      const type = fields.get(node.field)
      if (!type) throw new Error(`Unknown local field: ${node.field}`)
      return ScalarPredicate.comparison({ name: node.field, type }, node)
    }
    default: throw new Error('Unsupported local predicate')
  }
}

/**
 * Compile a canonical predicate to local execution. The parser and operator
 * contract own validation and shorthand; this function owns only evaluation.
 * @param filter - The canonical filter.
 * @param fields - Declared scalar fields.
 * @returns The compiled row predicate.
 */
function compile(filter: Filter, fields: ReadonlyMap<string, RowFieldType>): MatchRow {
  if ('filters' in filter) {
    if ('field' in filter) throw new Error('Collection predicates require a server-backed table')
    const filters = filter.filters.map(child => compile(child, fields))
    switch (filter.operator) {
      case Operator.Logical.And: return row => filters.every(match => match(row))
      case Operator.Logical.Or: return row => filters.some(match => match(row))
      case Operator.Logical.Not: return row => !filters[0](row)
    }
  } else {
    const { field, operator, value } = filter
    const type = fields.get(field) as RowFieldType
    const read = (row: object) => rowScalar(get(row as Record<string, unknown>, field), type)
    if (operator === Operator.Comparison.In) {
      const options = new Set((value as unknown[]).map(option => rowScalar(option, type)))
      return row => options.has(read(row))
    }
    if (operator === Operator.Comparison.Contains) {
      const query = String(value).toLowerCase()
      return row => {
        const left = read(row)
        return typeof left === 'string' && left.toLowerCase().includes(query)
      }
    }
    let right: (row: object) => Scalar
    if (isFieldOperand(value)) {
      const path = value.$field
      const reference = fields.get(path)
      if (!reference || comparableFieldType(reference) !== comparableFieldType(type)) {
        throw new Error(`Incompatible field operand: ${path}`)
      }
      right = row => rowScalar(get(row as Record<string, unknown>, path), type)
    } else {
      const literal = rowScalar(value, type)
      right = () => literal
    }
    if (operator === Operator.Comparison.Equal) return row => read(row) === right(row)
    return row => {
      const left = read(row)
      const rhs = right(row)
      if (left === null || rhs === null) return false
      switch (operator) {
        case Operator.Comparison.GreaterThan: return left > rhs
        case Operator.Comparison.GreaterThanOrEqual: return left >= rhs
        case Operator.Comparison.LessThan: return left < rhs
        case Operator.Comparison.LessThanOrEqual: return left <= rhs
        default: throw new Error(`Unsupported canonical operator: ${operator}`)
      }
    }
  }
  throw new Error('Unsupported local predicate')
}
