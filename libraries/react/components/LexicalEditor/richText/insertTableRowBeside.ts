import { $insertTableRowAtNode } from '@lexical/table'
import { $getNodeByKey, $getSelection, $isElementNode, $isRangeSelection, $isTextNode, createCommand } from 'lexical'
import { $mergeInsertedRowCells } from './mergeInsertedRowCells'
import { $tableCellFromSelection } from './tableCellFromSelection'

export const INSERT_TABLE_ROW_COMMAND = createCommand<'above' | 'below'>('INSERT_TABLE_ROW')

/**
 * Inserts empty row(s) above or below the caret cell without moving the caret.
 * A caret inside a merged cell inserts a matching span of rows rather than
 * growing that cell.
 * @param side - `'above'` inserts before the current row; `'below'` after it.
 * @returns True when a row was inserted.
 */
export function $insertTableRowBeside(side: 'above' | 'below'): boolean {
  const cell = $tableCellFromSelection()
  if (!cell) return false
  const selection = $getSelection()
  const anchorKey = $isRangeSelection(selection) ? selection.anchor.key : null
  const anchorOffset = $isRangeSelection(selection) ? selection.anchor.offset : 0
  const span = Math.max(1, cell.getRowSpan())
  for (let index = 0; index < span; index += 1) {
    $insertTableRowAtNode(cell, side === 'below')
  }
  $mergeInsertedRowCells(cell, side, span)
  const node = anchorKey ? $getNodeByKey(anchorKey) : null
  if ($isTextNode(node) || $isElementNode(node)) node.select(anchorOffset, anchorOffset)
  return true
}
