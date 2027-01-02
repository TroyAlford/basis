/**
 * Identify a strict date-only value, not a timestamp or game-world date.
 * @param value - Candidate value.
 * @returns Whether the value is an ISO calendar date.
 */
export function isISOCalendarDate(value: unknown): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(value)
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value)
}
