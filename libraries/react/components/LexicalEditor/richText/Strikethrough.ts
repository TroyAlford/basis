import { TextFormatDecoration } from './TextFormatDecoration'

/**
 * Strikethrough inline decoration (`~~`).
 */
export class Strikethrough extends TextFormatDecoration {
  constructor() {
    super('strikethrough')
  }
}
