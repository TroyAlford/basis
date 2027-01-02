import { $isTableNode } from '@lexical/table'
import type { LexicalNode } from 'lexical'
import { $createParagraphNode, $isElementNode } from 'lexical'
import { $isCalloutNode } from './CalloutNode'

/**
 * Moves the caret to the sibling on `side`, or inserts an empty paragraph
 * when there is no text block to land in.
 * @param node - Node to sit beside.
 * @param side - `'before'` or `'after'` the node.
 */
export function $selectOrInsertParagraphBeside(node: LexicalNode, side: 'after' | 'before'): void {
  const sibling = side === 'after' ? node.getNextSibling() : node.getPreviousSibling()
  if (sibling && $isElementNode(sibling) && !$isTableNode(sibling) && !$isCalloutNode(sibling)) {
    if (side === 'after') sibling.selectStart()
    else sibling.selectEnd()
    return
  }
  const paragraph = $createParagraphNode()
  if (side === 'after') node.insertAfter(paragraph)
  else node.insertBefore(paragraph)
  paragraph.selectStart()
}
