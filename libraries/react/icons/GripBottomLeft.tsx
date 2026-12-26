import { gripIcon } from './gripIcon'

export class GripBottomLeft extends gripIcon([
  [0, 0], [50, 50], [-50, 0],
  [0, 50], [-50, -50], [-50, 50],
], 12.5) {
  static displayName = 'GripBottomLeftIcon'
}
