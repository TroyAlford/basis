/**
 * Read or write the longest existing literal key at each level. A missing
 * segment consumes one part and creates an object only on writes.
 * @param source - The initial container.
 * @param path - Dotted field path.
 * @param options - A read fallback or a value to assign.
 * @param options.defaultValue - Returned for missing keys.
 * @param options.value - The new value, including undefined.
 * @returns The resolved value or undefined for a missing path.
 */
export function resolvePath(
  source: unknown,
  path: string,
  options: { defaultValue: unknown } | { value: unknown },
): unknown {
  const parts = path.split('.')
  let current = source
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
    if ('value' in options && (end === parts.length || value === undefined)) {
      const next = end === parts.length ? options.value : {}
      if (map) map.set(key, next)
      else record[key] = next
      current = next
    } else {
      current = value
    }
    index = end
  }
  return current
}
