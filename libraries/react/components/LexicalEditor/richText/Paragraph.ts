import { $createParagraphNode } from 'lexical'
import { Block } from './Block'

/**
 * A paragraph block.
 */
export class Paragraph extends Block {
  override get htmlTag(): string { return 'p' }
  /**
   * @returns A Lexical paragraph node.
   */
  $create() {
    return $createParagraphNode()
  }
}
