import { $isLinkNode } from '@lexical/link'
import type { ListNode } from '@lexical/list'
import { $isListItemNode, $isListNode } from '@lexical/list'
import { $isHeadingNode, $isQuoteNode } from '@lexical/rich-text'
import type { TableCellNode, TableNode, TableRowNode } from '@lexical/table'
import { $isTableCellNode, $isTableNode, $isTableRowNode } from '@lexical/table'
import type { ElementNode, LexicalNode, TextNode } from 'lexical'
import { $getRoot, $isElementNode, $isLineBreakNode, $isParagraphNode, $isTextNode } from 'lexical'
import { $isCalloutNode } from './CalloutNode'
import { $isCarouselNode } from './CarouselNode'
import { $isCellNode } from './CellNode'
import { $isDocumentTableNode } from './DocumentTableNode'
import { $isGridNode } from './GridNode'
import { $isHorizontalRuleNode } from './HorizontalRuleNode'
import { alignAttribute } from './htmlAlign'
import { indentAttribute } from './htmlIndent'
import { $isImageNode } from './ImageNode'
import { $isIncludeNode } from './IncludeNode'
import type { JsxHostNode } from './JsxHostNode'

/**
 * Serializes the editor tree as pretty document HTML/JSX.
 * @returns Source with a newline between root-level blocks.
 */
export function $exportDocumentHtml(): string {
  const blocks = $getRoot().getChildren().map($serializeNode).filter(Boolean)
  while (blocks.length > 1 && blocks.at(-1) === '<p></p>') blocks.pop()
  return blocks.join('\n')
}

/**
 * @param node - Node to serialize.
 * @returns HTML/JSX for that node.
 */
function $serializeNode(node: LexicalNode): string {
  if ($isLineBreakNode(node)) return '<br />'
  if ($isTextNode(node)) return $serializeText(node)
  if ($isLinkNode(node)) {
    const href = escapeAttribute(node.getURL())
    return `<a href="${href}">${$serializeChildren(node)}</a>`
  }
  if ($isHorizontalRuleNode(node)) return '<hr />'
  if (
    $isCalloutNode(node)
    || $isCarouselNode(node)
    || $isCellNode(node)
    || $isGridNode(node)
    || $isImageNode(node)
    || $isIncludeNode(node)
  ) {
    return $serializeHost(node)
  }
  if ($isListNode(node)) return $serializeList(node)
  if ($isListItemNode(node)) return `<li>${$serializeChildren(node)}</li>`
  if ($isTableNode(node)) return $serializeTable(node)
  if ($isTableRowNode(node)) return $serializeTableRow(node)
  if ($isTableCellNode(node)) return $serializeTableCell(node)
  if ($isHeadingNode(node)) {
    const tag = node.getTag()
    const attributes = `${alignAttribute(node.getFormatType())}${indentAttribute(node.getIndent())}`
    return `<${tag}${attributes}>${$serializeChildren(node)}</${tag}>`
  }
  if ($isQuoteNode(node)) {
    const attributes = `${alignAttribute(node.getFormatType())}${indentAttribute(node.getIndent())}`
    return `<blockquote${attributes}>${$serializeChildren(node)}</blockquote>`
  }
  if ($isParagraphNode(node)) {
    const attributes = `${alignAttribute(node.getFormatType())}${indentAttribute(node.getIndent())}`
    return `<p${attributes}>${$serializeChildren(node)}</p>`
  }
  if ($isElementNode(node)) return $serializeChildren(node)
  return node.getTextContent()
}

/**
 * @param node - Host to serialize.
 * @returns Opening tag, children, and closing tag (or a self-closing Include/Image).
 */
function $serializeHost(node: JsxHostNode): string {
  const attributes = Object.entries(node.getJsxAttributes())
    .filter(([, value]) => value !== undefined && value !== '')
    .map(([key, value]) => ` ${key}="${escapeAttribute(value)}"`)
    .join('')
  const name = node.jsxName
  if ($isImageNode(node) || $isIncludeNode(node)) return `<${name}${attributes} />`
  return `<${name}${attributes}>${$serializeChildren(node)}</${name}>`
}

/**
 * Serializes a list the way Lexical's `ListItemNode.exportDOM` does: a list
 * item whose first child is a nested list is merged into the previous `li`.
 * @param node - `ul` or `ol` to serialize.
 * @returns HTML for the list.
 */
function $serializeList(node: ListNode): string {
  const items: string[] = []
  for (const child of node.getChildren()) {
    if (!$isListItemNode(child)) continue
    const inner = $serializeChildren(child)
    if ($isListNode(child.getFirstChild())) {
      const previous = items.at(-1)
      if (previous?.endsWith('</li>')) {
        items[items.length - 1] = previous.replace(/<\/li>$/, `${inner}</li>`)
      } else {
        items.push(`<li>${inner}</li>`)
      }
      continue
    }
    items.push(`<li>${inner}</li>`)
  }
  const tag = node.getTag()
  return `<${tag}>${items.join('')}</${tag}>`
}

/**
 * @param node - Table to serialize.
 * @returns `<table>` HTML.
 */
function $serializeTable(node: TableNode): string {
  const className = $isDocumentTableNode(node) ? node.getClassName() : ''
  const classAttribute = className ? ` class="${escapeAttribute(className)}"` : ''
  const rows = node.getChildren().filter($isTableRowNode).map($serializeTableRow).join('')
  return `<table${classAttribute}>${rows}</table>`
}

/**
 * @param node - Table row.
 * @returns `<tr>` HTML.
 */
function $serializeTableRow(node: TableRowNode): string {
  return `<tr>${node.getChildren().filter($isTableCellNode).map($serializeTableCell).join('')}</tr>`
}

/**
 * @param node - Table cell.
 * @returns `<th>` or `<td>` HTML.
 */
function $serializeTableCell(node: TableCellNode): string {
  const tag = node.getTag()
  const colSpan = node.getColSpan() > 1 ? ` colspan="${node.getColSpan()}"` : ''
  const rowSpan = node.getRowSpan() > 1 ? ` rowspan="${node.getRowSpan()}"` : ''
  return `<${tag}${colSpan}${rowSpan}>${$serializeCellChildren(node)}</${tag}>`
}

/**
 * @param node - Table cell whose children to serialize.
 * @returns Inner HTML, unwrapping a lone unstyled paragraph.
 */
function $serializeCellChildren(node: TableCellNode): string {
  const children = node.getChildren()
  if (children.length === 1 && $isParagraphNode(children[0])) {
    const paragraph = children[0]
    if (!paragraph.getFormatType() && paragraph.getIndent() === 0) {
      return $serializeChildren(paragraph)
    }
  }
  return $serializeChildren(node)
}

/**
 * @param node - Parent whose children to serialize.
 * @returns Concatenated child HTML.
 */
function $serializeChildren(node: ElementNode): string {
  return node.getChildren().map($serializeNode).join('')
}

/**
 * @param node - Text node to serialize.
 * @returns Escaped text wrapped in format tags.
 */
function $serializeText(node: TextNode): string {
  let text = escapeText(node.getTextContent())
  if (node.hasFormat('code')) text = `<code>${text}</code>`
  if (node.hasFormat('strikethrough')) text = `<s>${text}</s>`
  if (node.hasFormat('underline')) text = `<u>${text}</u>`
  if (node.hasFormat('italic')) text = `<i>${text}</i>`
  if (node.hasFormat('bold')) text = `<b>${text}</b>`
  return text
}

/**
 * @param value - Raw text.
 * @returns HTML-escaped text.
 */
function escapeText(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

/**
 * @param value - Raw attribute value.
 * @returns HTML-escaped attribute value.
 */
function escapeAttribute(value: string): string {
  return escapeText(value).replaceAll('"', '&quot;')
}
