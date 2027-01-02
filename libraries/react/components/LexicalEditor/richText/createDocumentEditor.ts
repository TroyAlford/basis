import { LinkNode } from '@lexical/link'
import { ListItemNode, ListNode } from '@lexical/list'
import { HeadingNode, QuoteNode } from '@lexical/rich-text'
import { TableCellNode, TableNode, TableRowNode } from '@lexical/table'
import type { Klass, LexicalEditor, LexicalNode, LexicalNodeReplacement } from 'lexical'
import { createEditor } from 'lexical'
import { CalloutNode } from './CalloutNode'
import { CarouselNode } from './CarouselNode'
import { CellNode } from './CellNode'
import { DocumentTableNode } from './DocumentTableNode'
import { GridNode } from './GridNode'
import { HorizontalRuleNode } from './HorizontalRuleNode'
import { ImageNode } from './ImageNode'
import { IncludeNode } from './IncludeNode'

const nodes: (Klass<LexicalNode> | LexicalNodeReplacement)[] = [
  DocumentTableNode,
  CalloutNode,
  CarouselNode,
  CellNode,
  GridNode,
  HeadingNode,
  HorizontalRuleNode,
  ImageNode,
  IncludeNode,
  LinkNode,
  ListItemNode,
  ListNode,
  QuoteNode,
  TableCellNode,
  TableRowNode,
  {
    replace: TableNode,
    with: (node: TableNode) => (
      node instanceof DocumentTableNode
        ? new DocumentTableNode(node.getClassName())
        : new DocumentTableNode()
    ),
    withKlass: DocumentTableNode,
  },
]

/**
 * Creates the rich text Lexical editor.
 * @returns A configured editor instance.
 */
export function createDocumentEditor(): LexicalEditor {
  return createEditor({
    namespace: 'DocumentEditor',
    nodes,
    onError: error => {
      throw error
    },
    theme: {
      list: {
        nested: {
          listitem: 'nested-listitem',
        },
      },
      text: {
        bold: 'editor-text-bold',
        code: 'editor-text-code',
        italic: 'editor-text-italic',
        strikethrough: 'editor-text-strikethrough',
        underline: 'editor-text-underline',
        underlineStrikethrough: 'editor-text-underline-strikethrough',
      },
    },
  })
}
