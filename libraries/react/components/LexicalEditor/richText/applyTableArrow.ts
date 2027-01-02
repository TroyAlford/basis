import type { TableCellNode, TableNode } from '@lexical/table'
import { $computeTableMapSkipCellCheck, $getTableNodeFromLexicalNodeOrThrow, $isTableNode } from '@lexical/table'
import type { ElementNode } from 'lexical'
import { $findMatchingParent, $getSelection, $isElementNode, $isRangeSelection, $isRootNode } from 'lexical'
import { $isCalloutNode } from './CalloutNode'
import { $isCaretAtEndOf, $isCaretAtStartOf } from './caretAtElementEdge'
import { $removeEmptyParagraphsExceptCaret } from './removeEmptyParagraphs'
import { $selectInsideTableCell } from './selectInsideTableCell'
import { $selectOrInsertParagraphBeside } from './selectOrInsertParagraphBeside'
import { $tableCellFromSelection } from './tableCellFromSelection'

export type TableArrowDirection = 'down' | 'left' | 'right' | 'up'

/**
 * Moves between table rows, or out of (and back into) the table at the edges.
 * When the table is the first or last child of a Callout, a further arrow
 * injects a paragraph outside the Callout.
 * @param direction - Arrow key direction.
 * @returns True when the key was handled.
 */
export function $applyTableArrow(direction: TableArrowDirection): boolean {
  const handled = $tableCellFromSelection()
    ? $moveInsideTable(direction)
    : $moveAroundTable(direction)
  if (handled) $removeEmptyParagraphsExceptCaret()
  return handled
}

/**
 * @param direction - Arrow key direction.
 * @returns True when the caret moved inside or out of the table.
 */
function $moveInsideTable(direction: TableArrowDirection): boolean {
  const cell = $tableCellFromSelection()
  if (!cell) return false
  const table = $getTableNodeFromLexicalNodeOrThrow(cell)
  const [map, cellMap] = $computeTableMapSkipCellCheck(table, cell, cell)
  if (!cellMap || map.length === 0) return false
  const lastRow = map.length - 1
  const lastColumn = map[0].length - 1
  const endRow = cellMap.startRow + cell.getRowSpan() - 1
  const endColumn = cellMap.startColumn + cell.getColSpan() - 1
  if (direction === 'up') {
    if (cellMap.startRow === 0) {
      $selectOrInsertParagraphBeside(table, 'before')
      return true
    }
    const above = map[cellMap.startRow - 1]?.[cellMap.startColumn]?.cell
    if (!above) return false
    $selectInsideTableCell(above)
    return true
  }
  if (direction === 'down') {
    if (endRow === lastRow) {
      $selectOrInsertParagraphBeside(table, 'after')
      return true
    }
    const below = map[endRow + 1]?.[cellMap.startColumn]?.cell
    if (!below) return false
    $selectInsideTableCell(below)
    return true
  }
  if (direction === 'left') {
    if (cellMap.startRow !== 0 || cellMap.startColumn !== 0) return false
    if (!$isCaretAtStartOf(cell)) return false
    $selectOrInsertParagraphBeside(table, 'before')
    return true
  }
  if (endRow !== lastRow || endColumn !== lastColumn) return false
  if (!$isCaretAtEndOf(cell)) return false
  $selectOrInsertParagraphBeside(table, 'after')
  return true
}

/**
 * Handles arrows when the caret is in a block beside a table, or at the
 * start/end of a Callout that wraps a table.
 * @param direction - Arrow key direction.
 * @returns True when the caret moved.
 */
function $moveAroundTable(direction: TableArrowDirection): boolean {
  const block = $hostBlock()
  if (!block) return false
  const parent = block.getParent()
  if (!parent) return false
  const next = block.getNextSibling()
  const previous = block.getPreviousSibling()
  const backward = direction === 'left' || direction === 'up'
  if (backward) {
    if (direction === 'left' && !$isCaretAtStartOf(block)) return false
    if ($isTableNode(previous)) {
      const last = $lastTableCell(previous)
      if (!last) return false
      $selectInsideTableCell(last)
      return true
    }
    if (previous || $isRootNode(parent)) return false
    $selectOrInsertParagraphBeside(parent, 'before')
    return true
  }
  if (direction === 'right' && !$isCaretAtEndOf(block)) return false
  if ($isTableNode(next)) {
    const first = $firstTableCell(next)
    if (!first) return false
    $selectInsideTableCell(first)
    return true
  }
  if (next || $isRootNode(parent)) return false
  $selectOrInsertParagraphBeside(parent, 'after')
  return true
}

/**
 * @returns The block that is a direct child of the root or a Callout.
 */
function $hostBlock(): ElementNode | null {
  const selection = $getSelection()
  if (!$isRangeSelection(selection)) return null
  const anchor = selection.anchor.getNode()
  const match = $findMatchingParent(anchor, node => {
    if (!$isElementNode(node)) return false
    const parent = node.getParent()
    return $isRootNode(parent) || $isCalloutNode(parent)
  })
  return $isElementNode(match) ? match : null
}

/**
 * @param table - Table to read.
 * @returns The first visual cell, or `null`.
 */
function $firstTableCell(table: TableNode): TableCellNode | null {
  const [map] = $computeTableMapSkipCellCheck(table, null, null)
  return map[0]?.[0]?.cell ?? null
}

/**
 * @param table - Table to read.
 * @returns The last visual cell, or `null`.
 */
function $lastTableCell(table: TableNode): TableCellNode | null {
  const [map] = $computeTableMapSkipCellCheck(table, null, null)
  const row = map.at(-1)
  return row?.at(-1)?.cell ?? null
}
