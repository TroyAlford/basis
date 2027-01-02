import type { ElementNode } from 'lexical'
import { $createHtmlBlock, $htmlTag } from './htmlBlock'

/**
 * Changes an HTML block's tag in place, keeping its children.
 * @param node - HTML block at the caret.
 * @param tag - Replacement tag (`p`, `h1`–`h6`, `blockquote`).
 * @returns The block after retargeting (the original node when the tag is unchanged).
 */
export function $retargetHtmlBlock(node: ElementNode, tag: string): ElementNode {
  const nextTag = tag.toLowerCase()
  if ($htmlTag(node) === nextTag) return node
  const next = $createHtmlBlock(nextTag)
  next.append(...node.getChildren())
  node.replace(next)
  return next
}
