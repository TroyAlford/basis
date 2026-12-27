/**
 * Identify structural records, excluding instances with their own prototype.
 * @param value - Candidate record.
 * @returns Whether the value has a plain or null prototype.
 */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === null || prototype === Object.prototype
}
