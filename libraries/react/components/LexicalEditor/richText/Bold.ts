import { TextFormatDecoration } from './TextFormatDecoration'

/**
 * Bold inline decoration (`<b>` / `**`).
 */
export class Bold extends TextFormatDecoration {
  constructor() {
    super('bold')
  }
}
