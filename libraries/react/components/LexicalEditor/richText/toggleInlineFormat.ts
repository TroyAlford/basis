import type { TextFormatType } from 'lexical'
import { TextFormatDecoration } from './TextFormatDecoration'

/**
 * Toggles an inline text format on the current word, or on the selected range.
 * Collapsed carets expand to the surrounding word; a range toggles only that span.
 * @param format - Lexical text format to toggle.
 */
export function $toggleInlineFormat(format: TextFormatType): void {
  TextFormatDecoration.$toggle(format)
}
