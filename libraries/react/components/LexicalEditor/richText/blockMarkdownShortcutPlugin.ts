import type { LexicalEditor } from 'lexical'
import { COMMAND_PRIORITY_HIGH, KEY_DOWN_COMMAND } from 'lexical'
import { $applyBlockMarkdownShortcut } from './applyBlockMarkdownShortcut'

/**
 * Restores `## `, `> `, `* `, `1. `, and `#. ` at the start of a block.
 * @param editor - Lexical editor to subscribe.
 * @returns Unsubscribe.
 */
export function registerBlockMarkdownShortcut(editor: LexicalEditor): () => void {
  return editor.registerCommand(KEY_DOWN_COMMAND, event => {
    if (event.key !== ' ' && event.code !== 'Space') return false
    if (event.metaKey || event.ctrlKey || event.altKey) return false
    if (!$applyBlockMarkdownShortcut()) return false
    event.preventDefault()
    return true
  }, COMMAND_PRIORITY_HIGH)
}
