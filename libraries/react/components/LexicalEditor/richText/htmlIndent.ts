/**
 * Reads a `data-indent` attribute (`1`, `"1"`, or `{1}`).
 * @param value - Attribute value from HTML/JSX.
 * @returns A whole indent level, or `0` when missing/invalid.
 */
export function parseIndent(value: string | null | undefined): number {
  if (!value) return 0
  const n = Number(value.replaceAll(/[{}]/g, ''))
  if (!Number.isFinite(n) || n < 1) return 0
  return Math.floor(n)
}

/**
 * @param indent - Lexical indent level.
 * @returns A `data-indent` attribute, or empty when unindented.
 */
export function indentAttribute(indent: number): string {
  if (indent < 1) return ''
  return ` data-indent={${indent}}`
}
