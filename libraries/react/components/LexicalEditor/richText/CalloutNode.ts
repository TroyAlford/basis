import type { DOMConversionMap, ElementDOMSlot, LexicalNode, NodeKey, SerializedElementNode, Spread } from 'lexical'
import { $applyNodeReplacement, setDOMUnmanaged } from 'lexical'
import { attributesFromElement, convertJsxHost, JsxHostNode } from './JsxHostNode'

import './Callout.styles.ts'

const NAMES = ['align', 'float', 'id', 'variant']

type SerializedCalloutNode = Spread<{ attributes: Record<string, string> }, SerializedElementNode>

/**
 * An article `<Callout>` block.
 */
export class CalloutNode extends JsxHostNode {
  constructor(attributes: Record<string, string> = {}, key?: NodeKey) {
    super(attributes, key)
  }

  static getType(): string {
    return 'callout'
  }

  static clone(node: CalloutNode): CalloutNode {
    return new CalloutNode(node.__attributes, node.__key)
  }

  static importJSON(serialized: SerializedCalloutNode): CalloutNode {
    return $createCalloutNode(serialized.attributes)
  }

  static importDOM(): DOMConversionMap | null {
    const conversion = convertJsxHost(element => $createCalloutNode(attributesFromElement(element, NAMES)))
    return {
      aside: (element: HTMLElement) => (
        element.classList.contains('callout') || element.hasAttribute('data-variant')
          ? { conversion, priority: 1 as const }
          : null
      ),
      callout: () => ({ conversion, priority: 1 as const }),
    }
  }

  override createDOM(): HTMLElement {
    const element = document.createElement('aside')
    this.applyHostDom(element)
    const type = document.createElement('div')
    type.setAttribute('aria-hidden', 'true')
    type.className = 'type'
    setDOMUnmanaged(type)
    const content = document.createElement('div')
    content.className = 'content'
    element.append(type, content)
    return element
  }

  override getDOMSlot(element: HTMLElement): ElementDOMSlot {
    const content = element.querySelector(':scope > .content')
    return content instanceof HTMLElement
      ? super.getDOMSlot(element).withElement(content)
      : super.getDOMSlot(element)
  }

  override get jsxName(): string {
    return 'Callout'
  }
}

/**
 * @param attributes - Callout props.
 * @returns A new Callout node.
 */
export function $createCalloutNode(attributes: Record<string, string> = {}): CalloutNode {
  return $applyNodeReplacement(new CalloutNode(attributes))
}

/**
 * @param node - Node to test.
 * @returns True when `node` is a Callout.
 */
export function $isCalloutNode(node: LexicalNode | null | undefined): node is CalloutNode {
  return node instanceof CalloutNode
}
