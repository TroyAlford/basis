import { tempDirectory } from 'basis/testing'
import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type * as React from 'react'
import { buildDocs, discoverDocs, mdxToHTML, moduleToHTML } from './mdxToHTML'

/** Temporary docs trees to remove after each test. */
const directories: string[] = []

/**
 * Create a temporary repository containing the given files.
 * @param files - Map of repository-relative path to contents.
 * @returns The repository root.
 */
function fixture(files: Record<string, string>): string {
  const directory = tempDirectory('basis-docs-server')
  directories.push(directory)
  for (const [path, contents] of Object.entries(files)) {
    const absolute = join(directory, path)
    mkdirSync(dirname(absolute), { recursive: true })
    writeFileSync(absolute, contents)
  }
  return directory
}

/**
 * Read a discovered page, failing the test when it is absent.
 * @param site - The resolved site.
 * @param path - The route path to read.
 * @returns The page.
 */
function page(site: ReturnType<typeof discoverDocs>, path: string) {
  const found = site.pages.get(path)
  if (!found) throw new Error(`missing docs page: ${path}`)
  return found
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { force: true, recursive: true })
})

describe('discoverDocs', () => {
  test('keys index documents by directory and others by name', () => {
    const root = fixture({
      'docs/architecture/index.mdx': '---\ntitle: Architecture\n---\n',
      'docs/guides/setup.md': '# Setup\n',
      'docs/index.mdx': '# Home\n',
    })
    const site = discoverDocs({ root: join(root, 'docs'), title: 'Basis' })
    expect([...site.pages.keys()].sort()).toEqual(['', 'architecture', 'guides/setup'])
    expect(page(site, 'architecture').title).toBe('Architecture')
    expect(page(site, 'guides/setup').title).toBe('Setup')
    expect(page(site, '').title).toBe('Home')
  })
})

describe('mdxToHTML', () => {
  test('renders Markdown/MDX, strips front-matter, and builds navigation', async () => {
    const root = fixture({
      'docs/architecture/index.mdx': '---\ntitle: Architecture\n---\n\n# Architecture\n\nSee [home](../index.mdx).\n',
      'docs/index.mdx': '# Home\n',
    })
    const site = discoverDocs({ root: join(root, 'docs') })
    const html = await mdxToHTML(site, page(site, 'architecture'))
    expect(html).toContain(
      '<h1 id="architecture">Architecture' +
      '<a class="heading-anchor" href="#architecture" aria-label="Link to Architecture">#</a></h1>',
    )
    expect(html).not.toContain('title: Architecture')
    expect(html).toContain('href="/docs"')
  })

  test('reserves authored MDX IDs when linking repeated Markdown headings', async () => {
    const root = fixture({
      'docs/index.mdx': '# Examples\n\n## Examples\n\n<h2 id="examples">Custom</h2>\n',
    })
    const site = discoverDocs({ root: join(root, 'docs') })
    const html = await mdxToHTML(site, page(site, ''))
    expect(html).toContain('<h1 id="examples-2">Examples<a class="heading-anchor" href="#examples-2"')
    expect(html).toContain('<h2 id="examples-3">Examples<a class="heading-anchor" href="#examples-3"')
    expect(html).toContain('<h2 id="examples">Custom</h2>')
  })

  test('uses explicit ordered navigation with section headings', async () => {
    const root = fixture({ 'docs/guide.mdx': '# Guide\n', 'docs/index.mdx': '# Home\n' })
    const site = discoverDocs({
      navigation: [
        {
          children: [
            { href: '/', title: 'Home' },
            { href: '/guide', title: 'Guide' },
          ],
          href: 'section:start',
          section: true,
          title: 'Start',
        },
      ],
      root: join(root, 'docs'),
      route: '/',
    })
    const html = await mdxToHTML(site, page(site, ''))
    const section = html.indexOf('section-title">Start')
    const home = html.indexOf('href="/"')
    const guide = html.indexOf('href="/guide"')
    expect(section).toBeGreaterThan(-1)
    expect(home).toBeGreaterThan(section)
    expect(guide).toBeGreaterThan(home)
  })

  test('renders Mermaid fences to SVG at build time', async () => {
    const root = fixture({ 'docs/index.mdx': '# Home\n\n```mermaid\nflowchart TD\n  A-->B\n```\n' })
    const site = discoverDocs({ root: join(root, 'docs') })
    const html = await mdxToHTML(site, page(site, ''))
    expect(html).toContain('mermaid-diagram component')
    expect(html).toContain('<svg')
    expect(html).not.toContain('esm.sh/mermaid')
  })

  test('preserves fenced code language metadata', async () => {
    const root = fixture({ 'docs/index.mdx': '# Home\n\n```ts\nconst answer = 42\n```\n' })
    const site = discoverDocs({ root: join(root, 'docs') })
    const html = await mdxToHTML(site, page(site, ''))
    expect(html).toContain('class="language-ts"')
    expect(html).toContain('const answer = 42')
  })
})

describe('buildDocs', () => {
  test('writes each page as <route>/index.html', async () => {
    const root = fixture({ 'docs/architecture/index.mdx': '# Architecture\n', 'docs/index.mdx': '# Home\n' })
    const site = discoverDocs({ root: join(root, 'docs'), route: '/' })
    const out = join(root, 'out')
    const written = await buildDocs(site, out)
    expect(written.length).toBe(2)
    expect(existsSync(join(out, 'index.html'))).toBe(true)
    expect(existsSync(join(out, 'architecture', 'index.html'))).toBe(true)
  })
})

describe('navigation', () => {
  test('sorts generic documentation roots by title', () => {
    const Component = (): React.ReactNode => null
    const root = fixture({ 'docs/index.mdx': '# Home\n' })
    const site = discoverDocs({
      pages: [
        { component: Component, path: '/zeta', title: 'Zeta' },
        { component: Component, path: '/alpha', title: 'Alpha' },
      ],
      root: join(root, 'docs'),
      route: '/',
    })
    const alpha = site.modules.get('/alpha')
    if (!alpha) throw new Error('missing /alpha module')
    const html = moduleToHTML(site, alpha, '/alpha')
    expect(html.indexOf('href="/alpha"')).toBeLessThan(html.indexOf('href="/zeta"'))
  })

  test('nests a page module under its declared parent', () => {
    const Component = (): React.ReactNode => null
    const root = fixture({ 'docs/index.mdx': '# Home\n' })
    const site = discoverDocs({
      pages: [
        { component: Component, path: '/icons', title: 'Icons' },
        { component: Component, parent: '/icons', path: '/icons/moon', title: 'MoonPhase' },
      ],
      root: join(root, 'docs'),
      route: '/',
    })
    const iconsModule = site.modules.get('/icons')
    if (!iconsModule) throw new Error('missing /icons module')
    const html = moduleToHTML(site, iconsModule, '/icons')
    const parentIndex = html.indexOf('href="/icons"')
    const childIndex = html.indexOf('href="/icons/moon"')
    expect(parentIndex).toBeGreaterThan(-1)
    expect(childIndex).toBeGreaterThan(parentIndex)
  })
})
