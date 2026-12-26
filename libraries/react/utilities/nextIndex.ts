/**
 * Advance a selected index circularly, starting at the requested edge when unselected.
 * @param current - Current index, or -1 when unselected.
 * @param count - Number of available items.
 * @param delta - Direction of movement.
 * @returns The next index, or -1 for an empty list.
 */
export function nextIndex(current: number, count: number, delta: number): number {
  if (!count) return -1
  if (current < 0) return delta > 0 ? 0 : count - 1
  return (current + delta + count) % count
}
