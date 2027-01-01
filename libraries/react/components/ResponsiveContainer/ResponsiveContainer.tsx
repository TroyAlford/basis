import type { IResponsive } from '../../mixins/Responsive'
import { Responsive } from '../../mixins/Responsive'
import { Component } from '../Component/Component'

/** A plain div with container-local responsive behavior. */
export class ResponsiveContainer extends Component<IResponsive> {
  static displayName = 'ResponsiveContainer'

  static get mixins() {
    return super.mixins.add(Responsive)
  }
}
