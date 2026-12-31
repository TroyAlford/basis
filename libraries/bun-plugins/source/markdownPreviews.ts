/** Static HTML nodes after Markdown links and heading IDs have been resolved. */
interface Node {
  attributes?: { name: string, value: unknown }[],
  children?: Node[],
  name?: string,
  properties?: Record<string, unknown>,
  tagName?: string,
  type: string,
  value?: string,
}

const tags = new Set(['a', 'blockquote', 'br', 'code', 'del', 'em', 'img', 'li', 'ol', 'p', 'strong', 'ul'])

/**
 * Collect only static prose. Never evaluate an expression or instantiate an MDX component.
 * @param node - Compiled HTML node.
 * @param path - Article URL for local fragments.
 * @returns A static React expression or an empty string.
 */
function markup(node: Node, path: string): string {
  if (node.type === 'text') return JSON.stringify(node.value)
  if (node.type !== 'element' || !node.tagName || !tags.has(node.tagName)) return ''
  const { alt, href, src, title } = node.properties ?? {}
  const props = node.tagName === 'a'
    ? { href: typeof href === 'string' && href.startsWith('#') ? path + href : href, title }
    : node.tagName === 'img' ? { alt, src, title } : {}
  const children = (node.children ?? []).map(child => markup(child, path)).filter(Boolean)
  if (!children.length && !['br', 'img'].includes(node.tagName)) return ''
  return '__preview(' + JSON.stringify(node.tagName) + ',' + JSON.stringify(props) +
    (children.length ? ',' + children.join(',') : '') + ')'
}

/**
 * Ignore the heading's generated hash link when extracting its visible title.
 * @param node - Heading or inline content.
 * @returns The visible heading text.
 */
function text(node: Node): string {
  if (node.type === 'text') return node.value ?? ''
  if (node.name === 'a' && node.attributes?.some(attr => attr.value === 'heading-anchor')) return ''
  return (node.children ?? []).map(text).join('')
}

/**
 * Collect short excerpts in the same compiler pass as the article.
 * @param path - Canonical article path.
 * @returns A per-document transform and its module export.
 */
export function markdownPreviews(path: string) {
  const sections = new Map<string, { blocks: string[], selected: boolean, title: string }>()
  const article = { blocks: [] as string[], selected: false, title: '' }

  return {
    plugin: () => (tree: Node): void => {
      let section = article
      for (const node of tree.children ?? []) {
        if (node.name && /^h[1-6]$/.test(node.name)) {
          const id = node.attributes?.find(attr => attr.name === 'id')?.value
          const title = text(node).trim()
          if (!article.title) article.title = title
          section = { blocks: [], selected: false, title }
          if (typeof id === 'string') sections.set(id, section)
          continue
        }
        const selected = node.name === 'aside' && node.attributes?.some(attr => attr.name === 'data-preview')
        if (!selected && (section.selected || section.blocks.length >= 2 || node.type !== 'element')) continue
        const blocks = (selected ? node.children ?? [] : [node]).map(child => markup(child, path)).filter(Boolean)
        if (!blocks.length) continue
        if (selected) {
          section.selected = true
          section.blocks = blocks
        } else section.blocks.push(...blocks)
        if (section !== article && !article.blocks.length) article.blocks = blocks.slice(0, 1)
      }
      sections.set('', article)
    },

    /**
     * Emit lazy React content alongside the default article component.
     * @returns JavaScript declaring the preview map.
     */
    source(): string {
      const entries = Array.from(sections, ([id, { blocks, title }]) => (
        blocks.length ? '[' + JSON.stringify(id) + ']:{title:' + JSON.stringify(title) +
          ',get content(){return __preview("div",null,' + blocks.join(',') + ')}}' : ''
      )).filter(Boolean)
      return '\nimport {createElement as __preview} from "react"\nexport const previews = {' + entries.join(',') + '}\n'
    },
  }
}
