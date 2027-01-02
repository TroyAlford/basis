import { $computeTableMapSkipCellCheck, $getTableNodeFromLexicalNodeOrThrow, $insertTableRowAtNode } from '@lexical/table'
import { $selectInsideTableCell } from './selectInsideTableCell'
import { $tableCellFromSelection } from './tableCellFromSelection'

/**
 * Enter in a table cell moves to the cell below, inserting a row when the
 * caret is on the last grid row.
 * @returns True when the key was handled.
 */
export function $applyTableEnter(): boolean {
  const cell = $tableCellFromSelection()
  if (!cell) return false
  const table = $getTableNodeFromLexicalNodeOrThrow(cell)
  const [map, cellMap] = $computeTableMapSkipCellCheck(table, cell, cell)
  if (!cellMap) return false
  const nextRow = cellMap.startRow + cell.getRowSpan()
  if (nextRow >= map.length) $insertTableRowAtNode(cell, true)
  const [nextMap] = $computeTableMapSkipCellCheck(table, null, null)
  const below = nextMap[nextRow]?.[cellMap.startColumn]?.cell
  if (below) $selectInsideTableCell(below)
  return true
}
