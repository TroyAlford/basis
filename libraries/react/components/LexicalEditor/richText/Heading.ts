import type { HeadingTagType } from '@lexical/rich-text'
import { $createHeadingNode } from '@lexical/rich-text'
import { Block } from './Block'

/**
 * An atx heading block (`h1`–`h6`).
 */
export class Heading extends Block {
  constructor(readonly tag: HeadingTagType) {
    super()
  }

  override get htmlTag(): string { return this.tag }

  /**
   * @returns A Lexical heading node for this tag.
   */
  $create() {
    return $createHeadingNode(this.tag)
  }
}
