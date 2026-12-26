import { describe, expect, test } from 'bun:test'
import { anchorHeadings, anchorHeadingsInHtml, headingSlug } from './headingAnchors'

describe('heading anchors', () => {
  test('kebab-cases heading text', () => {
    expect(headingSlug('  Usage Examples  ')).toBe('usage-examples')
    expect(headingSlug('Number Formatting & Parsing')).toBe('number-formatting-parsing')
    expect(headingSlug('Dialog.open')).toBe('dialog-open')
  })

  test('adds ids and hash links to rendered headings while preserving existing links', () => {
    const root = document.createElement('div')
    root.innerHTML = [
      '<h1>Icons</h1>',
      '<h2>Usage Examples</h2>',
      '<h3><code>Dialog.open</code></h3>',
      '<h2 id="kept">Heading with <a href="#already">existing link</a></h2>',
    ].join('')
    anchorHeadings(root)

    const h1 = root.querySelector('h1') as HTMLElement
    const h2 = root.querySelectorAll('h2')[0] as HTMLElement
    const h3 = root.querySelector('h3') as HTMLElement
    const existing = root.querySelectorAll('h2')[1] as HTMLElement

    expect(h1.id).toBe('icons')
    expect(h1.querySelector('a.heading-anchor')?.getAttribute('href')).toBe('#icons')
    expect(h2.id).toBe('usage-examples')
    expect(h2.querySelector('a.heading-anchor')?.textContent).toBe('#')
    expect(h3.id).toBe('dialog-open')
    expect(existing.querySelectorAll('a')).toHaveLength(1)
    expect(existing.querySelector('a')?.getAttribute('href')).toBe('#already')
  })

  test('adds anchors to static heading HTML and decodes entities', () => {
    const html = [
      '<h2>Number Formatting &amp; Parsing</h2>',
      '<h3><code>Dialog.open</code></h3>',
      '<h2 id="custom">Existing <a href="#custom">#</a></h2>',
    ].join('')
    const result = anchorHeadingsInHtml(html)

    expect(result).toContain('<h2 id="number-formatting-parsing">Number Formatting &amp; Parsing')
    expect(result).toContain('href="#number-formatting-parsing"')
    expect(result).toContain('<h3 id="dialog-open"><code>Dialog.open</code>')
    expect(result).toContain('href="#dialog-open"')
    expect(result.match(/href="#custom"/g)).toHaveLength(1)
  })
})
