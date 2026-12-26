import { kebabCase } from 'basis/utilities'

const HEADINGS = /<h([1-6])(\b[^>]*)>([\s\S]*?)<\/h\1>/gi
const HEADING_SELECTOR = 'h1, h2, h3, h4, h5, h6'

/**
 * Convert heading text into a stable anchor slug.
 * @param text - Visible heading text.
 * @returns The kebab-cased slug.
 */
export function headingSlug(text: string): string {
  return kebabCase(text.replace(/\s+/g, ' ').trim())
}

/**
 * Decode the HTML entities React may emit in static heading markup.
 * @param html - Heading inner HTML.
 * @returns Plain text content.
 */
function decodeEntities(html: string): string {
  return html
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (match, entity: string) => {
      const lower = entity.toLowerCase()
      if (lower === 'amp') return '&'
      if (lower === 'lt') return '<'
      if (lower === 'gt') return '>'
      if (lower === 'quot') return '"'
      if (lower === 'apos') return "'"
      if (lower === 'nbsp') return ' '
      if (lower.startsWith('#x')) return String.fromCodePoint(Number.parseInt(lower.slice(2), 16))
      if (lower.startsWith('#')) return String.fromCodePoint(Number.parseInt(lower.slice(1), 10))
      return match
    })
}

/**
 * Escape a value for use inside a double-quoted HTML attribute.
 * @param value - Raw attribute text.
 * @returns Escaped attribute text.
 */
function escapeAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * Add automatic kebab-case anchor links to all headings in a rendered DOM root.
 *
 * Headings that already contain a hash link (for example Section titles) are
 * left untouched.
 * @param root - The DOM container whose headings should be enhanced.
 */
export function anchorHeadings(root: ParentNode): void {
  for (const heading of Array.from(root.querySelectorAll<HTMLElement>(HEADING_SELECTOR))) {
    if (heading.dataset.basisAnchored === 'true') continue
    heading.dataset.basisAnchored = 'true'
    if (heading.querySelector('a[href^="#"]')) continue

    const text = heading.textContent?.replace(/\s+/g, ' ').trim() ?? ''
    const slug = headingSlug(text)
    if (!slug) continue

    if (!heading.id) heading.id = slug
    const anchor = document.createElement('a')
    anchor.className = 'heading-anchor'
    anchor.href = `#${heading.id}`
    anchor.setAttribute('aria-label', `Link to ${text}`)
    anchor.textContent = '#'
    heading.append(anchor)
  }
}

/**
 * Add automatic kebab-case anchor links to headings in static HTML.
 *
 * Headings that already contain a hash link are left untouched.
 * @param html - HTML containing heading elements.
 * @returns HTML with heading ids and anchor links.
 */
export function anchorHeadingsInHtml(html: string): string {
  return html.replace(HEADINGS, (match, level: string, attributes: string, inner: string) => {
    if (/\bhref="#/.test(inner)) return match
    const text = decodeEntities(inner).replace(/\s+/g, ' ').trim()
    const slug = headingSlug(text)
    if (!slug) return match

    const idMatch = /\bid="([^"]*)"/.exec(attributes)
    const id = idMatch?.[1] ?? slug
    const nextAttributes = idMatch ? attributes : `${attributes} id="${escapeAttribute(id)}"`
    const href = `#${escapeAttribute(id)}`
    const label = `Link to ${escapeAttribute(text)}`
    const anchor = `<a class="heading-anchor" href="${href}" aria-label="${label}">#</a>`
    return `<h${level}${nextAttributes}>${inner}${anchor}</h${level}>`
  })
}
