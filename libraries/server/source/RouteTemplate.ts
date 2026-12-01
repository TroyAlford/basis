/**
 * Normalize a relative route template.
 *
 * Path segments are trimmed of leading and trailing slashes, duplicate slashes
 * are collapsed, and a query template is preserved.
 * @param template - The template to normalize.
 * @returns The normalized template.
 */
export function normalizeTemplate(template: string): string {
  const [path = '', ...queryParts] = template.split('?')
  const query = queryParts.length > 0 ? queryParts.join('?') : undefined
  const normalized = normalizePath(path)
  return query === undefined ? normalized : `${normalized}?${query}`
}

/**
 * Join a mount prefix and a relative template.
 * @param prefix - The fully qualified mount prefix.
 * @param template - The relative template.
 * @returns The normalized fully qualified template.
 */
export function joinTemplate(prefix: string, template: string): string {
  const [path = '', ...queryParts] = template.split('?')
  const query = queryParts.length > 0 ? queryParts.join('?') : undefined
  const joined = [normalizePath(prefix), normalizePath(path)].filter(Boolean).join('/')
  return query === undefined ? joined : `${joined}?${query}`
}

/**
 * Normalize the path portion of a template.
 * @param value - A path or template.
 * @returns The path without leading, trailing, or duplicate slashes.
 */
function normalizePath(value: string): string {
  const [path = ''] = value.split('?')
  return path.replace(/^\/+/, '').replace(/\/+$/, '').replace(/\/+/g, '/')
}
