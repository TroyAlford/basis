import type { LexicalEditor, LexicalNode } from 'lexical'
import { $findMatchingParent, $getNodeByKey, $getSelection, $isNodeSelection, $isRangeSelection } from 'lexical'
import { $isCalloutNode } from './CalloutNode'
import { $isGridNode } from './GridNode'
import { $isImageNode } from './ImageNode'
import type { JsxHostNode } from './JsxHostNode'

/**
 * A flow JSX host (Callout, Grid, …) whose `float` / `align` the toolbar can edit.
 */
export class JsxBlock {
  /**
   * @param editor - Lexical editor that owns this JSX node.
   * @param node - The JSX host node.
   */
  constructor(
    readonly editor: LexicalEditor,
    readonly node: JsxHostNode,
  ) { }

  /**
   * Finds the JSX host wrapping the current selection. Must run inside a Lexical read or update.
   * @param editor - Document editor.
   * @returns The nearest JSX block, or `null`.
   */
  static $nearest(editor: LexicalEditor): JsxBlock | null {
    const selection = $getSelection()
    if ($isRangeSelection(selection)) {
      const host = $findMatchingParent(selection.anchor.getNode(), isJsxHost)
      return host ? new JsxBlock(editor, host) : null
    }
    if (!$isNodeSelection(selection)) return null
    for (const node of selection.getNodes()) {
      const host = isJsxHost(node) ? node : $findMatchingParent(node, isJsxHost)
      if (host) return new JsxBlock(editor, host)
    }
    return null
  }

  /**
   * Finds the JSX host wrapping the selection.
   * @param editor - Document editor.
   * @returns The nearest JSX block, or `null`.
   */
  static nearest(editor: LexicalEditor | null): JsxBlock | null {
    if (!editor) return null
    return editor.read('pending', () => this.$nearest(editor))
  }

  /**
   * @returns Current `align` attribute, if any.
   */
  get align(): string | undefined {
    return this.node.jsxAttribute('align')
  }

  /**
   * @returns Current `float` attribute, if any.
   */
  get float(): string | undefined {
    return this.node.jsxAttribute('float')
  }

  /**
   * Writes or clears a layout attribute on this host.
   * @param name - `align` or `float`.
   * @param value - Next value, or `undefined` to remove the attribute.
   */
  set(name: string, value: string | undefined): void {
    if (!this.supports(name)) return
    const key = this.node.getKey()
    this.editor.update(() => {
      const current = $getNodeByKey(key)
      if (isJsxHost(current)) current.setJsxAttribute(name, value)
    })
  }

  /**
   * Whether this host declares the given layout prop.
   * @param name - Attribute name (`align`, `float`, …).
   * @returns True when the toolbar should offer that control.
   */
  supports(name: string): boolean {
    if (name === 'align') return $isCalloutNode(this.node) || $isGridNode(this.node)
    if (name === 'float') return $isCalloutNode(this.node)
    return false
  }
}

/**
 * @param node - Node to test.
 * @returns True when the node is a Callout or Grid host.
 */
function isJsxHost(node: LexicalNode | null | undefined): node is JsxHostNode {
  return $isCalloutNode(node) || $isGridNode(node) || $isImageNode(node)
}
