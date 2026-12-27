/**
 * Clone structural values, preserving Map keys, Set membership and enumerable record data.
 * @param value - Value to copy.
 * @returns The cloned value.
 */
export function clone<V = object>(value: V): V {
  const copies = new WeakMap<object, unknown>()
  const pending: [object, object][] = []
  const copy = (source: unknown): unknown => {
    if (source === null || typeof source !== 'object') return source
    if (copies.has(source)) return copies.get(source)
    if (source instanceof Date) return new Date(source.getTime())
    if (source instanceof RegExp) return new RegExp(source.source, source.flags)
    if (source instanceof Set) return new Set(source)
    const map = source instanceof Map
    const result = map ? new Map()
      : Array.isArray(source) ? new Array(source.length)
        : Object.getPrototypeOf(source) === null ? Object.create(null) : {}
    copies.set(source, result)
    pending.push([source, result])
    return result
  }

  const cloned = copy(value)
  for (const [source, target] of pending) {
    if (source instanceof Map && target instanceof Map) {
      for (const [key, item] of source) target.set(key, copy(item))
      continue
    }
    for (const key of Object.keys(source)) {
      Object.defineProperty(target, key, {
        configurable: true,
        enumerable: true,
        value: copy(source[key]),
        writable: true,
      })
    }
  }
  return cloned as V
}
