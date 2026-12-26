import { describe, expect, test } from 'bun:test'
import { anchorHeadings, headingSlug } from './headingAnchors'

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

})
