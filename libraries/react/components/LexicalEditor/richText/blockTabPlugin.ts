import { $getTableCellNodeFromLexicalNode } from '@lexical/table'
import type { LexicalEditor } from 'lexical'
import { $getSelection, $isRangeSelection, COMMAND_PRIORITY_HIGH, KEY_TAB_COMMAND } from 'lexical'
import { $applyBlockTab } from './applyBlockTab'

/**
 * Tab indents; Shift+Tab outdents. Prevents the browser from moving focus.
 * Inside a table, Tab is left for cell navigation.
 * @param editor - Lexical editor to subscribe.
 * @returns Unsubscribe.
 */
export function registerBlockTab(editor: LexicalEditor): () => void {
  return editor.registerCommand(KEY_TAB_COMMAND, event => {
    const selection = $getSelection()
    if ($isRangeSelection(selection) && $getTableCellNodeFromLexicalNode(selection.anchor.getNode())) {
      return false
    }
    $applyBlockTab(Boolean(event?.shiftKey))
    event?.preventDefault()
    return true
  }, COMMAND_PRIORITY_HIGH)
}
