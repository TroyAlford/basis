import { describe, expect, test } from 'bun:test'
import { blockMarkdownShortcut } from './blockMarkdownShortcut'

describe('LexicalEditor/blockMarkdownShortcut', () => {
  test('maps hashes to heading levels', () => {
    expect(blockMarkdownShortcut('#')).toEqual({ kind: 'heading', tag: 'h1' })
    expect(blockMarkdownShortcut('##')).toEqual({ kind: 'heading', tag: 'h2' })
    expect(blockMarkdownShortcut('######')).toEqual({ kind: 'heading', tag: 'h6' })
  })

  test('#. is an ordered list, not h1', () => {
    expect(blockMarkdownShortcut('#.')).toEqual({ kind: 'ol' })
  })

  test('maps quote, ul, and numbered ol markers', () => {
    expect(blockMarkdownShortcut('>')).toEqual({ kind: 'quote' })
    expect(blockMarkdownShortcut('*')).toEqual({ kind: 'ul' })
    expect(blockMarkdownShortcut('1.')).toEqual({ kind: 'ol' })
    expect(blockMarkdownShortcut('12.')).toEqual({ kind: 'ol' })
  })

  test('ignores incomplete or interior markers', () => {
    expect(blockMarkdownShortcut('')).toBeNull()
    expect(blockMarkdownShortcut('##x')).toBeNull()
    expect(blockMarkdownShortcut('**')).toBeNull()
  })
})
