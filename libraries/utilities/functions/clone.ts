import { isPlainObject } from './isPlainObject'

/**
 * Clone structural values, preserving Map keys, Set membership and class identity.
 * @param value - Value to copy.
 * @returns The cloned value.
 */
export function clone<V = object>(value: V): V {
  const copies = new WeakMap<object, unknown>()
  const copy = (source: unknown): unknown => {
    if (source === null || typeof source !== 'object') return source
    if (copies.has(source)) return copies.get(source)
    if (source instanceof Date) return new Date(source.getTime())
    if (source instanceof RegExp) return new RegExp(source.source, source.flags)
    if (source instanceof Set) return new Set(source)
    if (source instanceof Map) {
      const result = new Map()
      copies.set(source, result)
      for (const [key, item] of source) result.set(key, copy(item))
      return result
    }
    if (!Array.isArray(source) && !isPlainObject(source)) return source
    const result = Array.isArray(source) ? new Array(source.length) : Object.create(Object.getPrototypeOf(source))
    copies.set(source, result)
    for (const key of Object.keys(source)) {
      Object.defineProperty(result, key, {
        configurable: true,
        enumerable: true,
        value: copy(source[key]),
        writable: true,
      })
    }
    return result
  }
  return copy(value) as V
}
