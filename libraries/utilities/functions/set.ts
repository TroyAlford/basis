import type { PathOf } from '../types/PathOf'
import type { TypeAt } from '../types/TypeAt'
import { resolvePath } from './resolvePath'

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
  resolvePath(object, String(path), { value })
  return object
}
