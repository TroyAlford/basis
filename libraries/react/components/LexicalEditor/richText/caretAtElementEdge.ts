import type { ElementNode } from 'lexical'
import { $getSelection, $isElementNode, $isRangeSelection, $isTextNode } from 'lexical'

/**
 * @param node - Element that should own the caret.
 * @returns True when the collapsed caret is at the start of `node`.
 */
export function $isCaretAtStartOf(node: ElementNode): boolean {
  const selection = $getSelection()
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) return false
  if (selection.anchor.offset !== 0) return false
  let current = selection.anchor.getNode()
  while (current) {
    if (current === node) return true
    if (current.getPreviousSibling() !== null) return false
    const parent = current.getParent()
    if (parent === null) return false
    current = parent
  }
  return false
}

/**
 * @param node - Element that should own the caret.
 * @returns True when the collapsed caret is at the end of `node`.
 */
export function $isCaretAtEndOf(node: ElementNode): boolean {
  const selection = $getSelection()
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) return false
  const anchor = selection.anchor
  const anchorNode = anchor.getNode()
  if ($isTextNode(anchorNode) && anchor.offset !== anchorNode.getTextContentSize()) return false
  if ($isElementNode(anchorNode) && anchor.offset !== anchorNode.getChildrenSize()) return false
  let current = anchorNode
  while (current) {
    if (current === node) return true
    if (current.getNextSibling() !== null) return false
    const parent = current.getParent()
    if (parent === null) return false
    current = parent
  }
  return false
}
