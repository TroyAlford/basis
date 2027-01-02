import { $getSelection, $isRangeSelection } from 'lexical'
import { blockBackspaceDemote } from './blockBackspaceDemote'
import { $caretAtStartOf } from './caretAtStartOf'
import { $deleteHtmlBreak } from './deleteHtmlBreak'
import { $htmlTag } from './htmlBlock'
import { $joinHtmlBlock } from './joinHtmlBlock'
import { $joinHtmlListItem } from './joinHtmlListItem'
import { $nearestHtmlBlock } from './nearestHtmlBlock'
import { $nearestHtmlListItem } from './nearestHtmlListItem'
import { $outdentHtmlListItem } from './outdentHtmlListItem'
import { $retargetHtmlBlock } from './retargetHtmlBlock'

/**
 * Backspace: delete a preceding `br`, join a list item into the previous `li`,
 * outdent a list item, join with a previous compatible block, or demote a
 * heading/quote when there is no join.
 * @returns True when the block was changed.
 */
export function $applyBlockBackspace(): boolean {
  const selection = $getSelection()
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) return false
  if ($deleteHtmlBreak()) return true

  const li = $nearestHtmlListItem()
  if (li && $caretAtStartOf(li, selection)) {
    if ($joinHtmlListItem(li)) return true
    return $outdentHtmlListItem(li)
  }

  const block = $nearestHtmlBlock()
  if (!block) return false
  if (!$caretAtStartOf(block, selection)) return false
  if ($joinHtmlBlock(block)) return true

  const nextTag = blockBackspaceDemote($htmlTag(block) ?? '')
  if (!nextTag) return false

  const next = $retargetHtmlBlock(block, nextTag)
  next.select(0, 0)
  return true
}
