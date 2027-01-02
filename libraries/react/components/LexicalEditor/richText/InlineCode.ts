import { TextFormatDecoration } from './TextFormatDecoration'

/**
 * Inline code decoration (backticks). Distinct from fenced code blocks.
 */
export class InlineCode extends TextFormatDecoration {
  constructor() {
    super('code')
  }
}
