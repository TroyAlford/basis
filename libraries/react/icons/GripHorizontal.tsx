import { gripIcon } from './gripIcon'

export class GripHorizontal extends gripIcon([
  [0, -25], [0, 25], [-50, -25],
  [-50, 25], [50, -25], [50, 25],
], 12.5, 10) {
  static displayName = 'GripHorizontalIcon'
}
