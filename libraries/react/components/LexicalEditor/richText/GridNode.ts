import type { DOMConversionMap, LexicalNode, NodeKey, SerializedElementNode, Spread } from 'lexical'
import { $applyNodeReplacement } from 'lexical'
import { attributesFromElement, convertJsxHost, JsxHostNode } from './JsxHostNode'

const NAMES = ['align', 'class', 'columns', 'float', 'gap', 'id', 'rows', 'variant']

type SerializedGridNode = Spread<{ attributes: Record<string, string> }, SerializedElementNode>

/**
 * An article `<Grid>` block.
 */
export class GridNode extends JsxHostNode {
  constructor(attributes: Record<string, string> = {}, key?: NodeKey) {
    super(attributes, key)
  }

  static getType(): string {
    return 'grid'
  }

  static clone(node: GridNode): GridNode {
    return new GridNode(node.__attributes, node.__key)
  }

  static importJSON(serialized: SerializedGridNode): GridNode {
    return $createGridNode(serialized.attributes)
  }

  static importDOM(): DOMConversionMap | null {
    const conversion = convertJsxHost(element => $createGridNode(attributesFromElement(element, NAMES)))
    return {
      grid: () => ({ conversion, priority: 1 as const }),
    }
  }

  override get jsxName(): string {
    return 'Grid'
  }
}

/**
 * @param attributes - Grid props.
 * @returns A new Grid node.
 */
export function $createGridNode(attributes: Record<string, string> = {}): GridNode {
  return $applyNodeReplacement(new GridNode(attributes))
}

/**
 * @param node - Node to test.
 * @returns True when `node` is a Grid.
 */
export function $isGridNode(node: LexicalNode | null | undefined): node is GridNode {
  return node instanceof GridNode
}
