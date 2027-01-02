import type { LexicalEditor } from 'lexical'
import { COMMAND_PRIORITY_HIGH, KEY_ENTER_COMMAND } from 'lexical'
import { $applyBlockEnter } from './applyBlockEnter'
import { $insertHtmlBreak } from './insertHtmlBreak'

/**
 * Enter at the start of a non-empty block matches Backspace. An empty list
 * item outdents (or becomes a paragraph at root). Otherwise it splits at the
 * caret. Shift+Enter inserts an HTML `br`.
 * @param editor - Lexical editor to subscribe.
 * @returns Unsubscribe.
 */
export function registerBlockEnter(editor: LexicalEditor): () => void {
  return editor.registerCommand(KEY_ENTER_COMMAND, event => {
    const applied = event?.shiftKey ? $insertHtmlBreak() : $applyBlockEnter()
    if (!applied) return false
    event?.preventDefault()
    return true
  }, COMMAND_PRIORITY_HIGH)
}
