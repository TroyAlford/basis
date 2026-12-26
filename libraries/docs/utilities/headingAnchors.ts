import { kebabCase } from 'basis/utilities'

const HEADING_SELECTOR = 'h1, h2, h3, h4, h5, h6'

interface MarkdownNode {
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
    const transform = (node: MarkdownNode): MarkdownNode => {
      if (node.type === 'heading' && node.depth && node.children) {
        const text = headingText(node).replace(/\s+/g, ' ').trim()
        const slug = headingSlug(text)
        if (slug) {
          const heading: HeadingElement = {
            attributes: [{
              name: 'id',
              type: 'mdxJsxAttribute',
              value: slug,
            }],
            children: [
              ...node.children,
              {
                attributes: [
                  { name: 'className', type: 'mdxJsxAttribute', value: 'heading-anchor' },
                  { name: 'href', type: 'mdxJsxAttribute', value: `#${slug}` },
                  { name: 'aria-label', type: 'mdxJsxAttribute', value: `Link to ${text}` },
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
