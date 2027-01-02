import { TextFormatDecoration } from './TextFormatDecoration'

/**
 * Italic inline decoration (`<i>` / `*`).
 */
export class Italic extends TextFormatDecoration {
  constructor() {
    super('italic')
  }
}
