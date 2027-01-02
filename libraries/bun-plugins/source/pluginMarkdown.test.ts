import { tempDirectory } from 'basis/testing'
import type { PluginBuilder } from 'bun'
import { describe, expect, test } from 'bun:test'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pluginMarkdown } from './pluginMarkdown'

describe('pluginMarkdown', () => {
  test('loads Markdown through the Bun runtime plugin without a build config', async () => {
    const root = tempDirectory('basis-markdown-runtime-')
    try {
      const file = join(root, 'runtime.md')
      writeFileSync(file, '# Runtime')
      const loaders: ((args: { path: string }) => Promise<{ contents: string }>)[] = []
      const runtime = {
        onLoad: (_filter: unknown, load: typeof loaders[number]) => { loaders.push(load) },
      } as unknown as PluginBuilder
      pluginMarkdown().setup(runtime)
      const result = await loaders[0]?.({ path: file })
      expect(result?.contents).toContain('Runtime')
    } finally {
      rmSync(root, { force: true, recursive: true })
    }
  })

  test('rewrites source document links to live site routes', async () => {
    const root = tempDirectory('basis-markdown-plugin-')
    const docs = join(root, 'docs')
    mkdirSync(docs)

    try {
      writeFileSync(join(docs, 'index.mdx'), [
        '# Home',
        '',
        '[Install](./installation.mdx#setup "Setup") [Guide](/guide) [External](https://example.org) [Jump](#home)',
      ].join('\n'))
      writeFileSync(join(docs, 'installation.mdx'), '# Installation\n')

      const result = await Bun.build({
        entrypoints: [join(docs, 'index.mdx')],
        external: ['basis/react', 'react/jsx-runtime'],
        plugins: [pluginMarkdown({ docsRoot: docs })],
        target: 'bun',
      })

      expect(result.success).toBe(true)
      const code = await result.outputs[0].text()
      expect(code).toContain('from "basis/react"')
      expect(code).toContain('to: "/installation#setup"')
      expect(code).toContain('title: "Setup"')
      expect(code).toContain('to: "/guide"')
      expect(code).toContain('href: "https://example.org"')
      expect(code).toContain('href: "#home"')
      expect(code).not.toContain('./installation.mdx')
    } finally {
      rmSync(root, { force: true, recursive: true })
    }
  })

  test('exports static rich excerpts by the same heading IDs, skipping interactive MDX', async () => {
    const root = tempDirectory('basis-markdown-previews-')
    const file = join(root, 'guide.mdx')
    try {
      writeFileSync(file, [
        '# Guide',
        '',
        'Introduction.',
        '',
        '## Saving',
        '',
        '<Interactive />',
        '',
        'Use **Save** and [check](#saving-2) the result.',
        '',
        '## Saving',
        '',
        'Other text.',
        '',
        '<aside data-preview>',
        '',
        '![Example](images/example.png) and *more*.',
        '',
        '</aside>',
        '',
        '## References',
        '',
        '[Sibling](other#anchor) [Root](/root) [Web](https://example.org) [CDN](//example.org/file)',
      ].join('\n'))
      const result = await Bun.build({
        entrypoints: [file],
        external: ['react', 'react/jsx-runtime'],
        plugins: [pluginMarkdown({ docsRoot: root, route: '/docs' })],
        target: 'bun',
      })
      expect(result.success).toBe(true)
      const source = await result.outputs[0].text()
      const { default: article } = await import('data:text/javascript,' + encodeURIComponent(source))
      const { previews } = article
      expect(previews[''].title).toBe('Guide')
      expect(previews[''].content('/docs/renamed').props.children.props.children).toContain('Introduction.')
      const first = previews.saving.content('/docs/renamed').props.children.props.children
      expect(first[1].type).toBe('strong')
      expect(first[1].props.children).toBe('Save')
      expect(first[3].props.href).toBe('/docs/renamed#saving-2')
      expect(first).not.toContain('Other text')
      const chosen = previews['saving-2'].content('/docs/renamed').props.children.props.children
      expect(chosen[0].props.alt).toBe('Example')
      expect(chosen[0].props.src).toBe('/docs/images/example.png')
      expect(chosen[2].props.children).toBe('more')
      expect(chosen).not.toContain('Other text')
      const references = previews.references.content('/docs/renamed').props.children.props.children
      expect(references.filter(child => child?.type === 'a').map(child => child.props.href)).toEqual([
        '/docs/other#anchor', '/root', 'https://example.org', '//example.org/file',
      ])
    } finally {
      rmSync(root, { force: true, recursive: true })
    }
  })

  test('renders Markdown headings with kebab-case anchor links', async () => {
    const root = tempDirectory('basis-markdown-headings-')
    const docs = join(root, 'docs')
    mkdirSync(docs)

    try {
      writeFileSync(
        join(docs, 'headings.mdx'),
        '## Number Formatting & Parsing\n\n### `Dialog.open`\n',
      )

      const result = await Bun.build({
        entrypoints: [join(docs, 'headings.mdx')],
        external: ['react/jsx-runtime'],
        plugins: [pluginMarkdown({ docsRoot: docs })],
        target: 'bun',
      })

      expect(result.success).toBe(true)
      const code = await result.outputs[0].text()
      expect(code).toContain('number-formatting-parsing')
      expect(code).toContain('dialog-open')
      expect(code).toContain('heading-anchor')
    } finally {
      rmSync(root, { force: true, recursive: true })
    }
  })

  test('injects the docs Mermaid component for Mermaid fences', async () => {
    const root = tempDirectory('basis-markdown-mermaid-')
    const docs = join(root, 'docs')
    mkdirSync(docs)

    try {
      writeFileSync(
        join(docs, 'diagram.mdx'),
        '# Diagram\n\n```mermaid\nflowchart TD\n  A[Start] --> B[Ship]\n```\n',
      )

      const result = await Bun.build({
        entrypoints: [join(docs, 'diagram.mdx')],
        external: ['basis/docs/mermaid', 'react/jsx-runtime'],
        plugins: [pluginMarkdown({ docsRoot: docs })],
        target: 'bun',
      })

      expect(result.success).toBe(true)
      const code = await result.outputs[0].text()
      expect(code).toContain('basis/docs/mermaid')
      expect(code).toContain('Mermaid')
    } finally {
      rmSync(root, { force: true, recursive: true })
    }
  })

  test('injects the docs Mermaid component for tilde Mermaid fences', async () => {
    const root = tempDirectory('basis-markdown-mermaid-tilde-')
    const docs = join(root, 'docs')
    mkdirSync(docs)

    try {
      writeFileSync(
        join(docs, 'diagram.mdx'),
        '# Diagram\n\n~~~mermaid\nflowchart TD\n  A[Start] --> B[Ship]\n~~~\n',
      )

      const result = await Bun.build({
        entrypoints: [join(docs, 'diagram.mdx')],
        external: ['basis/docs/mermaid', 'react/jsx-runtime'],
        plugins: [pluginMarkdown({ docsRoot: docs })],
        target: 'bun',
      })

      expect(result.success).toBe(true)
      const code = await result.outputs[0].text()
      expect(code).toContain('basis/docs/mermaid')
      expect(code).toContain('Mermaid')
    } finally {
      rmSync(root, { force: true, recursive: true })
    }
  })
})
