import type { IPopup } from '../../mixins/Popup'
import { Popup } from '../../mixins/Popup'
import type { Mixin } from '../../types/Mixin'
import { Menu } from '../Menu/Menu.tsx'

import './PopupMenu.styles.ts'

/** Props for the PopupMenu component. */
interface Props extends IPopup {
  /** Whether the popup menu is visible. */
  visible?: boolean | 'auto',
}

export class PopupMenu extends Menu<Props> {
  static displayName = 'PopupMenu'
  static get mixins(): Set<Mixin> {
    return super.mixins.add(Popup)
  }

  static get defaultProps() {
    return {
      ...super.defaultProps,
      arrow: false,
      children: null,
      offset: 0,
      visible: 'auto',
    }
  }

  get classNames(): Set<string> { return super.classNames.add('menu') }

  get attributes() {
    return {
      ...super.attributes,
      'data-visible': this.props.visible,
    }
  }
}
