import type { ElementNode } from 'lexical'
import { $createTextNode } from 'lexical'
import { $isHtmlListItem } from './htmlBlock'
import { $lastText } from './lastText'

/**
 * Merges a list item into the previous `li` with a single space at the join,
 * and places the caret after that space.
 * @param li - List item at the caret, already known to be at offset 0.
 * @returns True when a previous list item existed and was merged.
 */
export function $joinHtmlListItem(li: ElementNode): boolean {
  const previous = li.getPreviousSibling()
  if (!$isHtmlListItem(previous)) return false

  const join = $lastText(previous)
  if (join) join.setTextContent(`${join.getTextContent()} `)
  else previous.append($createTextNode(' '))

  const caret = $lastText(previous)
  previous.append(...li.getChildren())
  li.remove()

  if (caret) {
    const offset = caret.getTextContentSize()
    caret.select(offset, offset)
  } else previous.select(0, 0)

  return true
}
