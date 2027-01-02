import { $getSelection, $isRangeSelection, $isTextNode } from 'lexical'
import { $applyHtmlBlockType } from './applyHtmlBlockType'
import { blockMarkdownShortcut } from './blockMarkdownShortcut'
import { $firstText } from './firstText'
import { $nearestHtmlBlock } from './nearestHtmlBlock'

/**
 * Converts the HTML block at the caret when its leading text is a markdown
 * marker (`##`, `>`, `*`, `1.`, `#.`) and Space is about to be typed.
 * @returns True when the marker was consumed and the block was converted.
 */
export function $applyBlockMarkdownShortcut(): boolean {
  const block = $nearestHtmlBlock()
  if (!block) return false
  const selection = $getSelection()
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) return false
  if (selection.anchor.type !== 'text') return false
  const textNode = selection.anchor.getNode()
  if (!$isTextNode(textNode)) return false
  if ($firstText(block) !== textNode) return false

  const prefix = textNode.getTextContent().slice(0, selection.anchor.offset)
  const shortcut = blockMarkdownShortcut(prefix)
  if (!shortcut) return false

  textNode.setTextContent(textNode.getTextContent().slice(prefix.length))
  textNode.select(0, 0)

  if (shortcut.kind === 'heading') $applyHtmlBlockType(block, shortcut.tag)
  else if (shortcut.kind === 'quote') $applyHtmlBlockType(block, 'blockquote')
  else $applyHtmlBlockType(block, shortcut.kind)

  return true
}
