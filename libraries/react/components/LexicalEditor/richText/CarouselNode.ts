import type { DOMConversionMap, LexicalNode, NodeKey, SerializedElementNode, Spread } from 'lexical'
import { $applyNodeReplacement } from 'lexical'
import { attributesFromElement, convertJsxHost, JsxHostNode } from './JsxHostNode'

const NAMES = ['id', 'size']

type SerializedCarouselNode = Spread<{ attributes: Record<string, string> }, SerializedElementNode>

/**
 * An article `<Carousel>` block.
 */
export class CarouselNode extends JsxHostNode {
  constructor(attributes: Record<string, string> = {}, key?: NodeKey) {
    super(attributes, key)
  }

  static getType(): string {
    return 'carousel'
  }

  static clone(node: CarouselNode): CarouselNode {
    return new CarouselNode(node.__attributes, node.__key)
  }

  static importJSON(serialized: SerializedCarouselNode): CarouselNode {
    return $createCarouselNode(serialized.attributes)
  }

  static importDOM(): DOMConversionMap | null {
    const conversion = convertJsxHost(element => $createCarouselNode(attributesFromElement(element, NAMES)))
    return {
      carousel: () => ({ conversion, priority: 1 as const }),
    }
  }

  override get jsxName(): string {
    return 'Carousel'
  }
}

/**
 * @param attributes - Carousel props.
 * @returns A new Carousel node.
 */
export function $createCarouselNode(attributes: Record<string, string> = {}): CarouselNode {
  return $applyNodeReplacement(new CarouselNode(attributes))
}

/**
 * @param node - Node to test.
 * @returns True when `node` is a Carousel.
 */
export function $isCarouselNode(node: LexicalNode | null | undefined): node is CarouselNode {
  return node instanceof CarouselNode
}
