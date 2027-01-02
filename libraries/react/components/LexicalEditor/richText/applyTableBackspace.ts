import { $computeTableMapSkipCellCheck, $getTableNodeFromLexicalNodeOrThrow } from '@lexical/table'
import { $getSelection, $isRangeSelection } from 'lexical'
import { $isCaretAtStartOf } from './caretAtElementEdge'
import { $deleteTableRowAtCaret } from './deleteTableRowAtCaret'
import { $tableCellFromSelection } from './tableCellFromSelection'

/**
 * Backspace at the start of the first cell of an empty table row deletes
 * that row.
 * @returns True when the row was deleted.
 */
export function $applyTableBackspace(): boolean {
  const cell = $tableCellFromSelection()
  if (!cell) return false
  const selection = $getSelection()
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) return false
  if (!$isCaretAtStartOf(cell)) return false
  const table = $getTableNodeFromLexicalNodeOrThrow(cell)
  const [map, cellMap] = $computeTableMapSkipCellCheck(table, cell, cell)
  if (!cellMap || cellMap.startColumn !== 0) return false
  const row = map[cellMap.startRow]
  if (!row) return false
  const empty = row.every(entry => (
    entry.startRow !== cellMap.startRow || entry.cell.getTextContent() === ''
  ))
  if (!empty) return false
  return $deleteTableRowAtCaret()
}
