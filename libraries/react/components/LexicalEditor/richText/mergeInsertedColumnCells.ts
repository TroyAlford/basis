import type { TableCellNode } from '@lexical/table'
import { $isTableCellNode } from '@lexical/table'

/**
 * Merges the `count` cells just inserted beside `cell` into one spanning cell
 * in that row. Other rows keep one cell per inserted column.
 * @param cell - The caret cell that was inserted beside.
 * @param side - `'left'` or `'right'` of the cell.
 * @param count - How many columns were inserted.
 */
export function $mergeInsertedColumnCells(
  cell: TableCellNode,
  side: 'left' | 'right',
  count: number,
): void {
  if (count <= 1) return
  const extras: TableCellNode[] = []
  if (side === 'right') {
    let sibling = cell.getNextSibling()
    for (let index = 0; index < count; index += 1) {
      if (!$isTableCellNode(sibling)) return
      extras.push(sibling)
      sibling = sibling.getNextSibling()
    }
  } else {
    let sibling = cell.getPreviousSibling()
    for (let index = 0; index < count; index += 1) {
      if (!$isTableCellNode(sibling)) return
      extras.unshift(sibling)
      sibling = sibling.getPreviousSibling()
    }
  }
  extras[0].setColSpan(count)
  extras.slice(1).forEach(node => node.remove())
}
