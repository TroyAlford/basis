import type { TableCellNode } from '@lexical/table'
import { $getTableCellNodeFromLexicalNode, $isTableSelection } from '@lexical/table'
import { $getSelection, $isRangeSelection } from 'lexical'

/**
 * The table cell that owns the caret or table selection focus.
 * @returns The cell, or `null` when the selection is outside a table.
 */
export function $tableCellFromSelection(): TableCellNode | null {
  const selection = $getSelection()
  if ($isTableSelection(selection)) {
    return $getTableCellNodeFromLexicalNode(selection.focus.getNode())
  }
  if (!$isRangeSelection(selection)) return null
  return $getTableCellNodeFromLexicalNode(selection.anchor.getNode())
}
