import { describe, expect, test } from 'bun:test'
import { navigation, pages as publishedPages, routes } from './routes'

/**
 * Routes that must remain addressable after the monorepo documentation
 * foundation. Demo-only routes folded into their parent pages are excluded.
 */
const EXISTING = [
  '/',
  '/architecture',
  '/components/auto-complete',
  '/components/await',
  '/components/button',
  '/components/carousel',
  '/components/checkbox-editor',
  '/components/component',
  '/components/dialog',
  '/components/dropdown-menu',
  '/components/editor',
  '/components/enum-editor',
  '/components/help',
  '/components/image',
  '/components/link',
  '/components/menu',
  '/components/mermaid',
  '/components/lexical-editor',
  '/components/number-editor',
  '/components/notification',
  '/components/option-group',
  '/components/overlay-provider',
  '/components/responsive',
  '/components/router',
  '/components/table',
  '/components/tag',
  '/components/tags-editor',
  '/components/text-editor',
  '/components/theme',
  '/components/toggle-editor',
  '/components/toolbar',
  '/components/tooltip',
  '/compliance',
  '/contributing',
  '/css-linting',
  '/engineering-principles',
  '/guides',
  '/icons',
  '/markdown-linting',
  '/mixins',
  '/reference',
  '/testing',
]

describe('docs routes', () => {
  test('every interactive page supplies its own preview introduction', () => {
    const missing = publishedPages.filter(page => !page.markdown && !('introduction' in page.component))
    expect(missing.map(page => page.path)).toEqual([])
  })

  test('keeps every canonical deep link and the new monorepo pages', () => {
    const pages = routes.filter(route => !route.section).map(route => route.path)

    expect(new Set(pages).size).toBe(pages.length)
    for (const path of EXISTING) expect(pages).toContain(path)
    expect(pages).not.toContain('/components/router/guard-demo')
    expect(pages).not.toContain('/icons/MoonPhase')

    expect(pages).toContain('/react')
    expect(pages).toContain('/installation')
    expect(pages).toContain('/server')
    expect(pages).toContain('/server/database')
    expect(pages).toContain('/server/query-language')
    expect(pages).toContain('/server/authorization')
    expect(pages).toContain('/server/authoring')
    expect(pages).toContain('/server/schema')
    expect(pages).toContain('/configuration')
    expect(pages).toContain('/logging')
    expect(pages).toContain('/oauth')
    expect(pages).toContain('/utilities')
    expect(pages).toContain('/cli')
    expect(pages).toContain('/eslint')
    expect(pages).toContain('/typescript')
    expect(pages).toContain('/build-plugins')
    expect(pages).toContain('/review')
    expect(pages).toContain('/workspaces')
    expect(pages).toContain('/ci')
  })

  test('publishes the exact top-level section order', () => {
    expect(navigation.map(entry => entry.title)).toEqual([
      'Philosophy',
      'Getting Started',
      'Server & Core Libraries',
      'React Foundations',
      'React Components',
      'Development & Tooling',
    ])
    expect(navigation.every(entry => entry.section)).toBe(true)
  })
})
