import type { ElementNode } from 'lexical'
import { $getSelection, $isRangeSelection } from 'lexical'
import { $applyBlockBackspace } from './applyBlockBackspace'
import { $caretAtStartOf } from './caretAtStartOf'
import { $nearestHtmlBlock } from './nearestHtmlBlock'
import { $nearestHtmlListItem } from './nearestHtmlListItem'
import { $outdentHtmlListItem } from './outdentHtmlListItem'
import { $splitHtmlBlock } from './splitHtmlBlock'

/**
 * Enter at the start of a non-empty HTML block matches Backspace. An empty
 * list item outdents instead: nested items lift one level, a root item
 * becomes a paragraph after the list. Otherwise it splits at the caret.
 * @returns True when the key was handled.
 */
export function $applyBlockEnter(): boolean {
  const selection = $getSelection()
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) return false

  const li = $nearestHtmlListItem()
  if (li) {
    if ($isBlankListItem(li)) return $outdentHtmlListItem(li)
    if ($caretAtStartOf(li, selection)) {
      $applyBlockBackspace()
      return true
    }
    return $splitHtmlBlock(li, 'li') !== null
  }

  const block = $nearestHtmlBlock()
  if (!block) return false
  if ($caretAtStartOf(block, selection)) {
    $applyBlockBackspace()
    return true
  }
  return $splitHtmlBlock(block, 'p') !== null
}

/**
 * @param li - List item at the caret.
 * @returns True when the item has no text.
 */
function $isBlankListItem(li: ElementNode): boolean {
  return li.getTextContent().trim() === ''
}
