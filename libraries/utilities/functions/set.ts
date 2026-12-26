import type { PathOf } from '../types/PathOf'
import type { TypeAt } from '../types/TypeAt'

/**
 * Resolve a path segment against a Map key, preferring an exact string key
 * before a numeric key.
 * @param map - The map to look up.
 * @param key - The path segment.
 * @returns The actual key to use.
 */
const mapKey = (map: Map<unknown, unknown>, key: string): unknown => {
  if (map.has(key)) return key
  if (/^-?\d+(?:\.\d+)?$/.test(key)) {
    const numeric = Number(key)
    if (map.has(numeric)) return numeric
  }
  return key
}

/**
 * Read a keyed entry from an object or Map.
 * @param target - The container to read.
 * @param key - The path segment.
 * @returns The entry value.
 */
const readKey = (target: unknown, key: string): unknown => {
  if (target instanceof Map) return target.get(mapKey(target, key))
  return (target as Record<string, unknown>)[key]
}

/**
 * Write a keyed entry into an object or Map.
 * @param target - The container to write.
 * @param key - The path segment.
 * @param value - The value to write.
 */
const writeKey = (target: unknown, key: string, value: unknown): void => {
  if (target instanceof Map) {
    target.set(mapKey(target, key), value)
    return
  }
  (target as Record<string, unknown>)[key] = value
}

/**
 * Sets a value at a path on an object
 * @param object the object to set the value on
 * @param path the path to set the value at
 * @param value the value to set
 * @returns the object with the value set
 */
export function set<
  O = unknown,
  P extends PathOf<O> | string = O extends unknown ? string : PathOf<O>,
  V = P extends string ? unknown : TypeAt<O, P>,
>(object: O, path: P, value: V): O {
  const keys = String(path).split('.')

  let current: unknown = object
  keys.forEach((key, index) => {
    if (index === keys.length - 1) {
      writeKey(current, key, value)
    } else if (readKey(current, key) === undefined) {
      writeKey(current, key, {})
    }

    current = readKey(current, key)
  })

  return object
}
