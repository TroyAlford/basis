import { $isTableNode } from '@lexical/table'
import type { ElementNode, LexicalNode } from 'lexical'
import { $createParagraphNode, $findMatchingParent, $getSelection, $isElementNode, $isRangeSelection } from 'lexical'
import type { CalloutNode } from './CalloutNode'
import { $createCalloutNode, $isCalloutNode } from './CalloutNode'
import { $htmlTag, $isHtmlList } from './htmlBlock'
import { $nearestHtmlBlock } from './nearestHtmlBlock'
import { $nearestHtmlListItem } from './nearestHtmlListItem'
import { $retargetHtmlBlock } from './retargetHtmlBlock'

/**
 * Wraps the HTML block at the caret in a Callout, or updates the enclosing one.
 * Headings and quotes convert to a paragraph first so dropdown block types
 * stay mutually exclusive.
 * @param variant - Callout variant (`info`, `note`, …).
 */
export function $wrapHtmlBlockInCallout(variant: string): void {
  const callout = $nearestCallout()
  if (callout) {
    callout.setJsxAttribute('variant', variant)
    return
  }
  const host = $hostForCallout()
  if (!host) return
  const next = $createCalloutNode({ variant })
  host.replace(next)
  next.append(host)
}

/**
 * Replaces a Callout with its children so the caret sits in a normal HTML block.
 * Inline or text children are wrapped in a paragraph so they can sit at the root.
 * @param callout - Callout to unwrap.
 */
export function $unwrapCallout(callout: CalloutNode): void {
  const children = callout.getChildren()
  if (children.length === 0) {
    callout.replace($createParagraphNode())
    return
  }
  for (const block of $rootBlocksFrom(children)) callout.insertBefore(block)
  callout.remove()
}

/**
 * @returns The Callout enclosing the caret, if any.
 */
export function $nearestCallout(): CalloutNode | null {
  const selection = $getSelection()
  if (!$isRangeSelection(selection)) return null
  const callout = $findMatchingParent(selection.anchor.getNode(), $isCalloutNode)
  return callout
}

/**
 * Paragraph, list, or table. Headings and quotes convert to a paragraph first
 * so dropdown block types stay mutually exclusive.
 * @returns The node to wrap, or `null`.
 */
function $hostForCallout(): ElementNode | null {
  const table = $nearestTable()
  if (table) return table
  const block = $nearestHtmlBlock()
  if (block) {
    if ($htmlTag(block) === 'p') return block
    return $retargetHtmlBlock(block, 'p')
  }
  return $nearestList()
}

/**
 * @returns The `ul`/`ol` enclosing the caret, if any.
 */
function $nearestList(): ElementNode | null {
  const item = $nearestHtmlListItem()
  const list = item?.getParent()
  return $isHtmlList(list) ? list : null
}

/**
 * @returns The table enclosing the caret, if any.
 */
function $nearestTable(): ElementNode | null {
  const selection = $getSelection()
  if (!$isRangeSelection(selection)) return null
  return $findMatchingParent(selection.anchor.getNode(), $isTableNode)
}

/**
 * @param children - Nodes to lift out of a Callout.
 * @returns Root-safe blocks, with inlines grouped into paragraphs.
 */
function $rootBlocksFrom(children: LexicalNode[]): ElementNode[] {
  const blocks: ElementNode[] = []
  let pending: LexicalNode[] = []
  const flush = (): void => {
    if (pending.length === 0) return
    const paragraph = $createParagraphNode()
    paragraph.append(...pending)
    blocks.push(paragraph)
    pending = []
  }
  for (const child of children) {
    if ($isElementNode(child) && !child.isInline()) {
      flush()
      blocks.push(child)
      continue
    }
    pending.push(child)
  }
  flush()
  return blocks
}
