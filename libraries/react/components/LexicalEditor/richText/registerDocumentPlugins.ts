import { createEmptyHistoryState, registerHistory } from '@lexical/history'
import { registerList } from '@lexical/list'
import { ELEMENT_TRANSFORMERS, QUOTE, registerMarkdownShortcuts, TEXT_FORMAT_TRANSFORMERS, TEXT_MATCH_TRANSFORMERS } from '@lexical/markdown'
import { registerRichText } from '@lexical/rich-text'
import { registerTablePlugin } from '@lexical/table'
import { mergeRegister } from '@lexical/utils'
import type { LexicalEditor } from 'lexical'
import { articleQuoteTransformer } from './articleQuoteTransformer'
import { registerBlockBackspace } from './blockBackspacePlugin'
import { registerBlockEnter } from './blockEnterPlugin'
import { registerBlockMarkdownShortcut } from './blockMarkdownShortcutPlugin'
import { registerBlockTab } from './blockTabPlugin'
import { registerInlineFormat } from './inlineFormatPlugin'
import { registerEmptyParagraphs } from './registerEmptyParagraphs'
import { registerImageClick } from './registerImageClick'
import { registerTableKeyboard } from './registerTableKeyboard'

/**
 * Registers Lexical's stock rich-text, list, history, table, and markdown plugins,
 * plus document Tab / Enter / Backspace / markdown-shortcut overrides.
 * @param editor - Document editor.
 * @returns Unsubscribe.
 */
export function registerDocumentPlugins(editor: LexicalEditor): () => void {
  return mergeRegister(
    registerRichText(editor),
    registerList(editor),
    registerHistory(editor, createEmptyHistoryState(), 300),
    registerTablePlugin(editor),
    registerMarkdownShortcuts(editor, [
      ...ELEMENT_TRANSFORMERS.map(transformer => (
        transformer === QUOTE ? articleQuoteTransformer : transformer
      )),
      ...TEXT_FORMAT_TRANSFORMERS,
      ...TEXT_MATCH_TRANSFORMERS,
    ]),
    registerBlockBackspace(editor),
    registerBlockEnter(editor),
    registerBlockMarkdownShortcut(editor),
    registerBlockTab(editor),
    registerImageClick(editor),
    registerInlineFormat(editor),
    registerEmptyParagraphs(editor),
    registerTableKeyboard(editor),
  )
}
