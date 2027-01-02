import type { ElementNode, LexicalNode } from 'lexical'
import { $createTextNode, $isTextNode } from 'lexical'
import { $createHtmlBreak, $htmlTag, $isHtmlList, isHtmlBlock } from './htmlBlock'
import { $lastText } from './lastText'

/**
 * Appends an HTML block onto a previous joinable sibling with a single space
 * at the join, and places the caret after that space. A blockquote only joins
 * into another blockquote.
 * @param block - Block at the caret, already known to be at offset 0.
 * @returns True when a previous joinable block existed and was merged.
 */
export function $joinHtmlBlock(block: ElementNode): boolean {
  const previous = $previousHtmlBlock(block)
  if (!previous) return false
  if (!$canJoinHtmlBlocks(previous, block)) return false

  const join = $lastText(previous)
  if (join) join.setTextContent(`${join.getTextContent()} `)
  else previous.append($createTextNode(' '))

  const caret = $lastText(previous)
  previous.append(...block.getChildren())
  block.remove()

  if (caret) {
    const offset = caret.getTextContentSize()
    caret.select(offset, offset)
  } else previous.select(0, 0)

  return true
}

/**
 * Appends an HTML block onto the previous sibling of the same tag with a `br`
 * at the join, and places the caret after that break.
 * @param block - Block that was just converted to match a previous sibling.
 * @returns True when a same-type previous block existed and was merged.
 */
export function $joinHtmlBlockWithBreak(block: ElementNode): boolean {
  const previous = $previousHtmlBlock(block)
  if (!previous) return false
  if ($htmlTag(previous) !== $htmlTag(block)) return false

  const br = $createHtmlBreak()
  previous.append(br, ...block.getChildren())
  block.remove()

  const after = br.getNextSibling()
  if ($isTextNode(after)) after.select(0, 0)
  else {
    const text = $createTextNode('')
    br.insertAfter(text)
    text.select(0, 0)
  }
  return true
}

/**
 * Blockquotes only join into a previous blockquote. Other blocks still join
 * into any previous paragraph, heading, or quote.
 * @param previous - Candidate block to merge into.
 * @param block - Block at the caret.
 * @returns True when the two blocks may be merged.
 */
function $canJoinHtmlBlocks(previous: ElementNode, block: ElementNode): boolean {
  if ($htmlTag(block) !== 'blockquote') return true
  return $htmlTag(previous) === 'blockquote'
}

/**
 * @param block - Current HTML block.
 * @returns The previous paragraph, heading, or quote, skipping blank text.
 */
function $previousHtmlBlock(block: ElementNode): ElementNode | null {
  let sibling: LexicalNode | null = block.getPreviousSibling()
  while (sibling) {
    if (isHtmlBlock(sibling)) return sibling
    if ($isHtmlList(sibling)) return null
    if ($isTextNode(sibling) && sibling.getTextContent().trim() === '') {
      sibling = sibling.getPreviousSibling()
      continue
    }
    return null
  }
  return null
}
