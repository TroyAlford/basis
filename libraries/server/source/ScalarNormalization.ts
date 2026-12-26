import type { ScalarArrayElementDefinition } from './EntityDefinitions'
import { isCanonicalSnowflake, isCanonicalUUID } from './EntityDefinitions'
import { FieldType } from './FieldType'

/** A normalized non-null scalar value ready for SQL or a write. */
export type NormalizedScalar = string | number | boolean | Date

/** Signed 64-bit Snowflake bounds accepted from bigint inputs. */
const SNOWFLAKE_MIN = -9223372036854775808n
const SNOWFLAKE_MAX = 9223372036854775807n

/**
 * Normalize one non-null scalar value against its canonical field definition.
 *
 * `undefined` means the value is invalid for the field. Null policy remains
 * owned by each caller.
 * @param field - Canonical scalar field.
 * @param value - Raw non-null value.
 * @returns The normalized value, or `undefined` when invalid.
 */
export function normalizeScalar(field: ScalarArrayElementDefinition, value: unknown): NormalizedScalar | undefined {
  switch (field.type) {
    case FieldType.Boolean:
      return typeof value === 'boolean' ? value : undefined
    case FieldType.Date:
      return typeof value === 'string' && value.length > 0 ? value : undefined
    case FieldType.Number:
      return typeof value === 'number' && Number.isFinite(value) ? value : undefined
    case FieldType.ID: {
      if (field.format !== 'Snowflake' && typeof value === 'string' && isCanonicalUUID(value)) return value
      if (field.format === 'UUID') return undefined
      if (typeof value === 'bigint') {
        return value >= SNOWFLAKE_MIN && value <= SNOWFLAKE_MAX ? value.toString() : undefined
      }
      return typeof value === 'string' && isCanonicalSnowflake(value) ? value : undefined
    }
    case FieldType.String:
      return typeof value === 'string' ? value : undefined
    case FieldType.Timestamp:
      if (value instanceof Date && !Number.isNaN(value.getTime())) return value
      return typeof value === 'string' && value.length > 0 ? value : undefined
    default:
      return undefined
  }
}

/**
 * Whether a value is a non-array plain object.
 * @param value - Candidate value.
 * @returns True for ordinary and null-prototype records.
 */
export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/**
 * Normalize a JSON value while retaining the caller's diagnostic vocabulary.
 * @param value - Candidate JSON value.
 * @param context - Mutation value or query operand.
 * @returns A JSON-compatible clone with stable object key ordering.
 */
export function normalizeJSON(value: unknown, context: 'operand' | 'value'): unknown {
  const seen = new Set<object>()
  const operand = context === 'operand'
  const visit = (input: unknown): unknown => {
    if (input === null || typeof input === 'string' || typeof input === 'boolean') return input
    if (typeof input === 'number') {
      if (!Number.isFinite(input)) {
        throw new Error(operand ? 'JSON number operands must be finite' : 'JSON numbers must be finite')
      }
      if (Number.isInteger(input) && !Number.isSafeInteger(input)) {
        throw new Error(operand
          ? 'JSON integer operands exceed the safe integer range'
          : 'JSON integers exceed the safe integer range')
      }
      return input
    }
    if (typeof input !== 'object') {
      throw new Error(operand
        ? 'JSON operands must contain only JSON-compatible values'
        : 'JSON values must be JSON-compatible')
    }
    if (seen.has(input)) throw new Error(operand ? 'JSON operands cannot be cyclic' : 'JSON values cannot be cyclic')
    seen.add(input)
    let normalized: unknown
    if (Array.isArray(input)) {
      normalized = input.map(visit)
    } else {
      if (!isPlainRecord(input)) {
        throw new Error(operand
          ? 'JSON operands must contain only plain objects'
          : 'JSON values must contain only plain objects')
      }
      normalized = Object.fromEntries(
        Object.entries(input)
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([key, entry]) => [key, visit(entry)]),
      )
    }
    seen.delete(input)
    return normalized
  }
  return visit(value)
}
