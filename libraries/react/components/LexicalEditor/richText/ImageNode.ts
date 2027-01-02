import type { DOMConversionMap, LexicalNode, NodeKey, SerializedElementNode, Spread } from 'lexical'
import { $applyNodeReplacement } from 'lexical'
import { attributesFromElement, convertJsxHost, JsxHostNode } from './JsxHostNode'

const NAMES = ['alt', 'float', 'src', 'title']

type SerializedImageNode = Spread<{ attributes: Record<string, string> }, SerializedElementNode>

/**
 * An article `<Image>` host.
 */
export class ImageNode extends JsxHostNode {
  constructor(attributes: Record<string, string> = {}, key?: NodeKey) {
    super(attributes, key)
  }

  static getType(): string {
    return 'image'
  }

  static clone(node: ImageNode): ImageNode {
    return new ImageNode(node.__attributes, node.__key)
  }

  static importJSON(serialized: SerializedImageNode): ImageNode {
    return $createImageNode(serialized.attributes)
  }

  static importDOM(): DOMConversionMap | null {
    const conversion = convertJsxHost(element => $createImageNode(attributesFromElement(element, NAMES)))
    return {
      image: () => ({ conversion, priority: 1 as const }),
      img: () => ({ conversion, priority: 1 as const }),
    }
  }

  override createDOM(): HTMLElement {
    const element = document.createElement('img')
    this.applyHostDom(element)
    return element
  }

  override get jsxName(): string {
    return 'Image'
  }
}

/**
 * @param attributes - Image props.
 * @returns A new Image node.
 */
export function $createImageNode(attributes: Record<string, string> = {}): ImageNode {
  return $applyNodeReplacement(new ImageNode(attributes))
}

/**
 * @param node - Node to test.
 * @returns True when `node` is an Image.
 */
export function $isImageNode(node: LexicalNode | null | undefined): node is ImageNode {
  return node instanceof ImageNode
}
