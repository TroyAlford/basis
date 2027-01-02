import { describe, expect, test } from 'bun:test'
import { $getRoot } from 'lexical'
import { createDocumentEditor } from './createDocumentEditor'
import { $exportDocumentHtml } from './exportDocumentHtml'
import { $importDocumentHtml } from './importDocumentHtml'

/**
 * Convert a document through the Lexical model.
 * @param html - Input markup.
 * @returns Serialized markup.
 */
function load(html: string): string {
  const editor = createDocumentEditor()
  let exported = ''
  editor.update(() => {
    $importDocumentHtml(editor, html)
    exported = $exportDocumentHtml()
    expect($getRoot().getChildrenSize()).toBeGreaterThan(0)
  }, { discrete: true })
  return exported
}

describe('LexicalEditor document conversion', () => {
  test('loads paragraphs with newlines between block tags', () => {
    const exported = load('<p>First</p>\n<p>Second</p>')
    expect(exported).toContain('<p>First</p>')
    expect(exported).toContain('<p>Second</p>')
    expect(exported).toContain('</p>\n<p>')
  })

  test('wraps root-level text so Lexical does not reject the tree', () => {
    expect(() => load('Hello world')).not.toThrow()
    expect(load('Hello world')).toContain('Hello world')
  })

  test('wraps markdown leftover lines sitting between HTML blocks', () => {
    expect(() => load('<p>First</p>\n# Title\n<p>Second</p>')).not.toThrow()
    const exported = load('<p>First</p>\n# Title\n<p>Second</p>')
    expect(exported).toContain('<p>First</p>')
    expect(exported).toContain('<p>Second</p>')
    expect(exported).toContain('Title')
  })

  test('keeps a following paragraph when Include is self-closing', () => {
    const exported = load('<Include from="terms-of-service" />\n<p>Hello</p>')
    expect(exported).toContain('<Include from="terms-of-service" />')
    expect(exported).toContain('<p>Hello</p>')
  })

  test('loads paragraph indent from data-indent', () => {
    expect(load('<p data-indent={1}>Foo</p>')).toBe('<p data-indent={1}>Foo</p>')
    expect(load('<p data-indent="2">Foo</p>')).toBe('<p data-indent={2}>Foo</p>')
  })

  test('loads paragraph align from data-align', () => {
    expect(load('<p data-align="center">Foo</p>')).toBe('<p data-align="center">Foo</p>')
    expect(load('<p data-align="right">Foo</p>')).toBe('<p data-align="right">Foo</p>')
  })

  test('loads paragraph align from class="centered"', () => {
    expect(load('<p class="centered">Foo</p>')).toBe('<p data-align="center">Foo</p>')
  })

  test('round-trips a single br inside a blockquote', () => {
    expect(load('<blockquote>Foo<br />Bar</blockquote>')).toBe('<blockquote>Foo<br />Bar</blockquote>')
  })

  test('round-trips a br even when it sits on its own line', () => {
    expect(load('<blockquote>Foo\n<br />\nBar</blockquote>')).toBe('<blockquote>Foo<br />Bar</blockquote>')
  })

  test('round-trips an HTML table instead of flattening it to paragraphs', () => {
    const exported = load('<table class="info-box"><tr><th>Size</th><td>7</td></tr></table>')
    expect(exported).toContain('<table')
    expect(exported).toContain('class="info-box"')
    expect(exported).toContain('<th>')
    expect(exported).toContain('Size')
    expect(exported).toContain('<td>')
    expect(exported).toContain('7')
    expect(exported).not.toMatch(/<p>Size/)
    expect(exported).not.toContain('<Callout')
  })

  test('wraps a callout table in Callout and strips chrome classes', () => {
    const exported = load('<table class="callout rules"><tr><th>Size</th><td>7</td></tr></table>')
    expect(exported).toContain('<Callout variant="rules">')
    expect(exported).toContain('<table>')
    expect(exported).toContain('<th>Size</th>')
    expect(exported).not.toContain('class="callout')
    expect(exported).toContain('</Callout>')
  })

  test('moves floater and variant from the table onto the Callout', () => {
    const exported = load(
      '<table class="info-box floater right callout info"><tr><td>x</td></tr></table>',
    )
    expect(exported).toContain('float="right"')
    expect(exported).toContain('variant="info"')
    expect(exported).toContain('<Callout')
    expect(exported).toContain('<table>')
    expect(exported).not.toContain('info-box')
    expect(exported).not.toContain('floater')
    expect(exported).not.toContain('class="')
  })
})
