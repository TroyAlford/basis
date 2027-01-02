import { isPlainRecord } from '../../utilities/query/ScalarNormalization'

export { isPlainRecord, normalizeScalar } from '../../utilities/query/ScalarNormalization'
export type { NormalizedScalar } from '../../utilities/query/ScalarNormalization'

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
