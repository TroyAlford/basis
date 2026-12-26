import * as React from 'react'
import { noop } from '../../utilities'
import { Button } from '../components/Button/Button'
import { Component } from '../components/Component/Component'
import { AnchorPoint } from '../types/AnchorPoint'
import { Keyboard } from '../types/Keyboard'
import type { Mixin } from '../types/Mixin'
import { Event, events } from '../utilities/EventManager'
import type { IPopup } from './Popup'
import { Popup } from './Popup'

interface PopupProps extends IPopup {
  children?: React.ReactNode,
  onClickCapture?: (event: React.MouseEvent<HTMLDivElement>) => void,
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
      'onClickCapture': this.props.onClickCapture,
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
  private unsubscribeBlur?: () => void

  get defaultState(): State {
    return { open: false }
  }

  componentDidMount(): void {
    super.componentDidMount()
    if (this.rootNode) {
      this.unsubscribeBlur = events.on(Event.Blur, this.rootNode, this.handleBlur)
    }
  }

  componentWillUnmount(): void {
    super.componentWillUnmount()
    this.unsubscribeBlur?.()
  }

  override get attributes() {
    return {
      ...super.attributes,
      onKeyDown: this.handleKeyDown,
    }
  }

  private handleClose = (): void => {
    if (!this.state.open) return
    this.setState({ open: false })
  }

  private handleBlur = (event: FocusEvent): void => {
    const related = event.relatedTarget as Node | null
    if (related && this.rootNode?.contains(related)) return
    /*
     * Some environments report focusout before activeElement moves to the new
     * focus target, so confirm after the focus transition before closing.
     */
    queueMicrotask(() => {
      if (!this.state.open) return
      const active = typeof document === 'undefined' ? null : document.activeElement
      if (active && this.rootNode?.contains(active)) return
      this.handleClose()
    })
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

  protected handleKeyDown = (event: React.KeyboardEvent<HTMLElement>): void => {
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
  private handleMenuClickCapture = (event: React.MouseEvent<HTMLDivElement>): void => {
    const target = event.target as HTMLElement | null
    if (!target) return
    /*
     * A nested DropdownMenu opens its own flyout; keep the overflow menu open
     * so the nested construct stays mounted while choosing an item.
     */
    if (target.closest('.dropdown-menu > .trigger')) return
    const activated = target.closest(
      'button, a, input, label, [role="menuitem"], [role="option"], [data-role="OptionGroup.Option"]',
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
          <OverflowPopup
            anchorTo={this.button}
            onClickCapture={this.handleMenuClickCapture}
          >
            {children}
          </OverflowPopup>
        )}
      </>
    )
  }
}
