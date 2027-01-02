import { $getNodeByKey, $getSelection, $isRangeSelection, $isTextNode } from 'lexical'
import { $indentHtmlListItem, $outdentHtmlListItemForTab } from './indentHtmlListItem'
import { $nearestHtmlBlock } from './nearestHtmlBlock'
import { $nearestHtmlListItem } from './nearestHtmlListItem'

/**
 * Tab indents the current HTML block or nests a list item. Shift+Tab outdents.
 * A base-level list item and an unindented paragraph are left unchanged.
 * @param shift - True when Shift is held (outdent).
 * @returns True when the Tab key was handled (including no-ops).
 */
export function $applyBlockTab(shift: boolean): boolean {
  const li = $nearestHtmlListItem()
  if (li) {
    return $withPreservedCaret(() => (
      shift ? $outdentHtmlListItemForTab(li) : $indentHtmlListItem(li)
    ))
  }

  const block = $nearestHtmlBlock()
  if (!block) return true
  const indent = block.getIndent()
  if (shift) {
    if (indent < 1) return true
    block.setIndent(indent - 1)
    return true
  }
  block.setIndent(indent + 1)
  return true
}

/**
 * Runs a list mutation, then restores the caret offset on the same text node.
 * @param run - Mutation that may move the current list item.
 * @returns The mutation result.
 */
function $withPreservedCaret(run: () => boolean): boolean {
  const selection = $getSelection()
  if (!$isRangeSelection(selection)) return run()
  const key = selection.anchor.key
  const offset = selection.anchor.offset
  const result = run()
  const node = $getNodeByKey(key)
  if ($isTextNode(node)) {
    const next = Math.min(offset, node.getTextContentSize())
    node.select(next, next)
  }
  return result
}
