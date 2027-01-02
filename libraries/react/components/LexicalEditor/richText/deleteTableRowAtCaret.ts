import { $computeTableMapSkipCellCheck, $deleteTableRowAtSelection, $getTableNodeFromLexicalNodeOrThrow } from '@lexical/table'
import { createCommand } from 'lexical'
import { $selectOrInsertParagraphBeside } from './selectOrInsertParagraphBeside'
import { $tableCellFromSelection } from './tableCellFromSelection'

export const DELETE_TABLE_ROW_COMMAND = createCommand('DELETE_TABLE_ROW')

/**
 * Deletes the visual row(s) of the caret cell. A merged cell that only covers
 * those rows shrinks and keeps its text; a caret inside a merged cell deletes
 * every row that cell covers.
 * @returns True when a row was deleted.
 */
export function $deleteTableRowAtCaret(): boolean {
  const cell = $tableCellFromSelection()
  if (!cell) return false
  const table = $getTableNodeFromLexicalNodeOrThrow(cell)
  const [map, cellMap] = $computeTableMapSkipCellCheck(table, cell, cell)
  if (!cellMap || map.length === 0) return false
  if (cell.getRowSpan() >= map.length) {
    $selectOrInsertParagraphBeside(table, 'before')
    table.remove()
    return true
  }
  $deleteTableRowAtSelection()
  return true
}
