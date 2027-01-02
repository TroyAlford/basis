import { $generateNodesFromDOM } from '@lexical/html'
import type { ElementFormatType, ElementNode, LexicalEditor, LexicalNode } from 'lexical'
import { $createParagraphNode, $findMatchingParent, $getRoot, $isDecoratorNode, $isElementNode, $isTextNode } from 'lexical'
import { $createCalloutNode, $isCalloutNode } from './CalloutNode'
import { closeVoidJsx } from './closeVoidJsx'
import type { DocumentTableNode } from './DocumentTableNode'
import { $isDocumentTableNode } from './DocumentTableNode'
import { alignFromElement } from './htmlAlign'
import { isHtmlBlock } from './htmlBlock'
import { parseIndent } from './htmlIndent'
import { parseTableCalloutClass } from './parseTableCalloutClass'

/**
 * Replaces the editor tree with nodes parsed from document HTML/JSX.
 * Inter-block whitespace is ignored the way a browser ignores it.
 * @param editor - Lexical editor to fill.
 * @param html - Document markup.
 */
export function $importDocumentHtml(editor: LexicalEditor, html: string): void {
  const parser = new DOMParser()
  const document = parser.parseFromString(
    `<div id="article-html">${closeVoidJsx(html)}</div>`,
    'text/html',
  )
  const container = document.getElementById('article-html') ?? document.body
  const nodes = $generateNodesFromDOM(editor, container)
  $appendRootBlocks(nodes)
  $applyIndentsFromHtml(container)
  $applyTableClassesFromHtml(container)
  $wrapCalloutTables()
  $getRoot().selectStart()
}

/**
 * Root only accepts block elements. Wrap leftover text, breaks, and inlines
 * in paragraphs so mixed HTML/markdown source can load.
 * @param nodes - Nodes produced by `$generateNodesFromDOM`.
 */
function $appendRootBlocks(nodes: LexicalNode[]): void {
  const root = $getRoot()
  root.clear()
  let pending: LexicalNode[] = []

  const flush = (): void => {
    const inlines = pending.filter(node => (
      !$isTextNode(node) || node.getTextContent().trim() !== ''
    ))
    pending = []
    if (inlines.length === 0) return
    const paragraph = $createParagraphNode()
    paragraph.append(...inlines)
    root.append(paragraph)
  }

  for (const node of nodes) {
    if (isRootBlock(node)) {
      flush()
      root.append(node)
      continue
    }
    pending.push(node)
  }
  flush()
  if (root.getChildrenSize() === 0) root.append($createParagraphNode())
}

/**
 * Copies `data-indent` and `data-align` from parsed HTML onto matching Lexical blocks.
 * @param container - Parsed article root.
 */
function $applyIndentsFromHtml(container: HTMLElement): void {
  const htmlBlocks = [...container.querySelectorAll('p, h1, h2, h3, h4, h5, h6, blockquote')]
  const blocks: ElementNode[] = []
  const visit = (node: LexicalNode): void => {
    if (isHtmlBlock(node)) blocks.push(node)
    if ($isElementNode(node)) node.getChildren().forEach(visit)
  }
  visit($getRoot())
  const count = Math.min(htmlBlocks.length, blocks.length)
  for (let index = 0; index < count; index += 1) {
    const indent = parseIndent(htmlBlocks[index].getAttribute('data-indent'))
    if (indent) blocks[index].setIndent(indent)
    const align = alignFromElement(htmlBlocks[index])
    if (align) blocks[index].setFormat(align as ElementFormatType)
  }
}

/**
 * Copies `class` from parsed HTML tables onto matching Lexical tables.
 * @param container - Parsed article root.
 */
function $applyTableClassesFromHtml(container: HTMLElement): void {
  const htmlTables = [...container.querySelectorAll('table')]
  const tables: DocumentTableNode[] = []
  const visit = (node: LexicalNode): void => {
    if ($isDocumentTableNode(node)) tables.push(node)
    if ($isElementNode(node)) node.getChildren().forEach(visit)
  }
  visit($getRoot())
  const count = Math.min(htmlTables.length, tables.length)
  for (let index = 0; index < count; index += 1) {
    tables[index].setClassName(htmlTables[index].getAttribute('class') ?? '')
  }
}

/**
 * Wraps corpus `table.callout` chrome in a Callout and strips those classes.
 */
function $wrapCalloutTables(): void {
  const tables: DocumentTableNode[] = []
  const visit = (node: LexicalNode): void => {
    if ($isDocumentTableNode(node)) tables.push(node)
    if ($isElementNode(node)) node.getChildren().forEach(visit)
  }
  visit($getRoot())
  for (const table of tables) {
    const parsed = parseTableCalloutClass(table.getClassName())
    table.setClassName(parsed?.rest ?? table.getClassName())
    if (!parsed) continue
    if ($findMatchingParent(table, $isCalloutNode)) continue
    const attributes: Record<string, string> = {}
    if (parsed.float) attributes.float = parsed.float
    attributes.variant = parsed.variant
    const callout = $createCalloutNode(attributes)
    table.replace(callout)
    callout.append(table)
  }
}

/**
 * @param node - Candidate root child.
 * @returns True when Lexical allows the node directly under root.
 */
function isRootBlock(node: LexicalNode): boolean {
  if ($isDecoratorNode(node)) return !node.isInline()
  return $isElementNode(node) && !node.isInline()
}
