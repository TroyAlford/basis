import { clone } from './clone'

/**
 * Copy a writable container, including enumerable fields of opaque instances.
 * @param value - Container reached by an edit.
 * @returns An independent container for the write.
 */
function copyContainer(value: unknown): unknown {
  if (value instanceof Map) return new Map(value)
  if (Array.isArray(value)) return Object.assign(new Array(value.length), value)
  if (value instanceof Date || value instanceof RegExp || value instanceof Set) return clone(value)
  if (value && typeof value === 'object') return { ...value }
  return value
}

/**
 * Read or write the longest existing literal key at each level. A missing
 * segment consumes one part and creates an object only on writes.
 * @param source - The initial container.
 * @param path - Dotted field path.
 * @param options - A read fallback or a value to assign.
 * @param options.defaultValue - Returned for missing keys.
 * @param options.value - The new value, including undefined.
 * @param options.copy - Copy the writable path and return the new root.
 * @returns The resolved value, copied root or undefined for a missing path.
 */
export function resolvePath(
  source: unknown,
  path: string,
  options: { defaultValue: unknown } | { copy?: boolean, value: unknown },
): unknown {
  const parts = path.split('.')
  const copying = 'copy' in options && options.copy
  const root = copying ? copyContainer(source) : source
  let current = root
  let index = 0
  while (index < parts.length) {
    const map = current instanceof Map ? current : undefined
    const record = current as Record<string, unknown>
    let end = parts.length
    let key: string | number
    let found: boolean
    do {
      key = parts.slice(index, end).join('.')
      if (map) {
        if (!map.has(key) && /^-?\d+(?:\.\d+)?$/.test(key) && map.has(Number(key))) {
          key = Number(key)
        }
        found = map.has(key)
      } else {
        found = current !== null && typeof current === 'object' && key in record
      }
      if (found || end === index + 1) break
      end--
    } while (end > index)

    if (!found && !('value' in options)) return options.defaultValue
    const value = map ? map.get(key) : record[key]
    if ('value' in options && (end === parts.length || value === undefined || copying)) {
      const next = end === parts.length ? options.value : value === undefined ? {} : copyContainer(value)
      if (map) map.set(key, next)
      else record[key] = next
      current = next
    } else {
      current = value
    }
    index = end
  }
  return copying ? root : current
}
