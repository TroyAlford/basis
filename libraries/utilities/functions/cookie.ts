/**
 * Split raw pairs in header order, retaining duplicates and embedded equals signs.
 * @param header - Request cookie header.
 * @yields {string[]} The trimmed name and raw value.
 */
export function* cookiePairs(header: string | null): Generator<[string, string]> {
  if (!header) return
  for (const part of header.split(';')) {
    const separator = part.indexOf('=')
    if (separator !== -1) yield [part.slice(0, separator).trim(), part.slice(separator + 1).trim()]
  }
}

/**
 * @param name - Cookie name.
 * @param value - Value encoded according to the caller's policy.
 * @param attributes - Ordered response attributes.
 * @returns The Set-Cookie header.
 */
export function formatCookie(name: string, value: string, attributes: string[]): string {
  return [`${name}=${value}`, ...attributes].join('; ')
}
