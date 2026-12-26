import { gripIcon } from './gripIcon'

export class GripTopRight extends gripIcon([
  [0, 0], [50, 50], [50, 0],
  [0, -50], [50, -50], [-50, -50],
], 14, 10) {
  static displayName = 'GripTopRightIcon'
}
