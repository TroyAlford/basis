import { isPlainObject } from './isPlainObject'

/**
 * Compare structural values, using identity for Map keys, Set members and class instances.
 * @param one - First value.
 * @param two - Second value.
 * @returns Whether both values are equal.
 */
export function deepEquals<T>(one: T, two: T): boolean {
  const queue: [unknown, unknown][] = [[one, two]]
  const seen = new WeakMap<object, WeakSet<object>>()
  for (const [a, b] of queue) {
    if (a === b) continue
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
    if (seen.get(a)?.has(b)) continue
    const matches = seen.get(a) ?? new WeakSet<object>()
    matches.add(b)
    seen.set(a, matches)

    if (a instanceof Date || b instanceof Date) {
      if (!(a instanceof Date && b instanceof Date && Object.is(a.getTime(), b.getTime()))) return false
      continue
    }
    if (a instanceof RegExp || b instanceof RegExp) {
      if (!(a instanceof RegExp && b instanceof RegExp && a.source === b.source && a.flags === b.flags)) return false
      continue
    }
    if (a instanceof Map || b instanceof Map) {
      if (!(a instanceof Map && b instanceof Map && a.size === b.size)) return false
      for (const [key, value] of a) {
        if (!b.has(key)) return false
        queue.push([value, b.get(key)])
      }
      continue
    }
    if (a instanceof Set || b instanceof Set) {
      if (!(a instanceof Set && b instanceof Set && a.size === b.size)) return false
      for (const member of a) if (!b.has(member)) return false
      continue
    }
    if (Array.isArray(a) || Array.isArray(b)) {
      if (!(Array.isArray(a) && Array.isArray(b) && a.length === b.length)) return false
    } else if (!isPlainObject(a) || !isPlainObject(b)) return false

    const keys = Object.keys(a)
    if (keys.length !== Object.keys(b).length) return false
    for (const key of keys) {
      if (!Object.hasOwn(b, key)) return false
      queue.push([a[key], b[key]])
    }
  }
  return true
}
