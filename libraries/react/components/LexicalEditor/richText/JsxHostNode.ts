import type { DOMConversionOutput, NodeKey, SerializedElementNode, Spread } from 'lexical'
import { ElementNode } from 'lexical'

const DATA_ATTRIBUTES = [
  'align',
  'columns',
  'float',
  'from',
  'gap',
  'header',
  'rows',
  'sections',
  'span',
  'variant',
]

type SerializedJsxHostNode = Spread<{
  attributes: Record<string, string>,
  jsxName: string,
}, SerializedElementNode>

/**
 * A flow-level JSX host (`Callout`, `Grid`, `Cell`, `Include`, …).
 */
export abstract class JsxHostNode extends ElementNode {
  __attributes: Record<string, string>

  constructor(attributes: Record<string, string> = {}, key?: NodeKey) {
    super(key)
    this.__attributes = { ...attributes }
  }

  abstract get jsxName(): string

  /**
   * Writes host classes and JSX attributes onto the editor DOM element.
   * @param element - Element created for this node.
   */
  applyHostDom(element: HTMLElement): void {
    const attributes = this.getJsxAttributes()
    element.classList.add(this.jsxName.toLowerCase(), 'component')
    for (const name of DATA_ATTRIBUTES) {
      const value = attributes[name]
      if (value) {
        element.setAttribute(name, value)
        element.setAttribute(`data-${name}`, value)
      } else {
        element.removeAttribute(name)
        element.removeAttribute(`data-${name}`)
      }
    }
    for (const [name, value] of Object.entries(attributes)) {
      if (DATA_ATTRIBUTES.includes(name)) continue
      if (name === 'class') {
        for (const token of value.split(/\s+/)) if (token) element.classList.add(token)
        continue
      }
      if (value) element.setAttribute(name, value)
      else element.removeAttribute(name)
    }
  }

  canBeEmpty(): boolean {
    return true
  }

  createDOM(): HTMLElement {
    const element = document.createElement(this.jsxName.toLowerCase())
    this.applyHostDom(element)
    return element
  }

  exportJSON(): SerializedJsxHostNode {
    return {
      ...super.exportJSON(),
      attributes: this.getJsxAttributes(),
      jsxName: this.jsxName,
      type: this.getType(),
      version: 1,
    }
  }

  getJsxAttributes(): Record<string, string> {
    return { ...this.getLatest().__attributes }
  }

  isInline(): boolean {
    return false
  }

  /**
   * @param name - Attribute name.
   * @returns Attribute value, if set.
   */
  jsxAttribute(name: string): string | undefined {
    const value = this.getJsxAttributes()[name]
    return value || undefined
  }

  /**
   * @param name - Attribute name.
   * @param value - Next value, or `undefined` to remove.
   */
  setJsxAttribute(name: string, value: string | undefined): void {
    const self = this.getWritable()
    if (value === undefined || value === '') {
      self.__attributes = Object.fromEntries(
        Object.entries(self.__attributes).filter(([key]) => key !== name),
      )
      return
    }
    self.__attributes = { ...self.__attributes, [name]: value }
  }

  updateDOM(_prev: this, dom: HTMLElement): boolean {
    this.applyHostDom(dom)
    return false
  }
}

/**
 * Reads named attributes from a DOM element into a props map.
 * @param element - Parsed HTML/JSX element.
 * @param names - Attribute names to copy.
 * @returns Attribute map.
 */
export function attributesFromElement(element: HTMLElement, names: string[]): Record<string, string> {
  const attributes: Record<string, string> = {}
  for (const name of names) {
    const hasName = element.hasAttribute(name)
    const hasData = element.hasAttribute(`data-${name}`)
    if (!hasName && !hasData) continue
    const value = (hasName ? element.getAttribute(name) : element.getAttribute(`data-${name}`)) ?? ''
    attributes[name] = value === '' ? 'true' : value
  }
  return attributes
}

/**
 * Converts a DOM element into a JSX host node.
 * @param create - Node factory.
 * @returns Lexical DOM conversion output.
 */
export function convertJsxHost(
  create: (element: HTMLElement) => JsxHostNode,
): (element: HTMLElement) => DOMConversionOutput {
  return (element: HTMLElement): DOMConversionOutput => ({ node: create(element) })
}
