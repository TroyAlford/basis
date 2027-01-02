import type { ElementNode } from 'lexical'
import { $findMatchingParent, $getSelection, $isElementNode, $isRangeSelection } from 'lexical'
import { isHtmlBlock } from './htmlBlock'

/**
 * The HTML block at or next to the caret (`p`, `h1`–`h6`, `blockquote`).
 * Prefers a node the caret is inside; if the caret sits between siblings,
 * uses the following block, then the previous.
 * @returns The nearest HTML block, or `null`.
 */
export function $nearestHtmlBlock(): ElementNode | null {
  const selection = $getSelection()
  if (!$isRangeSelection(selection)) return null

  const anchor = selection.anchor.getNode()
  const inside = $findMatchingParent(anchor, isHtmlBlock)
  if (inside) return inside

  if ($isElementNode(anchor)) {
    const children = anchor.getChildren()
    const next = children[selection.anchor.offset]
    if (isHtmlBlock(next)) return next
    const previous = children[selection.anchor.offset - 1]
    if (isHtmlBlock(previous)) return previous
  }

  return null
}

export { isHtmlBlock }
