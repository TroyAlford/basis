import type { TableCellNode, TableMapType, TableMapValueType } from '@lexical/table'
import { $computeTableMapSkipCellCheck, $getTableNodeFromLexicalNodeOrThrow, $insertTableRowAtNode, $isTableCellNode, $isTableRowNode } from '@lexical/table'
import { $selectInsideTableCell } from './selectInsideTableCell'
import { $tableCellFromSelection } from './tableCellFromSelection'

/**
 * Tab in a table moves to the next cell. In the last cell of the last row it
 * inserts a row and moves to that row's first cell. Shift+Tab moves to the
 * start of the previous cell, wrapping to the previous row.
 * @param shiftKey - True when Shift+Tab.
 * @returns True when Tab was handled.
 */
export function $applyTableTab(shiftKey: boolean): boolean {
  const cell = $tableCellFromSelection()
  if (!cell) return false
  const table = $getTableNodeFromLexicalNodeOrThrow(cell)
  const [map, cellMap] = $computeTableMapSkipCellCheck(table, cell, cell)
  if (!cellMap || map.length === 0) return false
  if (shiftKey) {
    const previous = $previousTableCell(map, cellMap)
    if (previous) {
      $selectInsideTableCell(previous)
      return true
    }
    table.selectPrevious()
    return true
  }
  const lastRow = map.length - 1
  const lastColumn = map[0].length - 1
  const endRow = cellMap.startRow + cell.getRowSpan() - 1
  const endColumn = cellMap.startColumn + cell.getColSpan() - 1
  if (endRow === lastRow && endColumn === lastColumn) {
    $insertTableRowAtNode(cell, true)
    const row = table.getLastChild()
    if (!$isTableRowNode(row)) return true
    const first = row.getFirstChild()
    if ($isTableCellNode(first)) $selectInsideTableCell(first)
    return true
  }
  const next = endColumn < lastColumn
    ? map[cellMap.startRow][endColumn + 1]?.cell
    : map[endRow + 1]?.[0]?.cell
  if (!next) return false
  $selectInsideTableCell(next)
  return true
}

/**
 * @param map - Visual grid of the table.
 * @param cellMap - Caret cell's map entry.
 * @returns The previous visual cell, or `null` at the first cell.
 */
function $previousTableCell(map: TableMapType, cellMap: TableMapValueType): TableCellNode | null {
  if (cellMap.startColumn > 0) return map[cellMap.startRow][cellMap.startColumn - 1]?.cell ?? null
  if (cellMap.startRow === 0) return null
  const previousRow = map[cellMap.startRow - 1]
  return previousRow[previousRow.length - 1]?.cell ?? null
}
