import { get } from '../functions/get'
import { isISOCalendarDate } from '../functions/isISOCalendarDate'
import { Operator } from './Operator'
import type { QueryComparison, QueryExpression, QueryLiteral } from './QueryParser'
import { QueryParser } from './QueryParser'

/** Scalar types that a local table can resolve without entity or actor context. */
export type RowFieldType = 'boolean' | 'date' | 'number' | 'text' | 'timestamp'

type Scalar = boolean | number | string | null
type Row = Record<string, unknown>
type ReadScalar = (row: object) => Scalar
type MatchRow = (row: object) => boolean

/**
 * Normalize the declared field value into a scalar used for comparison.
 * @param value - The source value.
 * @param type - The field's declared scalar type.
 * @returns The scalar comparison value, or null for a missing value.
 */
export function rowScalar(value: unknown, type: RowFieldType): Scalar {
  if (value === undefined || value === null) return null
  switch (type) {
    case 'text': return String(value)
    case 'boolean':
      if (value === true || value === 'true') return true
      if (value === false || value === 'false') return false
      return null
    case 'number': {
      if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null
      const number = Number(value)
      return Number.isFinite(number) ? number : null
    }
    case 'date':
    case 'timestamp': {
      // Reject invalid ISO dates rather than rolling them into the following month.
      const day = typeof value === 'string' && value.match(/^\d{4}-\d{2}-\d{2}(?=$|[T\s])/)?.[0]
      if (day && !isISOCalendarDate(day)) return null
      const time = new Date(value as string).getTime()
      return Number.isFinite(time) ? time : null
    }
    default: return null
  }
}

/**
 * Compile a client-side filter using the same syntax parser as the server.
 * Only declared scalar fields and operators are supported; relationship and
 * authenticated actor predicates require the server's entity metadata.
 * @param source - Canonical query-language predicate string.
 * @param fields - Scalar field names and their types.
 * @returns A predicate that evaluates an in-memory row.
 * @throws {Error} For invalid syntax or unsupported/unknown field comparisons.
 */
export function compileRowPredicate(source: string, fields: ReadonlyMap<string, RowFieldType>): MatchRow {
  const result = QueryParser.parse(source)
  if (result.diagnostics.length) throw new Error(result.diagnostics[0].message)
  if (!result.expression) return () => true
  return compile(result.expression, fields)
}

/**
 * Compile a syntax node to a row predicate. Not follows the server's
 * NOT COALESCE(predicate, FALSE) semantics for missing values.
 * @param node - The parsed expression.
 * @param fields - Declared scalar fields.
 * @returns A compiled predicate.
 */
function compile(node: QueryExpression, fields: ReadonlyMap<string, RowFieldType>): MatchRow {
  switch (node.kind) {
    case 'group': return compile(node.expression, fields)
    case 'collection': throw new Error('Collection predicates require a server-backed table')
    case 'logical': {
      const filters = node.filters.map(filter => compile(filter, fields))
      switch (node.operator) {
        case Operator.Logical.And: return row => filters.every(filter => filter(row))
        case Operator.Logical.Or: return row => filters.some(filter => filter(row))
        case Operator.Logical.Not: return row => !filters[0](row)
      }
      break
    }
    case 'comparison': return comparison(node, fields)
  }
  throw new Error('Unsupported local predicate')
}

/**
 * Validate and read a scalar operand once, then evaluate against each row.
 * @param node - A syntax literal or field operand.
 * @param type - The left-hand field type.
 * @param fields - Declared fields.
 * @returns A function returning the operand for one row.
 */
function operand(node: QueryLiteral, type: RowFieldType, fields: ReadonlyMap<string, RowFieldType>): ReadScalar {
  if (node.kind === 'field') {
    const field = String(node.value)
    if (fields.get(field) !== type) throw new Error(`Incompatible field operand: ${field}`)
    return row => rowScalar(get(row as Row, field), type)
  }
  if (node.kind === 'null') return () => null
  const valid = (type === 'number' && node.kind === 'number')
    || (type === 'boolean' && node.kind === 'boolean')
    || (['text', 'date', 'timestamp'].includes(type) && node.kind === 'string')
  if (!valid) throw new Error(`Expected a ${type} operand`)
  const value = rowScalar(type === 'number' ? Number(node.value) : node.value, type)
  if (value === null) throw new Error(`Invalid ${type} operand`)
  return () => value
}

/**
 * Compile a scalar comparison. Unknown operators fail closed, even in an OR.
 * @param node - The parsed field comparison.
 * @param fields - Declared fields.
 * @returns A row predicate.
 */
function comparison(node: QueryComparison, fields: ReadonlyMap<string, RowFieldType>): MatchRow {
  const { field, operator, values } = node
  const type = fields.get(field)
  if (!type) throw new Error(`Unknown local field: ${field}`)
  const read = (row: object) => rowScalar(get(row as Row, field), type)
  if (operator === Operator.Comparison.Empty) {
    if (type !== 'text') throw new Error('$empty requires a text field')
    return row => read(row) === null || read(row) === ''
  }
  if (operator === Operator.Comparison.In) {
    const list = values[0]
    if (list?.kind !== 'array' || !list.value.length || list.value.length > 128
      || list.value.some(item => item.kind === 'null' || item.kind === 'field')) {
      throw new Error('$in requires 1–128 scalar literals')
    }
    const options = list.value.map(value => operand(value, type, fields)({}))
    return row => options.includes(read(row))
  }
  if (operator === Operator.Comparison.Between) {
    if (type === 'boolean') throw new Error('$between requires an ordered scalar')
    if (values.some(value => value.kind === 'field')) throw new Error('$between requires literal bounds')
    const lower = operand(values[0], type, fields)({})
    const upper = operand(values[1], type, fields)({})
    return row => {
      const value = read(row)
      return value !== null && (lower === null || value >= lower) && (upper === null || value <= upper)
    }
  }
  if (operator === Operator.Comparison.Overlaps || operator === Operator.Comparison.SequenceEqual) {
    throw new Error('Array predicates require a server-backed table')
  }
  const rhs = operand(values[0], type, fields)
  if (operator === Operator.Comparison.Equal) return row => read(row) === rhs(row)
  if (operator === Operator.Comparison.NotEqual) return row => read(row) !== rhs(row)
  if (operator === Operator.Comparison.Contains) {
    if (type !== 'text' || values[0].kind !== 'string') throw new Error('$contains requires a text literal')
    const query = String(rhs({})).toLowerCase()
    return row => String(read(row) ?? '').toLowerCase().includes(query) && read(row) !== null
  }
  if (type === 'boolean') throw new Error('Boolean fields support equality only')
  if (values[0].kind === 'null') throw new Error('Ordered comparison requires a non-null operand')
  return row => {
    const left = read(row)
    const right = rhs(row)
    if (left === null || right === null) return false
    switch (operator) {
      case Operator.Comparison.GreaterThan: return left > right
      case Operator.Comparison.GreaterThanOrEqual: return left >= right
      case Operator.Comparison.LessThan: return left < right
      case Operator.Comparison.LessThanOrEqual: return left <= right
      default: return false
    }
  }
}
