import { IconBase } from './IconBase/IconBase'

const path = 'M0 -83.3333L25.75 -31.1667L83.3333 -22.75L41.6667 17.8333L51.5 75.1667L0 48.0833L-51.5 75.1667L-41.6667 17.8333L-83.3333 -22.75L-25.75 -31.1667L0 -83.3333Z'

export class Star extends IconBase.fromPath(path, 0) {
  static displayName = 'Star'
}
