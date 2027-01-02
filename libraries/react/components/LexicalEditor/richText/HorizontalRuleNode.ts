import type { DOMConversionMap, LexicalNode, SerializedElementNode } from 'lexical'
import { $applyNodeReplacement, ElementNode } from 'lexical'

/**
 * An article `<hr />`.
 */
export class HorizontalRuleNode extends ElementNode {
  static getType(): string {
    return 'horizontalrule'
  }

  static clone(node: HorizontalRuleNode): HorizontalRuleNode {
    return new HorizontalRuleNode(node.__key)
  }

  static importJSON(): HorizontalRuleNode {
    return $createHorizontalRuleNode()
  }

  static importDOM(): DOMConversionMap | null {
    return {
      hr: () => ({
        conversion: () => ({ node: $createHorizontalRuleNode() }),
        priority: 1 as const,
      }),
    }
  }

  canBeEmpty(): boolean {
    return true
  }

  createDOM(): HTMLElement {
    return document.createElement('hr')
  }

  exportJSON(): SerializedElementNode {
    return {
      ...super.exportJSON(),
      type: 'horizontalrule',
      version: 1,
    }
  }

  isInline(): boolean {
    return false
  }

  updateDOM(): boolean {
    return false
  }
}

/**
 * @returns A new horizontal rule.
 */
export function $createHorizontalRuleNode(): HorizontalRuleNode {
  return $applyNodeReplacement(new HorizontalRuleNode())
}

/**
 * @param node - Node to test.
 * @returns True when `node` is a horizontal rule.
 */
export function $isHorizontalRuleNode(node: LexicalNode | null | undefined): node is HorizontalRuleNode {
  return node instanceof HorizontalRuleNode
}
