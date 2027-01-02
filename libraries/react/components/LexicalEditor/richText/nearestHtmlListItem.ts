import type { ElementNode } from 'lexical'
import { $findMatchingParent, $getSelection, $isRangeSelection } from 'lexical'
import { $isHtmlListItem } from './htmlBlock'

/**
 * The innermost list item containing the caret.
 * @returns The list item, or `null` when the caret is not inside one.
 */
export function $nearestHtmlListItem(): ElementNode | null {
  const selection = $getSelection()
  if (!$isRangeSelection(selection)) return null
  return $findMatchingParent(selection.anchor.getNode(), $isHtmlListItem)
}
