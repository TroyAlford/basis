import type { TextFormatType } from 'lexical'
import { $getSelection, $isRangeSelection } from 'lexical'
import { InlineDecoration } from './InlineDecoration'

/**
 * An inline decoration backed by a Lexical text format flag.
 */
export class TextFormatDecoration extends InlineDecoration {
  constructor(readonly format: TextFormatType) {
    super()
  }

  /**
   * Toggles a Lexical text format on the current word or selection.
   * @param format - Lexical text format to toggle.
   */
  static $toggle(format: TextFormatType): void {
    new TextFormatDecoration(format).$toggle()
  }

  /**
   * Toggles the Lexical format on the current selection.
   */
  protected $apply(): void {
    const selection = $getSelection()
    if ($isRangeSelection(selection) && !selection.isCollapsed()) selection.formatText(this.format)
  }
}
