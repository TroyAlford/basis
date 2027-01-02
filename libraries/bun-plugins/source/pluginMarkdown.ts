import { compile } from '@mdx-js/mdx'
import type { BunPlugin, PluginBuilder } from 'bun'
import * as path from 'node:path'
import remarkGfm from 'remark-gfm'
import remarkMdx from 'remark-mdx'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { remarkHeadingAnchors } from '../../docs/utilities/headingAnchors'
import { splitFrontMatter } from '../../utilities'
import { resolveDocsHref } from '../../utilities/functions/docsLink'
import { markdownPreviews } from './markdownPreviews'
import { browserImports } from './pluginBrowserImports'

/** The minimal Markdown/MDX node shape these transforms read and produce. */
interface MarkdownNode {
  attributes?: { name: string, type: string, value: string }[],
  children?: MarkdownNode[],
  lang?: string | null,
  name?: string,
  properties?: { href?: string, title?: string },
  tagName?: string,
  type: string,
  url?: string,
  value?: string,
}

/**
 * Let MDX parse the import so it supplies the same bindings as an authored import.
 * @param tree - Document root.
 * @param source - The component import to insert.
 */
function addImport(tree: MarkdownNode, source: string): void {
  const parsed = unified().use(remarkParse).use(remarkMdx).parse(source)
  if (!('children' in parsed) || !Array.isArray(parsed.children)) return
  const [statement] = parsed.children
  if (statement?.type === 'mdxjsEsm') tree.children?.unshift(statement)
}

/** Options for the Markdown/MDX loader. */
export interface MarkdownPluginOptions {
  /** Absolute docs root used to resolve in-tree document links. */
  docsRoot?: string,
  /** Served docs prefix. Defaults to `/`. */
  route?: string,
}

/**
 * Rewrite Mermaid code fences as the Mermaid component, so diagrams render
 * through the component instead of a raw code block.
 * @returns A remark transformer.
 */
function remarkMermaid() {
  return (tree: MarkdownNode): void => {
    let needsMermaid = false
    const transform = (node: MarkdownNode): void => {
      if (!node.children) return
      node.children = node.children.map(child => {
        if (child.type === 'code' && child.lang === 'mermaid') {
          needsMermaid = true
          return {
            children: [{ type: 'text', value: child.value ?? '' }],
            name: 'Mermaid',
            type: 'mdxJsxFlowElement',
          }
        }
        transform(child)
        return child
      })
    }

    transform(tree)
    if (needsMermaid) addImport(tree, "import { Mermaid } from 'basis/docs/mermaid'")
  }
}

/**
 * Rewrite relative Markdown document links to their live served routes.
 * @param filePath - Absolute source path being compiled.
 * @param docsRoot - Explicit docs root, when supplied.
 * @param route - Served docs prefix.
 * @returns A remark transformer.
 */
function remarkDocsLinks(filePath: string, docsRoot: string | undefined, route: string) {
  return () => (tree: MarkdownNode): void => {
    const root = docsRoot ?? inferDocsRoot(filePath)
    const transform = (node: MarkdownNode | undefined): void => {
      if (!node) return
      if (node.children) for (const child of node.children) transform(child)
      if (node.type !== 'link' || !node.url || !root) return

      const [href, anchor] = node.url.split('#', 2)
      if (href.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(href) || !/\.mdx?$/i.test(href)) return
      const resolved = resolveDocsHref(filePath, href, root, route)
      if (resolved) node.url = `${resolved}${anchor ? `#${anchor}` : ''}`
    }

    transform(tree)
  }
}

/**
 * Turn internal document links into routed links after the excerpt pass has read their HTML.
 * @returns A rehype transformer.
 */
function rehypeDocsLinks() {
  return (tree: MarkdownNode): void => {
    let needsLink = false
    const transform = (node: MarkdownNode): void => {
      node.children?.forEach(transform)
      const { href, title } = node.properties ?? {}
      if (node.tagName !== 'a' || !href?.startsWith('/') || href.startsWith('//')) return
      needsLink = true
      node.type = 'mdxJsxTextElement'
      node.name = 'BasisDocumentLink'
      node.attributes = [{ name: 'to', type: 'mdxJsxAttribute', value: href }]
      if (title) node.attributes.push({ name: 'title', type: 'mdxJsxAttribute', value: title })
    }
    transform(tree)
    if (needsLink) addImport(tree, "import { Link as BasisDocumentLink } from 'basis/react'")
  }
}

/**
 * Find the docs root containing a source file.
 * @param filePath - Absolute source path.
 * @returns The docs root, or null when the file is not under a `docs` directory.
 */
function inferDocsRoot(filePath: string): string | null {
  const marker = `${path.sep}docs${path.sep}`
  const index = filePath.lastIndexOf(marker)
  return index === -1 ? null : filePath.slice(0, index + marker.length - 1)
}

/**
 * A Bun build plugin that compiles Markdown and MDX into React modules.
 *
 * A `.md`/`.mdx` import resolves to a module whose default export is a React
 * component, so documentation pages bundle, hydrate, and hot-reload through the
 * same pipeline as any other component. MDX is a superset of Markdown, so both
 * extensions share one loader; `remark-gfm` adds tables.
 * @param options - Optional docs root and served prefix for source-link rewriting.
 * @returns The Markdown/MDX build plugin.
 */
export function pluginMarkdown(options: MarkdownPluginOptions = {}): BunPlugin {
  return {
    name: 'markdown',
    setup(build: PluginBuilder) {
      // Bun.plugin supplies runtime loaders without a build configuration.
      const browser = build.config?.target === 'browser'
      build.onLoad({ filter: /\.mdx?$/ }, async args => {
        const body = splitFrontMatter(await Bun.file(args.path).text()).body
        const previews = markdownPreviews()
        const compiled = await compile(body, {
          outputFormat: 'program',
          rehypePlugins: [previews.plugin, rehypeDocsLinks],
          remarkPlugins: [
            remarkGfm,
            remarkDocsLinks(args.path, options.docsRoot, options.route ?? '/'),
            remarkMermaid,
            remarkHeadingAnchors,
          ],
        })
        const source = String(compiled) + previews.source()
        const contents = browser ? browserImports(source, args.path) : source
        return { contents, loader: 'js' }
      })
    },
  }
}
