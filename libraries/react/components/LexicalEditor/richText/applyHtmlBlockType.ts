import type { ElementNode } from 'lexical'
import { $htmlTag } from './htmlBlock'
import { $joinHtmlBlockWithBreak } from './joinHtmlBlock'
import { $retargetHtmlBlock } from './retargetHtmlBlock'
import { $wrapHtmlBlockInList } from './wrapHtmlBlockInList'

/**
 * Converts an HTML block to `tag`. Same-type neighbors join: lists append a
 * new item, headings and quotes merge with a `br`.
 * @param block - HTML block at the caret.
 * @param tag - Target tag (`p`, `h1`–`h6`, `blockquote`, `ul`, `ol`).
 */
export function $applyHtmlBlockType(block: ElementNode, tag: string): void {
  const nextTag = tag.toLowerCase()
  if (nextTag === 'ol' || nextTag === 'ul') {
    $wrapHtmlBlockInList(block, nextTag)
    return
  }

  const from = $htmlTag(block)
  const next = $retargetHtmlBlock(block, nextTag)
  if (from !== nextTag) $joinHtmlBlockWithBreak(next)
}
