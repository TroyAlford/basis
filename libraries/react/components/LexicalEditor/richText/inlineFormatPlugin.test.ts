import { describe, expect, test } from 'bun:test'
import type { TextFormatType } from 'lexical'
import { formatFromShortcut } from './inlineFormatPlugin'

/**
 * Resolve a simulated keyboard event.
 * @param init - Key and modifier state.
 * @returns Matching text format.
 */
function shortcut(init: KeyboardEventInit): TextFormatType | null {
  return formatFromShortcut(new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    ...init,
  }))
}

describe('LexicalEditor/formatFromShortcut', () => {
  test('maps Cmd and Ctrl letter keys to bold, italic, and underline', () => {
    expect(shortcut({ key: 'b', metaKey: true })).toBe('bold')
    expect(shortcut({ ctrlKey: true, key: 'B' })).toBe('bold')
    expect(shortcut({ key: 'i', metaKey: true })).toBe('italic')
    expect(shortcut({ ctrlKey: true, key: 'I' })).toBe('italic')
    expect(shortcut({ key: 'u', metaKey: true })).toBe('underline')
    expect(shortcut({ ctrlKey: true, key: 'U' })).toBe('underline')
  })

  test('maps Cmd/Ctrl+` to code and Cmd/Ctrl+Shift+` to strikethrough', () => {
    expect(shortcut({ code: 'Backquote', key: '`', metaKey: true })).toBe('code')
    expect(shortcut({ code: 'Backquote', ctrlKey: true, key: '`' })).toBe('code')
    expect(shortcut({
      code: 'Backquote',
      key: '~',
      metaKey: true,
      shiftKey: true,
    })).toBe('strikethrough')
    expect(shortcut({
      code: 'Backquote',
      ctrlKey: true,
      key: '`',
      shiftKey: true,
    })).toBe('strikethrough')
  })

  test('does not treat Ctrl+~ without Shift+Backquote as strikethrough', () => {
    expect(shortcut({ ctrlKey: true, key: '~' })).toBeNull()
  })

  test('ignores shortcuts with Alt or without Cmd/Ctrl', () => {
    expect(shortcut({ altKey: true, key: 'u', metaKey: true })).toBeNull()
    expect(shortcut({ key: 'u' })).toBeNull()
  })
})
