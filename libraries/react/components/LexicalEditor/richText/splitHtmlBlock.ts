import type { ElementNode, LexicalNode, RangeSelection } from 'lexical'
import { $getSelection, $isElementNode, $isRangeSelection, $isTextNode } from 'lexical'
import { $firstText } from './firstText'
import { $createHtmlBlock } from './htmlBlock'
import { $lastText } from './lastText'

/**
 * Splits an HTML block at the caret. Content after the caret moves into a new
 * sibling tagged `nextTag`. Both sides are whitespace-trimmed at the cut.
 * @param block - Block containing the caret (`p`, heading, quote, or `li`).
 * @param nextTag - Tag for the block that receives the trailing content.
 * @returns The new block, or `null` when the caret is not inside `block`.
 */
export function $splitHtmlBlock(block: ElementNode, nextTag: string): ElementNode | null {
  const selection = $getSelection()
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) return null
  if (!$isInside(block, selection.anchor.getNode())) return null

  const next = $createHtmlBlock(nextTag)
  $moveAfterCaretInto(block, next, selection)
  $trimEndText(block)
  $trimStartText(next)
  block.insertAfter(next)

  const first = $firstText(next)
  if (first) first.select(0, 0)
  else next.select(0, 0)
  return next
}

/**
 * @param block - Ancestor to test.
 * @param node - Node that should be inside `block`.
 * @returns True when `node` is `block` or a descendant of it.
 */
function $isInside(block: ElementNode, node: LexicalNode): boolean {
  const key = block.getKey()
  let current: LexicalNode | null = node
  while (current) {
    if (current.getKey() === key) return true
    current = current.getParent()
  }
  return false
}

/**
 * Moves nodes after the caret from `block` into `next`.
 * @param block - Source block.
 * @param next - Destination block.
 * @param selection - Collapsed caret inside `block`.
 */
function $moveAfterCaretInto(
  block: ElementNode,
  next: ElementNode,
  selection: RangeSelection,
): void {
  let node = $firstNodeAfterCaret(selection)
  if (!node || !$isInside(block, node) || node.getKey() === block.getKey()) return

  while (node && node.getKey() !== block.getKey()) {
    const parent = node.getParent()
    if (!parent) break
    const following = [node, ...node.getNextSiblings()]
    if (parent.getKey() === block.getKey()) {
      next.append(...following)
      return
    }
    node = parent
  }
}

/**
 * @param selection - Collapsed caret.
 * @returns The first node that belongs after the caret, splitting text if needed.
 */
function $firstNodeAfterCaret(selection: RangeSelection): LexicalNode | null {
  const node = selection.anchor.getNode()
  const offset = selection.anchor.offset
  if ($isTextNode(node)) {
    const size = node.getTextContentSize()
    if (offset === 0) return node
    if (offset >= size) return $nextNodeAfter(node)
    const parts = node.splitText(offset)
    return parts[1] ?? $nextNodeAfter(parts[0])
  }
  if ($isElementNode(node)) return node.getChildAtIndex(offset) ?? $nextNodeAfter(node)
  return $nextNodeAfter(node)
}

/**
 * @param node - Node whose following neighbor is needed.
 * @returns The next sibling, or the next sibling of the nearest ancestor that has one.
 */
function $nextNodeAfter(node: LexicalNode): LexicalNode | null {
  const next = node.getNextSibling()
  if (next) return next
  const parent = node.getParent()
  if (!parent) return null
  return $nextNodeAfter(parent)
}

/**
 * @param block - Block whose last text should lose trailing whitespace.
 */
function $trimEndText(block: ElementNode): void {
  const last = $lastText(block)
  if (!last) return
  last.setTextContent(last.getTextContent().trimEnd())
  if (last.getTextContent() === '') last.remove()
}

/**
 * @param block - Block whose first text should lose leading whitespace.
 */
function $trimStartText(block: ElementNode): void {
  const first = $firstText(block)
  if (!first) return
  first.setTextContent(first.getTextContent().trimStart())
  if (first.getTextContent() === '') first.remove()
}
