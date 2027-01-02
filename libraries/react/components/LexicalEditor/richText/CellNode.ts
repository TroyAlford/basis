import type { DOMConversionMap, LexicalNode, NodeKey, SerializedElementNode, Spread } from 'lexical'
import { $applyNodeReplacement } from 'lexical'
import { attributesFromElement, convertJsxHost, JsxHostNode } from './JsxHostNode'

const NAMES = ['align', 'class', 'header', 'rows', 'span']

type SerializedCellNode = Spread<{ attributes: Record<string, string> }, SerializedElementNode>

/**
 * An article `<Cell>` inside a Grid.
 */
export class CellNode extends JsxHostNode {
  constructor(attributes: Record<string, string> = {}, key?: NodeKey) {
    super(attributes, key)
  }

  static getType(): string {
    return 'cell'
  }

  static clone(node: CellNode): CellNode {
    return new CellNode(node.__attributes, node.__key)
  }

  static importJSON(serialized: SerializedCellNode): CellNode {
    return $createCellNode(serialized.attributes)
  }

  static importDOM(): DOMConversionMap | null {
    const conversion = convertJsxHost(element => $createCellNode(attributesFromElement(element, NAMES)))
    return {
      cell: () => ({ conversion, priority: 1 as const }),
    }
  }

  override get jsxName(): string {
    return 'Cell'
  }
}

/**
 * @param attributes - Cell props.
 * @returns A new Cell node.
 */
export function $createCellNode(attributes: Record<string, string> = {}): CellNode {
  return $applyNodeReplacement(new CellNode(attributes))
}

/**
 * @param node - Node to test.
 * @returns True when `node` is a Cell.
 */
export function $isCellNode(node: LexicalNode | null | undefined): node is CellNode {
  return node instanceof CellNode
}
