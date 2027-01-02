import type { ElementNode, TextNode } from 'lexical'
import { $isElementNode, $isTextNode } from 'lexical'

/**
 * @param node - Subtree root.
 * @returns The first text node in document order.
 */
export function $firstText(node: ElementNode): TextNode | null {
  for (const child of node.getChildren()) {
    if ($isTextNode(child)) return child
    if ($isElementNode(child)) {
      const nested = $firstText(child)
      if (nested) return nested
    }
  }
  return null
}
