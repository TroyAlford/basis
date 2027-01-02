import type { ElementNode, TextNode } from 'lexical'
import { $isElementNode, $isTextNode } from 'lexical'

/**
 * @param node - Subtree root.
 * @returns The last text node in document order.
 */
export function $lastText(node: ElementNode): TextNode | null {
  const children = node.getChildren()
  for (let index = children.length - 1; index >= 0; index -= 1) {
    const child = children[index]
    if ($isTextNode(child)) return child
    if ($isElementNode(child)) {
      const nested = $lastText(child)
      if (nested) return nested
    }
  }
  return null
}
