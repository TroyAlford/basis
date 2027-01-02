import type { ElementNode, LexicalNode } from 'lexical'
import { $createHtmlBlock, $htmlTag, $isHtmlList, $isHtmlListItem } from './htmlBlock'

/**
 * Backspace at the start of a list item: unwrap a root `li` into a paragraph,
 * or lift a nested `li` into the parent list.
 * @param li - List item at the caret.
 * @returns True when the list item was outdented.
 */
export function $outdentHtmlListItem(li: ElementNode): boolean {
  const list = li.getParent()
  if (!$isHtmlList(list)) return false

  const following = li.getNextSiblings()
  const previous = li.getPreviousSiblings()
  const listParent = list.getParent()

  if ($isHtmlListItem(listParent)) {
    $promoteNestedItem(li, list, listParent, previous, following)
    return true
  }

  $breakOutOfList(li, list, following)
  return true
}

/**
 * Turns a root-level list item into a paragraph, splitting the list when the
 * item is in the middle.
 * @param li - Item to unwrap.
 * @param list - Containing `ul`/`ol`.
 * @param following - Items after `li` in the same list.
 */
function $breakOutOfList(
  li: ElementNode,
  list: ElementNode,
  following: LexicalNode[],
): void {
  const paragraph = $createHtmlBlock('p')
  paragraph.append(...li.getChildren())

  if (following.length > 0) {
    const nextList = $createHtmlBlock($htmlTag(list) ?? 'ul')
    nextList.append(...following)
    list.insertAfter(nextList)
  }

  list.insertAfter(paragraph)
  li.remove()
  if (list.getParent() !== null && list.getChildrenSize() === 0) list.remove()

  paragraph.select(0, 0)
}

/**
 * Lifts a nested list item into the parent list, leaving later siblings nested.
 * @param li - Item to promote.
 * @param innerList - Nested `ul`/`ol` that currently contains `li`.
 * @param parentLi - List item that contains `innerList`.
 * @param previous - Items before `li` in the nested list.
 * @param following - Items after `li` in the nested list.
 */
function $promoteNestedItem(
  li: ElementNode,
  innerList: ElementNode,
  parentLi: ElementNode,
  previous: LexicalNode[],
  following: LexicalNode[],
): void {
  li.remove()

  if (following.length > 0 && previous.length > 0) {
    const splitList = $createHtmlBlock($htmlTag(innerList) ?? 'ul')
    splitList.append(...following)
    const splitLi = $createHtmlBlock('li')
    splitLi.append(splitList)
    parentLi.insertAfter(splitLi)
  }

  if (innerList.getChildrenSize() === 0) innerList.remove()

  if (parentLi.getChildrenSize() === 0) {
    parentLi.replace(li)
    li.select(0, 0)
    return
  }

  const parentIsWrapper = parentLi.getChildren().every(child => $isHtmlList(child))
  if (previous.length === 0 && parentIsWrapper) parentLi.insertBefore(li)
  else parentLi.insertAfter(li)
  li.select(0, 0)
}
