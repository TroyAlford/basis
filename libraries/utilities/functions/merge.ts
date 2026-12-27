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
    if (!isPlainObject(result) || !isPlainObject(source)) {
      result = clone(source)
      continue
    }
    const pending: { source: Record<string, unknown>, target: Record<string, unknown> }[] = [
      { source, target: result },
    ]
    const seen = new WeakMap<object, WeakSet<object>>()
    for (const { source: record, target } of pending) {
      const targets = seen.get(record) ?? new WeakSet<object>()
      if (targets.has(target)) continue
      targets.add(target)
      seen.set(record, targets)
      for (const [key, value] of Object.entries(record)) {
        const previous = Object.hasOwn(target, key) ? target[key] : undefined
        if (isPlainObject(value) && isPlainObject(previous)) {
          pending.push({ source: value, target: previous })
          continue
        }
        Object.defineProperty(target, key, {
          configurable: true,
          enumerable: true,
          value: clone(value),
          writable: true,
        })
      }
    }
  }
  return result as T
}
