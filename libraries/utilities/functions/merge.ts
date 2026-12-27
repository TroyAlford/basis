import { clone } from './clone'
import { isNil } from './isNil'
import { isPlainObject } from './isPlainObject'

/**
 * Merge multiple objects together, with later arguments taking precedence.
 * If a node in a later object has a different type than the corresponding node
 * in an earlier object, it replaces it. If the types match and are both objects,
 * they are merged recursively.
 * @param first The first object to merge
 * @param objects The objects to merge
 * @returns The merged object
 * @example
 * merge(
 *   { foo: { bar: 'bar', baz: 'baz' } },
 *   { foo: { bar: 'qux', qux: 'quux' } }
 * )
 * // returns { foo: { bar: 'qux', baz: 'baz', qux: 'quux' } }
 *
 * merge(
 *   { foo: { bar: 'bar' } },
 *   { foo: 'bar' }
 * )
 * // returns { foo: 'bar' } - different types, so second value replaces first
 */
export function merge<T = object>(first: T, ...objects: T[]): T {
  let result: unknown = isNil(first) ? {} : clone(first)
  for (const source of objects) {
    // Only active ancestors may share a result. Sibling paths own independent copies.
    const ancestors = new Map<object, Map<object, Record<string, unknown>>>()
    const combine = (left: unknown, right: unknown): unknown => {
      if (!isPlainObject(left) || !isPlainObject(right)) return clone(right)
      const targets = ancestors.get(right) ?? new Map<object, Record<string, unknown>>()
      if (targets.has(left)) return targets.get(left)
      const merged = { ...left }
      targets.set(left, merged)
      ancestors.set(right, targets)
      for (const [key, value] of Object.entries(right)) {
        const previous = Object.hasOwn(left, key) ? left[key] : undefined
        Object.defineProperty(merged, key, {
          configurable: true,
          enumerable: true,
          value: combine(previous, value),
          writable: true,
        })
      }
      targets.delete(left)
      if (targets.size === 0) ancestors.delete(right)
      return merged
    }
    result = combine(result, source)
  }
  return result as T
}
