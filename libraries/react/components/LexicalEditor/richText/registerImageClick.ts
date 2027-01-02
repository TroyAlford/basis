import type { LexicalEditor } from 'lexical'
import { $createNodeSelection, $getNearestNodeFromDOMNode, $setSelection, CLICK_COMMAND, COMMAND_PRIORITY_HIGH } from 'lexical'
import { $isImageNode } from './ImageNode'

/**
 * Selects an Image host when its editor DOM is clicked, so toolbar float applies.
 * @param editor - Document editor.
 * @returns Unsubscribe.
 */
export function registerImageClick(editor: LexicalEditor): () => void {
  return editor.registerCommand(CLICK_COMMAND, event => {
    const target = event.target
    if (!(target instanceof HTMLElement)) return false
    const host = target.closest('.image.component')
    if (!host) return false
    editor.update(() => {
      const node = $getNearestNodeFromDOMNode(host)
      if (!$isImageNode(node)) return
      const selection = $createNodeSelection()
      selection.add(node.getKey())
      $setSelection(selection)
    })
    return true
  }, COMMAND_PRIORITY_HIGH)
}
