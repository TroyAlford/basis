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
 * Whether a value exposes a keyed entry on an object or Map.
 * @param value - The container to inspect.
 * @param key - The path segment.
 * @returns True when the key exists.
 */
const hasKey = (value: unknown, key: string): boolean => {
  if (value instanceof Map) return value.has(mapKey(value, key))
  return Boolean(value) && typeof value === 'object' && key in value
}

/**
 * Read a keyed entry from an object or Map.
 * @param value - The container to read.
 * @param key - The path segment.
 * @returns The entry value.
 */
const readKey = (value: unknown, key: string): unknown => {
  if (value instanceof Map) return value.get(mapKey(value, key))
  return (value as Record<string, unknown> | undefined)?.[key]
}

/**
 * Get a value from an object by a path.
 * @param from the object to get the value from
 * @param path the path to get the value from
 * @returns the value at the path
 */
export function get<O, P extends PathOf<O> = PathOf<O>>(from: O, path: P): TypeAt<O, P> | undefined

/**
 * Get a value from an object by a path.
 * @param from the object to get the value from
 * @param path the path to get the value from
 * @param defaultValue the default value to return if the value is undefined
 * @returns the value at the path
 */
export function get<O, P extends PathOf<O>>(from: O, path: P, defaultValue: TypeAt<O, P>): TypeAt<O, P>

export function get<O, P extends PathOf<O>>(from: O, path: P, defaultValue?: TypeAt<O, P>) {
  let value: unknown = from
  const parts = path.split('.')
  let i = 0

  while (i < parts.length) {
    // Try progressively longer literal keys from current position
    let foundLiteral = false
    for (let j = parts.length; j > i; j--) {
      const literalKey = parts.slice(i, j).join('.')
      if (hasKey(value, literalKey)) {
        value = readKey(value, literalKey)
        i = j // Skip the parts we just consumed
        foundLiteral = true
        break
      }
    }

    // If no literal key was found, try the current part
    if (!foundLiteral && i < parts.length) {
      const currentPart = parts[i] ?? ''
      value = readKey(value, currentPart)
      if (value === undefined) return defaultValue as unknown
      i++
    }
  }

  return value as TypeAt<O, P>
}
