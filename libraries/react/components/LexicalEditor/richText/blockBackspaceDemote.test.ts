import { describe, expect, test } from 'bun:test'
import { blockBackspaceDemote } from './blockBackspaceDemote'

describe('LexicalEditor/blockBackspaceDemote', () => {
  test('steps headings down one level', () => {
    expect(blockBackspaceDemote('h6')).toBe('h5')
    expect(blockBackspaceDemote('h5')).toBe('h4')
    expect(blockBackspaceDemote('h4')).toBe('h3')
    expect(blockBackspaceDemote('h3')).toBe('h2')
    expect(blockBackspaceDemote('h2')).toBe('h1')
  })

  test('h1 and blockquote become paragraphs', () => {
    expect(blockBackspaceDemote('h1')).toBe('p')
    expect(blockBackspaceDemote('blockquote')).toBe('p')
  })

  test('paragraphs and other tags are unchanged', () => {
    expect(blockBackspaceDemote('p')).toBeNull()
    expect(blockBackspaceDemote('li')).toBeNull()
    expect(blockBackspaceDemote('div')).toBeNull()
  })
})
