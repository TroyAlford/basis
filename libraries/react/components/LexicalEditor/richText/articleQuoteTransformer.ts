import type { ElementTransformer } from '@lexical/markdown'
import { QUOTE } from '@lexical/markdown'
import { $isQuoteNode } from '@lexical/rich-text'
import { $createLineBreakNode, $isTextNode } from 'lexical'

/**
 * Stock quote shortcut, except a following `> ` joins the previous quote with
 * a line break the way article HTML stores multi-line blockquotes.
 */
export const articleQuoteTransformer: ElementTransformer = {
  dependencies: QUOTE.dependencies,
  export: QUOTE.export,
  regExp: QUOTE.regExp,
  replace: (parentNode, children, match, isImport) => {
    const previous = parentNode.getPreviousSibling()
    if ($isQuoteNode(previous)) {
      previous.splice(previous.getChildrenSize(), 0, [
        $createLineBreakNode(),
        ...children,
      ])
      parentNode.remove()
      const first = children[0]
      if ($isTextNode(first)) first.select(0, 0)
      else previous.selectEnd()
      return
    }
    QUOTE.replace(parentNode, children, match, isImport)
  },
  triggerOnEnter: QUOTE.triggerOnEnter,
  type: QUOTE.type,
}
