import type { LexicalNode } from 'lexical'
import { $getSelection, $isElementNode, $isRangeSelection, $isTextNode } from 'lexical'
import { $isHtmlBreak, $isHtmlListItem, isHtmlBlock } from './htmlBlock'

/**
 * Removes an HTML `br` (or Lexical line break) immediately before the caret.
 * @returns True when a break was removed.
 */
export function $deleteHtmlBreak(): boolean {
  const selection = $getSelection()
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) return false

  const node = selection.anchor.getNode()
  const offset = selection.anchor.offset

  if ($isTextNode(node) && offset === 0) {
    const previous = $previousInsideBlock(node)
    if (!previous || !$isHtmlBreak(previous)) return false
    previous.remove()
    return true
  }

  if ($isElementNode(node) && offset > 0) {
    const previous = node.getChildAtIndex(offset - 1)
    if (!previous || !$isHtmlBreak(previous)) return false
    previous.remove()
    return true
  }

  return false
}

/**
 * @param node - Node whose preceding sibling is needed.
 * @returns The previous sibling, walking out of nested inlines but not out of
 *   the HTML block.
 */
function $previousInsideBlock(node: LexicalNode): LexicalNode | null {
  const previous = node.getPreviousSibling()
  if (previous) return previous
  const parent = node.getParent()
  if (!parent || isHtmlBlock(parent)) return null
  if ($isHtmlListItem(parent)) return null
  return $previousInsideBlock(parent)
}
