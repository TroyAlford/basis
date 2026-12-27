import * as React from 'react'
import { noop } from '../../utilities'
import { Button } from '../components/Button/Button'
import { Component } from '../components/Component/Component'
import { AnchorPoint } from '../types/AnchorPoint'
import { Keyboard } from '../types/Keyboard'
import type { Mixin } from '../types/Mixin'
import type { IPopup } from './Popup'
import { Popup } from './Popup'

interface PopupProps extends IPopup {
  children?: React.ReactNode,
}

/**
 * The popup panel that holds constructs that did not fit in the row.
 * It uses the same Popup mixin as DropdownMenu and PopupMenu so positioning
 * and top-layer behavior stay consistent with the other flyouts.
 */
class OverflowPopup extends Component<PopupProps, HTMLDivElement> {
  static displayName = 'OverflowPopup'
  static get mixins(): Set<Mixin> {
    return super.mixins.add(Popup)
  }

  static get defaultProps() {
    return {
      ...super.defaultProps,
      anchorPoint: AnchorPoint.BottomEnd,
      anchorTo: undefined,
      arrow: false,
      boundary: undefined,
      children: null,
      offset: 4,
    }
  }

  get attributes() {
    return {
      ...super.attributes,
      'aria-orientation': 'vertical',
      'role': 'menu',
    }
  }
}

interface Props {
  /** Accessible label for the overflow trigger. */
  ariaLabel?: string,
  /** The constructs that did not fit in the main row. */
  children?: React.ReactNode,
  /** Optional class name for the overflow wrapper. */
  className?: string,
  /** The content shown on the overflow trigger button. */
  label?: React.ReactNode,
  /** Called when the overflow menu opens. */
  onOpen?: () => void,
}

interface State {
  open: boolean,
}

/**
 * The dynamic overflow trigger and flyout used by the Overflow mixin.
 *
 * The trigger is a regular Button with a fixed 2em reservation in the row so
 * measuring does not oscillate as the trigger appears and disappears. The
 * flyout renders the same constructs as the row, arranged vertically instead
 * of converting them into generic menu items.
 */
export class OverflowMenu extends Component<Props, HTMLDivElement, State> {
  static displayName = 'OverflowMenu'
  static defaultProps = {
    ...super.defaultProps,
    ariaLabel: 'More actions',
    children: null,
    className: undefined,
    label: '…',
    onOpen: noop,
  }

  private button = React.createRef<HTMLButtonElement>()

  get defaultState(): State {
    return { open: false }
  }

  // Portaled constructs follow the DOM ancestry for native events.
  override componentDidMount(): void {
    super.componentDidMount()
    this.rootNode?.addEventListener('click', this.handleMenuClickCapture, true)
    this.rootNode?.addEventListener('focusout', this.handleFocusOut)
    this.rootNode?.addEventListener('keydown', this.handleEscape)
  }

  override componentWillUnmount(): void {
    this.rootNode?.removeEventListener('click', this.handleMenuClickCapture, true)
    this.rootNode?.removeEventListener('focusout', this.handleFocusOut)
    this.rootNode?.removeEventListener('keydown', this.handleEscape)
    super.componentWillUnmount()
  }

  private handleFocusOut = (event: FocusEvent): void => {
    if (!(event.relatedTarget instanceof Node && this.rootNode?.contains(event.relatedTarget))) this.handleClose()
  }

  private handleClose = (): void => {
    if (!this.state.open) return
    this.setState({ open: false })
  }

  private handleToggle = (): void => {
    const open = !this.state.open
    this.setState({ open }, () => {
      if (!this.state.open) return
      this.props.onOpen?.()
      const first = this.rootNode?.querySelector<HTMLElement>([
        '[role="menu"] button:not(:disabled)',
        '[role="menu"] input:not(:disabled)',
        '[role="menu"] [tabindex="0"]',
      ].join(', '))
      first?.focus()
    })
  }

  private handleEscape = (event: KeyboardEvent): void => {
    if (event.defaultPrevented) return
    if (event.key === Keyboard.Escape) {
      event.preventDefault()
      event.stopPropagation()
      this.setState({ open: false }, () => this.button.current?.focus())
    }
  }

  /**
   * Close after a construct in the flyout activates. The capture handler runs
   * before the child's own activation handler, and React flushes the close
   * after the event completes, so the construct still receives its action.
   * @param event - The click event.
   */
  private handleMenuClickCapture = (event: MouseEvent): void => {
    const target = event.target as HTMLElement | null
    if (!target?.closest('[role="menu"]')) return
    /*
     * A nested DropdownMenu opens its own flyout; keep the overflow menu open
     * so the nested construct stays mounted while choosing an item.
     */
    if (target.closest('.dropdown-menu > .trigger')) return
    const activated = target.closest(
      'button, a, input[type="checkbox"], input[type="radio"], label, ' +
      '[role="menuitem"], [role="option"], [data-role="OptionGroup.Option"]',
    )
    if (activated) this.handleClose()
  }

  content(): React.ReactNode {
    const { ariaLabel, children, label } = this.props
    const { open } = this.state

    return (
      <>
        <Button
          aria-expanded={open}
          aria-haspopup="menu"
          aria-label={ariaLabel}
          nodeRef={this.button}
          onActivate={this.handleToggle}
        >
          {label}
        </Button>
        {open && (
          <OverflowPopup anchorTo={this.button}>
            {children}
          </OverflowPopup>
        )}
      </>
    )
  }
}
