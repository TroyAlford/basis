import type { TableCellNode } from '@lexical/table'

/**
 * Places the caret at the start of a table cell's inner block.
 * @param cell - Cell to move into.
 */
export function $selectInsideTableCell(cell: TableCellNode): void {
  const first = cell.getFirstDescendant()
  if (first === null) {
    cell.selectStart()
    return
  }
  first.getParentOrThrow().selectStart()
}
