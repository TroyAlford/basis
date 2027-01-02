import type { ElementNode } from 'lexical'
import { $createHtmlBlock, $htmlTag, $isHtmlList, $isHtmlListItem } from './htmlBlock'
import { $outdentHtmlListItem } from './outdentHtmlListItem'

/**
 * Nests the current list item one level deeper, wrapping a first item in a
 * new parent `li` when there is no previous sibling to nest under.
 * @param li - List item at the caret.
 * @returns True when the item was nested.
 */
export function $indentHtmlListItem(li: ElementNode): boolean {
  const list = li.getParent()
  if (!$isHtmlList(list)) return false
  const previous = li.getPreviousSibling()
  if ($isHtmlListItem(previous)) {
    $nestUnder(li, previous, $htmlTag(list) ?? 'ul')
    return true
  }
  $wrapAsNestedList(li, list)
  return true
}

/**
 * Outdents a nested list item. A base-level item is left unchanged.
 * @param li - List item at the caret.
 * @returns True when Tab/Shift+Tab was handled (including a no-op at root).
 */
export function $outdentHtmlListItemForTab(li: ElementNode): boolean {
  const list = li.getParent()
  if (!$isHtmlList(list)) return true
  if (!$isHtmlListItem(list.getParent())) return true
  $outdentHtmlListItem(li)
  return true
}

/**
 * @param li - Item to nest.
 * @param previous - Previous item in the same list.
 * @param listTag - `ul` or `ol` matching the current list.
 */
function $nestUnder(li: ElementNode, previous: ElementNode, listTag: string): void {
  const nested = $nestedListOf(previous, listTag) ?? $createHtmlBlock(listTag)
  if (nested.getParent() !== previous) previous.append(nested)
  nested.append(li)
}

/**
 * @param li - First item in its list.
 * @param list - Containing `ul`/`ol`.
 */
function $wrapAsNestedList(li: ElementNode, list: ElementNode): void {
  const nested = $createHtmlBlock($htmlTag(list) ?? 'ul')
  const wrapper = $createHtmlBlock('li')
  li.insertBefore(wrapper)
  nested.append(li)
  wrapper.append(nested)
}

/**
 * @param li - List item that may already contain a nested list.
 * @param listTag - `ul` or `ol`.
 * @returns The last nested list of that tag, if any.
 */
function $nestedListOf(li: ElementNode, listTag: string): ElementNode | null {
  const children = li.getChildren()
  for (let index = children.length - 1; index >= 0; index -= 1) {
    const child = children[index]
    if ($isHtmlList(child) && $htmlTag(child) === listTag) return child
  }
  return null
}
