import type { RangeSelection } from 'lexical'
import { $getSelection, $isRangeSelection, $isTextNode } from 'lexical'

/**
 * An inline mark (bold, italic, underline, …) that wraps the current word or selection.
 */
export abstract class InlineDecoration {
  /**
   * Toggles this decoration on the current word, or on the selected range.
   * Collapsed carets expand to the surrounding word; a range toggles only that span.
   */
  $toggle(): void {
    const selection = $getSelection()
    if (!$isRangeSelection(selection)) return
    if (selection.isCollapsed()) $expandCollapsedSelectionToWord(selection)
    this.$apply()
  }

  /**
   * Applies or removes this decoration on the current selection.
   */
  protected abstract $apply(): void
}

/**
 * Expands a collapsed caret to the surrounding non-whitespace word.
 * @param selection - Current collapsed range.
 */
function $expandCollapsedSelectionToWord(selection: RangeSelection): void {
  if (!selection.isCollapsed()) return
  const node = selection.anchor.getNode()
  if (!$isTextNode(node)) return
  const text = node.getTextContent()
  let start = selection.anchor.offset
  let end = selection.anchor.offset
  while (start > 0 && !/\s/.test(text.charAt(start - 1))) start -= 1
  while (end < text.length && !/\s/.test(text.charAt(end))) end += 1
  if (start === end) return
  node.select(start, end)
}
