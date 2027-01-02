import type { ElementNode, LexicalNode, RangeSelection } from 'lexical'

/**
 * @param block - HTML block that would be changed.
 * @param selection - Collapsed caret.
 * @returns True when the caret is at the start of the block's content.
 */
export function $caretAtStartOf(block: ElementNode, selection: RangeSelection): boolean {
  if (!selection.isCollapsed() || selection.anchor.offset !== 0) return false
  let node: LexicalNode | null = selection.anchor.getNode()
  while (node) {
    if (node === block) return true
    if (node.getPreviousSibling() !== null) return false
    node = node.getParent()
  }
  return false
}
