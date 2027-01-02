const HTML_VOIDS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])

/**
 * HTML treats unknown tags as open elements, so `<Include />` would swallow
 * every following sibling. HTML voids like `<br />` must stay self-closing:
 * Chrome treats `</br>` as a second break.
 * @param html - Document source.
 * @returns Source with self-closing custom tags expanded.
 */
export function closeVoidJsx(html: string): string {
  return html.replace(
    /<([A-Za-z][\w.-]*)([^>]*?)\s*\/>/g,
    (match, name: string, attributes: string) => {
      if (HTML_VOIDS.has(name.toLowerCase())) return match
      return `<${name}${attributes}></${name}>`
    },
  )
}
