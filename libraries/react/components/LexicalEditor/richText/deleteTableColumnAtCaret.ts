import { $computeTableMapSkipCellCheck, $deleteTableColumnAtSelection, $getTableNodeFromLexicalNodeOrThrow } from '@lexical/table'
import { createCommand } from 'lexical'
import { $selectOrInsertParagraphBeside } from './selectOrInsertParagraphBeside'
import { $tableCellFromSelection } from './tableCellFromSelection'

export const DELETE_TABLE_COLUMN_COMMAND = createCommand('DELETE_TABLE_COLUMN')

/**
 * Deletes the visual column(s) of the caret cell. A merged cell that only
 * covers those columns shrinks and keeps its text; a caret inside a merged
 * cell deletes every column that cell covers.
 * @returns True when a column was deleted.
 */
export function $deleteTableColumnAtCaret(): boolean {
  const cell = $tableCellFromSelection()
  if (!cell) return false
  const table = $getTableNodeFromLexicalNodeOrThrow(cell)
  const [map, cellMap] = $computeTableMapSkipCellCheck(table, cell, cell)
  if (!cellMap || map.length === 0) return false
  if (cell.getColSpan() >= map[0].length) {
    $selectOrInsertParagraphBeside(table, 'before')
    table.remove()
    return true
  }
  $deleteTableColumnAtSelection()
  return true
}
