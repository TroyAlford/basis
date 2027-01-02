import { $insertTableColumnAtNode } from '@lexical/table'
import { $getNodeByKey, $getSelection, $isElementNode, $isRangeSelection, $isTextNode, createCommand } from 'lexical'
import { $mergeInsertedColumnCells } from './mergeInsertedColumnCells'
import { $tableCellFromSelection } from './tableCellFromSelection'

export const INSERT_TABLE_COLUMN_COMMAND = createCommand<'left' | 'right'>('INSERT_TABLE_COLUMN')

/**
 * Inserts empty column(s) to the left or right of the caret cell without
 * moving the caret. A caret inside a merged cell inserts a matching span of
 * columns rather than growing that cell.
 * @param side - `'left'` inserts before the current column; `'right'` after it.
 * @returns True when a column was inserted.
 */
export function $insertTableColumnBeside(side: 'left' | 'right'): boolean {
  const cell = $tableCellFromSelection()
  if (!cell) return false
  const selection = $getSelection()
  const anchorKey = $isRangeSelection(selection) ? selection.anchor.key : null
  const anchorOffset = $isRangeSelection(selection) ? selection.anchor.offset : 0
  const span = Math.max(1, cell.getColSpan())
  for (let index = 0; index < span; index += 1) {
    $insertTableColumnAtNode(cell, side === 'right', false)
  }
  $mergeInsertedColumnCells(cell, side, span)
  const node = anchorKey ? $getNodeByKey(anchorKey) : null
  if ($isTextNode(node) || $isElementNode(node)) node.select(anchorOffset, anchorOffset)
  return true
}
