import { $createQuoteNode } from '@lexical/rich-text'
import { Block } from './Block'

/**
 * A blockquote.
 */
export class Quote extends Block {
  override get htmlTag(): string { return 'blockquote' }
  /**
   * @returns A Lexical quote node.
   */
  $create() {
    return $createQuoteNode()
  }
}
