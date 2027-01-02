import type { DOMConversionMap, LexicalNode, NodeKey, SerializedElementNode, Spread } from 'lexical'
import { $applyNodeReplacement } from 'lexical'
import { attributesFromElement, convertJsxHost, JsxHostNode } from './JsxHostNode'

const NAMES = ['class', 'from', 'sections']

type SerializedIncludeNode = Spread<{ attributes: Record<string, string> }, SerializedElementNode>

/**
 * An article `<Include />` host.
 */
export class IncludeNode extends JsxHostNode {
  constructor(attributes: Record<string, string> = {}, key?: NodeKey) {
    super(attributes, key)
  }

  static getType(): string {
    return 'include'
  }

  static clone(node: IncludeNode): IncludeNode {
    return new IncludeNode(node.__attributes, node.__key)
  }

  static importJSON(serialized: SerializedIncludeNode): IncludeNode {
    return $createIncludeNode(serialized.attributes)
  }

  static importDOM(): DOMConversionMap | null {
    const conversion = convertJsxHost(element => $createIncludeNode(attributesFromElement(element, NAMES)))
    return {
      include: () => ({ conversion, priority: 1 as const }),
    }
  }

  override get jsxName(): string {
    return 'Include'
  }
}

/**
 * @param attributes - Include props.
 * @returns A new Include node.
 */
export function $createIncludeNode(attributes: Record<string, string> = {}): IncludeNode {
  return $applyNodeReplacement(new IncludeNode(attributes))
}

/**
 * @param node - Node to test.
 * @returns True when `node` is an Include.
 */
export function $isIncludeNode(node: LexicalNode | null | undefined): node is IncludeNode {
  return node instanceof IncludeNode
}
