import { kebabCase } from 'basis/utilities'

export const HEADING_SELECTOR = 'h1, h2, h3, h4, h5, h6'

interface MarkdownNode {
  attributes?: { name?: string, value?: unknown }[],
  children?: MarkdownNode[],
  depth?: number,
  name?: string,
  type: string,
  value?: string,
}

/** A rendered MDX heading element. */
interface HeadingElement {
  attributes: {
    name: string,
    type: string,
    value: string,
  }[],
  children: unknown[],
  name: string,
  type: 'mdxJsxFlowElement',
}

/**
 * Convert heading text into a stable anchor slug.
 * @param text - Visible heading text.
 * @returns The kebab-cased slug.
 */
export function headingSlug(text: string): string {
  return kebabCase(text.replace(/\s+/g, ' ').trim())
}

/**
 * Reserve a heading's authored ID or allocate an unused slug for its label.
 * @param label - Visible heading text.
 * @param used - IDs already reserved in this document.
 * @param explicit - An existing heading ID.
 * @returns The heading and link attributes, if the heading has a target.
 */
function headingAnchor(label: string, used: Set<string>, explicit?: string) {
  const text = label.replace(/\s+/g, ' ').trim()
  const slug = explicit || headingSlug(text)
  if (!slug) return undefined
  let id = slug
  if (!explicit) {
    for (let suffix = 2; used.has(id); suffix++) id = `${slug}-${suffix}`
    used.add(id)
  }
  return { href: `#${id}`, id, label: `Link to ${text}` }
}

/**
 * Extract plain text from a Markdown heading's inline children.
 * @param node - A Markdown node.
 * @returns The plain text content.
 */
function headingText(node: MarkdownNode): string {
  if (typeof node.value === 'string') return node.value
  if (node.type === 'break') return ' '
  return (node.children ?? []).map(headingText).join('')
}

/**
 * Remark plugin that renders Markdown headings with kebab-case ids and hash links.
 * @returns A Markdown AST transformer.
 */
export function remarkHeadingAnchors() {
  return (tree: MarkdownNode): void => {
    const used = new Set<string>()
    const reserve = (node: MarkdownNode): void => {
      const id = node.attributes?.find(attribute => attribute.name === 'id')?.value
      if (typeof id === 'string') used.add(id)
      node.children?.forEach(reserve)
    }
    reserve(tree)

    const transform = (node: MarkdownNode): MarkdownNode => {
      if (node.type === 'heading' && node.depth && node.children) {
        const anchor = headingAnchor(headingText(node), used)
        if (anchor) {
          const heading: HeadingElement = {
            attributes: [{
              name: 'id',
              type: 'mdxJsxAttribute',
              value: anchor.id,
            }],
            children: [
              ...node.children,
              {
                attributes: [
                  { name: 'className', type: 'mdxJsxAttribute', value: 'heading-anchor' },
                  { name: 'href', type: 'mdxJsxAttribute', value: anchor.href },
                  { name: 'aria-label', type: 'mdxJsxAttribute', value: anchor.label },
                ],
                children: [{ type: 'text', value: '#' }],
                name: 'a',
                type: 'mdxJsxTextElement',
              },
            ],
            name: `h${node.depth}`,
            type: 'mdxJsxFlowElement',
          }
          return heading as unknown as MarkdownNode
        }
      }
      if (node.children) node.children = node.children.map(transform)
      return node
    }

    if (tree.children) tree.children = tree.children.map(transform)
  }
}

/**
 * Add automatic kebab-case anchor links to all headings in a rendered DOM root.
 *
 * Headings that already contain a hash link (for example Section titles) are
 * left untouched.
 * @param root - The DOM container whose headings should be enhanced.
 */
export function anchorHeadings(root: ParentNode): void {
  const used = new Set(Array.from(root.querySelectorAll('[id]'), element => element.id))
  for (const heading of Array.from(root.querySelectorAll<HTMLElement>(HEADING_SELECTOR))) {
    if (heading.dataset.basisAnchored === 'true') continue
    heading.dataset.basisAnchored = 'true'
    if (heading.querySelector('a[href^="#"]')) continue

    const anchor = headingAnchor(heading.textContent ?? '', used, heading.id)
    if (!anchor) continue
    heading.id = anchor.id
    const link = document.createElement('a')
    link.className = 'heading-anchor'
    link.href = anchor.href
    link.setAttribute('aria-label', anchor.label)
    link.textContent = '#'
    heading.append(link)
  }
}
