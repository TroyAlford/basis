import { noop } from '../../../utilities/functions/noop'
import { Activatable } from '../../mixins/Activatable'
import type { Mixin } from '../../types/Mixin'
import { Component } from '../Component/Component'

/** Props for Menu.Item component. */
interface ItemProps<P = unknown> {
  /** Whether the item is disabled. */
  disabled?: boolean,
  /** The handler for when the item is activated. */
  onActivate?: (event: React.SyntheticEvent, item: MenuItem<P>) => void,
  /** Whether the item is selected (meaningful for `role="option"`). */
  selected?: boolean,
}

export class MenuItem<P = unknown> extends Component<ItemProps<P> & P> {
  static get mixins(): Set<Mixin> { return super.mixins.add(Activatable) }
  static displayName = 'Menu.Item'
  static defaultProps = {
    ...Component.defaultProps,
    disabled: false,
    onActivate: noop,
  }

  override get classNames(): Set<string> { return super.classNames.add('menu-item') }

  get attributes() {
    const { disabled, selected } = this.props
    const inherited = super.attributes
    const forward = inherited as Record<string, unknown>

    return {
      ...inherited,
      'aria-disabled': disabled,
      'aria-selected': selected === undefined ? undefined : String(selected),
      'disabled': disabled ? 'disabled' : undefined,
      'role': forward.role ?? 'menuitem',
      'tabIndex': disabled ? -1 : (forward.tabIndex ?? 0),
    }
  }
  get tag(): keyof React.JSX.IntrinsicElements { return 'li' }

  /**
   * Deliver the activated item alongside its original event.
   * @param event - The activation event.
   * @returns Whether the item handled activation.
   */
  activate(event: React.SyntheticEvent): boolean {
    this.props.onActivate(event, this)
    return true
  }
}
