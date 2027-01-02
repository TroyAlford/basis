import { $getTableCellNodeFromLexicalNode } from '@lexical/table'
import type { LexicalNode } from 'lexical'
import { $getRoot, $getSelection, $isElementNode, $isParagraphNode, $isRangeSelection, $isRootNode } from 'lexical'

/**
 * Deletes empty paragraphs that the caret is not in. Cell paragraphs and the
 * last remaining root child are kept so the editor and table cells stay valid.
 */
export function $removeEmptyParagraphsExceptCaret(): void {
  const caretKeys = $caretAncestorKeys()
  const paragraphs: LexicalNode[] = []
  const visit = (node: LexicalNode): void => {
    if ($isParagraphNode(node)) paragraphs.push(node)
    if ($isElementNode(node)) node.getChildren().forEach(visit)
  }
  visit($getRoot())
  for (const paragraph of paragraphs) {
    if (!$isParagraphNode(paragraph) || !paragraph.isAttached()) continue
    if (paragraph.getTextContent() !== '') continue
    if ($getTableCellNodeFromLexicalNode(paragraph)) continue
    if (caretKeys.has(paragraph.getKey())) continue
    const parent = paragraph.getParent()
    if ($isRootNode(parent) && parent.getChildrenSize() === 1) continue
    paragraph.remove()
  }
}

/**
 * @returns Keys of the caret node and its ancestors.
 */
function $caretAncestorKeys(): Set<string> {
  const keys = new Set<string>()
  const selection = $getSelection()
  if (!$isRangeSelection(selection)) return keys
  let node: LexicalNode | null = selection.anchor.getNode()
  while (node) {
    keys.add(node.getKey())
    node = node.getParent()
  }
  return keys
}
