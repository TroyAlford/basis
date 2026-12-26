/**
 * Clone an object.
 * @param value the value to clone
 * @returns the cloned value
 */
export function clone<V = object>(value: V): V {
  if (typeof value !== 'object' || value === null) return value
  if (Array.isArray(value)) return value.map(item => clone(item)) as V
  if (value instanceof Date) return new Date(value.getTime()) as V
  if (value instanceof RegExp) return new RegExp(value.source, value.flags) as V
  if (value instanceof Map) {
    const result = new Map()
    for (const [key, item] of value) result.set(clone(key), clone(item))
    return result as V
  }
  if (value instanceof Set) {
    const result = new Set()
    for (const item of value) result.add(clone(item))
    return result as V
  }

  const cloned = {} as V
  const queue: { source: object, target: object }[] = [{ source: value, target: cloned as object }]
  for (const { source, target } of queue) {
    for (const key of Object.keys(source)) {
      const item = (source as Record<string, unknown>)[key]
      const plain = item !== null && typeof item === 'object' && !Array.isArray(item)
        && !(item instanceof Date || item instanceof RegExp || item instanceof Map || item instanceof Set)
      const copy = plain ? {} : clone(item)
      Object.defineProperty(target, key, { configurable: true, enumerable: true, value: copy, writable: true })
      if (plain) queue.push({ source: item, target: copy as object })
    }
  }
  return cloned
}
