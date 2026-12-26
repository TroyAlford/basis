import { gripIcon } from './gripIcon'

export class GripVertical extends gripIcon([
  [-25, 0], [25, 0], [-25, -50],
  [25, -50], [-25, 50], [25, 50],
], 12.5, 10) {
  static displayName = 'GripVerticalIcon'
}
