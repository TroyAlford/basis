import type { ElementNode } from 'lexical'
import { $isTextNode } from 'lexical'
import { $createHtmlBlock, $htmlTag, $isHtmlList } from './htmlBlock'

/**
 * Replaces an HTML block with a `ul`/`ol` of one `li`, appending to the
 * previous list when it is the same kind.
 * @param node - Block to wrap (`p`, heading, …).
 * @param listTag - `ul` or `ol`.
 */
export function $wrapHtmlBlockInList(node: ElementNode, listTag: 'ol' | 'ul'): void {
  const li = $createHtmlBlock('li')
  li.append(...node.getChildren())
  const previous = $previousList(node, listTag)
  if (previous) {
    previous.append(li)
    node.remove()
    li.select(0, 0)
    return
  }
  const list = $createHtmlBlock(listTag)
  list.append(li)
  node.replace(list)
  li.select(0, 0)
}

/**
 * @param node - Block being wrapped.
 * @param listTag - `ul` or `ol`.
 * @returns The previous list of the same kind, skipping blank text.
 */
function $previousList(node: ElementNode, listTag: string): ElementNode | null {
  let sibling = node.getPreviousSibling()
  while (sibling) {
    if ($isHtmlList(sibling) && $htmlTag(sibling) === listTag) return sibling
    if ($isTextNode(sibling) && sibling.getTextContent().trim() === '') {
      sibling = sibling.getPreviousSibling()
      continue
    }
    return null
  }
  return null
}
