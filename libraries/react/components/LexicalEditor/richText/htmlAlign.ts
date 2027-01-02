/**
 * Reads a `data-align` attribute (`center`, `"right"`, …).
 * @param value - Attribute value from HTML/JSX.
 * @returns A Lexical element format, or empty when missing/invalid.
 */
export function parseAlign(value: string | null | undefined): string {
  if (!value) return ''
  const next = value.replaceAll(/[{}]/g, '').trim().toLowerCase()
  if (
    next === 'center'
    || next === 'end'
    || next === 'justify'
    || next === 'left'
    || next === 'right'
    || next === 'start'
  ) {
    return next
  }
  return ''
}

/**
 * @param element - Parsed HTML/JSX element.
 * @returns Align from `data-align`, `align`, `class="centered"`, or `text-align`.
 */
export function alignFromElement(element: Element): string {
  const fromAttribute = parseAlign(
    element.getAttribute('data-align') ?? element.getAttribute('align'),
  )
  if (fromAttribute) return fromAttribute
  if (element.classList.contains('centered')) return 'center'
  if (element instanceof HTMLElement) return parseAlign(element.style.textAlign)
  return ''
}

/**
 * @param align - Lexical element format.
 * @returns A `data-align` attribute, or empty when unset.
 */
export function alignAttribute(align: string): string {
  if (!align || align === 'start') return ''
  return ` data-align="${align}"`
}
