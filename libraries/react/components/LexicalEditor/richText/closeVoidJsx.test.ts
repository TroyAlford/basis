import { describe, expect, test } from 'bun:test'
import { closeVoidJsx } from './closeVoidJsx'

describe('LexicalEditor/closeVoidJsx', () => {
  test('leaves HTML void tags self-closing so Chrome does not parse a second br', () => {
    expect(closeVoidJsx('<blockquote>Foo<br />Bar</blockquote>'))
      .toBe('<blockquote>Foo<br />Bar</blockquote>')
    expect(closeVoidJsx('<p>Foo<hr />Bar</p>')).toBe('<p>Foo<hr />Bar</p>')
  })

  test('expands self-closing custom tags so they do not swallow siblings', () => {
    expect(closeVoidJsx('<Include from="terms-of-service" />\n<p>Hello</p>'))
      .toBe('<Include from="terms-of-service"></Include>\n<p>Hello</p>')
  })
})
