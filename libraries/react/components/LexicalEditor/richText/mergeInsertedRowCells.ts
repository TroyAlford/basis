import type { TableCellNode } from '@lexical/table'
import { $computeTableMapSkipCellCheck, $getTableNodeFromLexicalNodeOrThrow } from '@lexical/table'

/**
 * Merges the `count` cells just inserted above or below `cell` in the same
 * column into one spanning cell. Other columns keep one cell per inserted row.
 * @param cell - The caret cell that was inserted beside.
 * @param side - `'above'` or `'below'` the cell.
 * @param count - How many rows were inserted.
 */
export function $mergeInsertedRowCells(
  cell: TableCellNode,
  side: 'above' | 'below',
  count: number,
): void {
  if (count <= 1) return
  const table = $getTableNodeFromLexicalNodeOrThrow(cell)
  const [map, cellMap] = $computeTableMapSkipCellCheck(table, cell, cell)
  if (!cellMap) return
  const startRow = side === 'below'
    ? cellMap.startRow + cell.getRowSpan()
    : cellMap.startRow - count
  const column = cellMap.startColumn
  const first = map[startRow]?.[column]
  if (!first || first.startRow !== startRow) return
  const extras: TableCellNode[] = []
  for (let row = startRow + 1; row < startRow + count; row += 1) {
    const entry = map[row]?.[column]
    if (entry && entry.cell !== first.cell && entry.startRow === row) extras.push(entry.cell)
  }
  first.cell.setRowSpan(count)
  extras.forEach(node => node.remove())
}
