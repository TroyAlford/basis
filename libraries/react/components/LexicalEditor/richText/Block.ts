import type { ElementNode, LexicalEditor } from 'lexical'
import { $applyHtmlBlockType } from './applyHtmlBlockType'
import { $nearestHtmlBlock } from './nearestHtmlBlock'

/**
 * A block-level structure (paragraph, heading, quote, …) applied to the current selection.
 */
export abstract class Block {
  /**
   * HTML tag this block writes when the caret is in a `p` / heading / quote.
   */
  abstract get htmlTag(): string

  /**
   * Converts the HTML block at the caret. Same-type neighbors join with a `br`.
   * @param editor - Lexical editor that owns the selection.
   */
  apply(editor: LexicalEditor): void {
    editor.update(() => {
      const block = $nearestHtmlBlock()
      if (!block) return
      $applyHtmlBlockType(block, this.htmlTag)
    })
  }

  /**
   * Builds the Lexical node this block converts the selection into.
   * @returns Replacement block node.
   */
  abstract $create(): ElementNode
}
