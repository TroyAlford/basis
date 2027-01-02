import { mergeRegister } from '@lexical/utils'
import type { LexicalEditor, TextFormatType } from 'lexical'
import { COMMAND_PRIORITY_HIGH, FORMAT_TEXT_COMMAND, KEY_DOWN_COMMAND } from 'lexical'
import { TextFormatDecoration } from './TextFormatDecoration'

/**
 * Maps Cmd/Ctrl+B/I/U, Cmd/Ctrl+`, and Cmd/Ctrl+Shift+` to inline formats.
 * @param event - Keydown from the active Lexical editor.
 * @returns Format to toggle, or null when the event is not a format shortcut.
 */
export function formatFromShortcut(event: KeyboardEvent): TextFormatType | null {
  if (!(event.metaKey || event.ctrlKey) || event.altKey) return null
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key
  const backquote = event.code === 'Backquote' || key === '`' || key === '~'
  if (backquote && event.shiftKey) return 'strikethrough'
  if (backquote && !event.shiftKey && key !== '~') return 'code'
  if (event.shiftKey) return null
  if (key === 'b') return 'bold'
  if (key === 'i') return 'italic'
  if (key === 'u') return 'underline'
  return null
}

/**
 * Routes Lexical text-format commands (toolbar and keyboard shortcuts) through InlineDecoration.
 * @param editor - Lexical editor to subscribe.
 * @returns Unsubscribe.
 */
export function registerInlineFormat(editor: LexicalEditor): () => void {
  return mergeRegister(
    editor.registerCommand(FORMAT_TEXT_COMMAND, format => {
      TextFormatDecoration.$toggle(format)
      return true
    }, COMMAND_PRIORITY_HIGH),
    editor.registerCommand(KEY_DOWN_COMMAND, event => {
      const format = formatFromShortcut(event)
      if (!format) return false
      event.preventDefault()
      TextFormatDecoration.$toggle(format)
      return true
    }, COMMAND_PRIORITY_HIGH),
  )
}
