import type { LexicalEditor } from 'lexical'
import { COMMAND_PRIORITY_HIGH, KEY_BACKSPACE_COMMAND } from 'lexical'
import { $applyBlockBackspace } from './applyBlockBackspace'

/**
 * Backspace deletes a preceding `br`, outdents list items, joins compatible
 * blocks, or demotes a heading/quote (`h3`→`h2`→`h1`→`p`, `blockquote`→`p`).
 * @param editor - Lexical editor to subscribe.
 * @returns Unsubscribe.
 */
export function registerBlockBackspace(editor: LexicalEditor): () => void {
  return editor.registerCommand(KEY_BACKSPACE_COMMAND, event => {
    if (!$applyBlockBackspace()) return false
    event?.preventDefault()
    return true
  }, COMMAND_PRIORITY_HIGH)
}
