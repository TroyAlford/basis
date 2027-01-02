import { TableNode } from '@lexical/table'
import type { EditorConfig, LexicalEditor, LexicalNode, NodeKey, SerializedElementNode, Spread } from 'lexical'
import { $applyNodeReplacement } from 'lexical'

type SerializedDocumentTableNode = Spread<{ className: string }, SerializedElementNode>

/**
 * A Lexical table that keeps the article `class` (info-box, floater, …).
 */
export class DocumentTableNode extends TableNode {
  __className = ''

  constructor(className = '', key?: NodeKey) {
    super(key)
    this.__className = className
  }

  static override clone(node: DocumentTableNode): DocumentTableNode {
    return new DocumentTableNode(node.__className, node.__key)
  }

  static override getType(): string {
    return 'article-table'
  }

  static override importJSON(serialized: SerializedDocumentTableNode): DocumentTableNode {
    return $createDocumentTableNode(serialized.className).updateFromJSON(serialized)
  }

  override afterCloneFrom(previous: this): void {
    super.afterCloneFrom(previous)
    this.__className = previous.__className
  }

  override createDOM(config: EditorConfig, editor?: LexicalEditor): HTMLElement {
    const element = super.createDOM(config, editor)
    this.#applyClass(element)
    return element
  }

  override exportJSON(): SerializedDocumentTableNode {
    return {
      ...super.exportJSON(),
      className: this.getClassName(),
    }
  }

  getClassName(): string {
    return this.getLatest().__className
  }

  setClassName(className: string): this {
    const writable = this.getWritable()
    writable.__className = className
    return writable
  }

  override updateDOM(previous: this, dom: HTMLElement, config: EditorConfig): boolean {
    const replace = super.updateDOM(previous, dom, config)
    this.#applyClass(dom)
    return replace
  }

  override updateFromJSON(serialized: SerializedDocumentTableNode): this {
    return super.updateFromJSON(serialized).setClassName(serialized.className ?? '')
  }

  #applyClass(element: HTMLElement): void {
    const table = element instanceof HTMLTableElement ? element : element.querySelector('table')
    const className = this.getClassName()
    if (table && className) table.setAttribute('class', className)
  }
}

/**
 * @param className - Document table class list.
 * @returns A new article table node.
 */
export function $createDocumentTableNode(className = ''): DocumentTableNode {
  return $applyNodeReplacement(new DocumentTableNode(className))
}

/**
 * @param node - Node to test.
 * @returns True when `node` is an article table.
 */
export function $isDocumentTableNode(node: LexicalNode | null | undefined): node is DocumentTableNode {
  return node instanceof DocumentTableNode
}
