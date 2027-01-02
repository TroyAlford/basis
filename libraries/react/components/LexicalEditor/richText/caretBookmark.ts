import type { LexicalNode } from 'lexical'
import { $getRoot, $getSelection, $isElementNode, $isRangeSelection, $isTextNode } from 'lexical'

interface CaretBookmark {
  offset: number,
  path: number[],
}

/**
 * @returns A path from the root to the caret, or `null` when there is none.
 */
export function $caretBookmark(): CaretBookmark | null {
  const selection = $getSelection()
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) return null
  const path: number[] = []
  let node: LexicalNode | null = selection.anchor.getNode()
  while (node && node.getKey() !== 'root') {
    path.unshift(node.getIndexWithinParent())
    node = node.getParent()
  }
  return { offset: selection.anchor.offset, path }
}

/**
 * Places the caret at a previously captured path, ignoring a stale path.
 * @param bookmark - Path captured before the tree was replaced.
 */
export function $restoreCaretBookmark(bookmark: CaretBookmark): void {
  let node: LexicalNode | null = $getRoot()
  for (const index of bookmark.path) {
    if (!$isElementNode(node)) return
    node = node.getChildAtIndex(index)
    if (!node) return
  }
  if ($isTextNode(node)) {
    const offset = Math.min(bookmark.offset, node.getTextContentSize())
    node.select(offset, offset)
    return
  }
  if ($isElementNode(node)) {
    const offset = Math.min(bookmark.offset, node.getChildrenSize())
    node.select(offset, offset)
  }
}
