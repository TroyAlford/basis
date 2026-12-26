import { gripIcon } from './gripIcon'

export class GripTopLeft extends gripIcon([
  [-50, -50], [0, 0], [-50, 0],
  [0, -50], [50, -50], [-50, 50],
], 12.5) {
  static displayName = 'GripTopLeftIcon'
}
