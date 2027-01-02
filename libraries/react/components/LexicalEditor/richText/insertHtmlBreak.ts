import { $createTextNode, $getSelection, $isElementNode, $isRangeSelection, $isTextNode } from 'lexical'
import { $createHtmlBreak } from './htmlBlock'
import { $nearestHtmlBlock } from './nearestHtmlBlock'
import { $nearestHtmlListItem } from './nearestHtmlListItem'

/**
 * Inserts an HTML `br` at the caret inside the current HTML block or list item.
 * @returns True when a break was inserted.
 */
export function $insertHtmlBreak(): boolean {
  const selection = $getSelection()
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) return false
  if (!$nearestHtmlListItem() && !$nearestHtmlBlock()) return false

  const br = $createHtmlBreak()
  const node = selection.anchor.getNode()
  const offset = selection.anchor.offset

  if ($isTextNode(node)) {
    if (offset === 0) node.insertBefore(br)
    else if (offset >= node.getTextContentSize()) node.insertAfter(br)
    else {
      const parts = node.splitText(offset)
      const right = parts[1]
      if (right) right.insertBefore(br)
      else parts[0].insertAfter(br)
    }
  } else if ($isElementNode(node)) {
    const child = node.getChildAtIndex(offset)
    if (child) child.insertBefore(br)
    else node.append(br)
  } else return false

  $selectAfter(br)
  return true
}

/**
 * @param br - The break that was just inserted.
 */
function $selectAfter(br: ReturnType<typeof $createHtmlBreak>): void {
  const next = br.getNextSibling()
  if ($isTextNode(next)) {
    next.select(0, 0)
    return
  }
  const text = $createTextNode('')
  br.insertAfter(text)
  text.select(0, 0)
}
