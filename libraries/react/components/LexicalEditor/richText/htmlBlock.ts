import { $createListItemNode, $createListNode, $isListItemNode, $isListNode } from '@lexical/list'
import type { HeadingTagType } from '@lexical/rich-text'
import { $createHeadingNode, $createQuoteNode, $isHeadingNode, $isQuoteNode } from '@lexical/rich-text'
import type { ElementNode, LexicalNode } from 'lexical'
import { $createLineBreakNode, $createParagraphNode, $isLineBreakNode, $isParagraphNode } from 'lexical'

const HEADINGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6'])

/**
 * Builds a native Lexical block for an HTML tag.
 * @param tag - `p`, `h1`–`h6`, `blockquote`, `li`, `ul`, or `ol`.
 * @returns The new block node.
 */
export function $createHtmlBlock(tag: string): ElementNode {
  const next = tag.toLowerCase()
  if (next === 'p') return $createParagraphNode()
  if (next === 'blockquote') return $createQuoteNode()
  if (HEADINGS.has(next)) return $createHeadingNode(next as HeadingTagType)
  if (next === 'li') return $createListItemNode()
  if (next === 'ul') return $createListNode('bullet')
  if (next === 'ol') return $createListNode('number')
  return $createParagraphNode()
}

/**
 * HTML tag for a Lexical block, list, or line break.
 * @param node - Node to inspect.
 * @returns Lowercase tag, or `null` when the node is not an article block.
 */
export function $htmlTag(node: LexicalNode | null | undefined): string | null {
  if (!node) return null
  if ($isParagraphNode(node)) return 'p'
  if ($isHeadingNode(node)) return node.getTag()
  if ($isQuoteNode(node)) return 'blockquote'
  if ($isListItemNode(node)) return 'li'
  if ($isListNode(node)) return node.getTag()
  if ($isLineBreakNode(node)) return 'br'
  return null
}

/**
 * @param node - Node to test.
 * @returns True when the node is a paragraph, heading, or quote.
 */
export function isHtmlBlock(node: LexicalNode | null | undefined): node is ElementNode {
  return $isParagraphNode(node) || $isHeadingNode(node) || $isQuoteNode(node)
}

/**
 * @param node - Node to test.
 * @returns True when the node is a list item.
 */
export function $isHtmlListItem(node: LexicalNode | null | undefined): node is ElementNode {
  return $isListItemNode(node)
}

/**
 * @param node - Node to test.
 * @returns True when the node is a `ul` or `ol`.
 */
export function $isHtmlList(node: LexicalNode | null | undefined): node is ElementNode {
  return $isListNode(node)
}

/**
 * @param node - Node to test.
 * @returns True when the node is a line break.
 */
export function $isHtmlBreak(node: LexicalNode | null | undefined): boolean {
  return $isLineBreakNode(node)
}

/**
 * @returns A Lexical line-break node (`<br />`).
 */
export function $createHtmlBreak(): LexicalNode {
  return $createLineBreakNode()
}
