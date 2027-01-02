import type { LexicalEditor } from 'lexical'
import { COMMAND_PRIORITY_LOW, SELECTION_CHANGE_COMMAND } from 'lexical'
import { $removeEmptyParagraphsExceptCaret } from './removeEmptyParagraphs'

/**
 * Drops empty paragraphs once the caret leaves them.
 * @param editor - Document editor.
 * @returns Unsubscribe.
 */
export function registerEmptyParagraphs(editor: LexicalEditor): () => void {
  return editor.registerCommand(SELECTION_CHANGE_COMMAND, () => {
    $removeEmptyParagraphsExceptCaret()
    return false
  }, COMMAND_PRIORITY_LOW)
}
