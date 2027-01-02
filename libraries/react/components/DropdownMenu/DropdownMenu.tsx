import * as React from 'react'
import { isNil } from '../../../utilities/functions/isNil'
import { noop } from '../../../utilities/functions/noop'
import type { IPopup } from '../../mixins/Popup'
import { AnchorPoint } from '../../types/AnchorPoint'
import { Keyboard } from '../../types/Keyboard'
import { focusBoundary } from '../../utilities/focusBoundary'
import { Button } from '../Button/Button'
import { Component } from '../Component/Component'
import { Menu } from '../Menu/Menu'
import { PopupMenu } from '../PopupMenu/PopupMenu'
import { DropdownMenuItem } from './DropdownMenuItem.tsx'

import './DropdownMenu.styles.ts'

interface Props extends IPopup {
  /**
   * The children to display within the dropdown when it is opened.
   * Generally, these will be a set of DropdownMenu.Item components.
   */
  children?: React.ReactNode,
  /** Whether the dropdown should close when menu items are activated. */
  closeOnActivate?: boolean,
  /** Whether the dropdown is disabled. */
  disabled?: boolean,
  /** A callback function that is called when the dropdown is closed. */
  onClose?: () => void,
  /** A callback function that is called when the dropdown is opened. */
  onOpen?: () => void,
  /** Whether the dropdown is open. */
  open?: boolean,
  /**
   * The content to display inside the trigger button.
   * This is also shown when the dropdown is closed.
   */
  trigger?: React.ReactNode,
}

interface State {
  /** Whether the dropdown is open. */
  open: boolean,
}

/** A dropdown menu component, composed of a {@link Button} and a {@link Menu}. */
export class DropdownMenu extends Component<Props, HTMLDivElement, State> {
  static AnchorPoint = AnchorPoint
  static Item = DropdownMenuItem
  static Divider = Menu.Divider

  static displayName = 'DropdownMenu'

  static defaultProps = {
    ...super.defaultProps,
    anchorPoint: AnchorPoint.BottomStart,
    closeOnActivate: true,
    disabled: false,
    onClose: noop,
    onOpen: noop,
    open: undefined,
    trigger: null,
  }

  private button = React.createRef<HTMLButtonElement>()
  private menu = React.createRef<PopupMenu>()

  get attributes() {
    const attributes = { ...super.attributes } as Record<string, unknown>
    delete attributes.onClose

    return {
      ...attributes,
      'aria-disabled': this.props.disabled ? 'true' : undefined,
      'aria-expanded': this.isOpen,
      'aria-haspopup': 'true',
      'disabled': this.props.disabled ? 'disabled' : undefined,
      'onBlur': focusBoundary(this.handleClose),
      'onKeyDown': this.handleKeyDown,
    }
  }
  get defaultState() {
    return {
      ...super.defaultState,
      open: this.props.open ?? false,
    }
  }
  get isOpen(): boolean {
    return isNil(this.props.open)
      ? !!this.state.open
      : !!this.props.open
  }
  get tag(): keyof React.JSX.IntrinsicElements { return 'div' }

  private handleClose = (restoreFocus = false): void => {
    if (!this.isOpen) return
    const close = () => {
      this.props.onClose()
      if (restoreFocus) this.button.current?.focus()
    }
    if (isNil(this.props.open)) this.setState({ open: false }, close)
    else close()
  }

  protected handleKeyDown = (event: React.KeyboardEvent<HTMLElement>): void => {
    if (event.defaultPrevented || !this.isOpen || event.target !== this.button.current) return
    if (event.key === Keyboard.Escape) {
      event.preventDefault()
      event.stopPropagation()
      this.menu.current?.dismiss()
    } else if (event.key === Keyboard.ArrowDown) {
      event.preventDefault()
      this.menu.current?.focusFirstItem()
    } else if (event.key === Keyboard.ArrowUp) {
      event.preventDefault()
      this.menu.current?.focusLastItem()
    }
  }

  private handleEscape = (): void => {
    this.handleClose(true)
  }

  private handleToggle = (): void => {
    if (this.props.disabled) return

    if (this.isOpen) {
      this.handleClose()
      return
    }

    const open = () => {
      this.props.onOpen()
      this.button.current?.focus()
    }
    if (isNil(this.props.open)) this.setState({ open: true }, open)
    else open()
  }

  content(children?: React.ReactNode): React.ReactNode {
    const { disabled } = this.props

    const clones = React.Children.map(children, child => {
      if (React.isValidElement(child) && child.type === DropdownMenuItem) {
        const { closeOnActivate = true, onActivate = noop } = child.props as DropdownMenuItem['props']

        return React.cloneElement<DropdownMenuItem<typeof child.props>['props']>(child, {
          onActivate: (event: React.MouseEvent, menuItem) => {
            onActivate(event, menuItem)
            if (closeOnActivate) this.handleClose()
          },
        })
      }

      return child
    })

    return super.content(
      <>
        <Button
          className="trigger"
          disabled={disabled}
          nodeRef={this.button}
          onActivate={this.handleToggle}
        >
          {this.props.trigger}
        </Button>
        {this.isOpen && !disabled && (
          <PopupMenu
            ref={this.menu}
            anchorPoint={this.props.anchorPoint}
            anchorTo={this.button}
            arrow={this.props.arrow}
            disabled={disabled}
            offset={this.props.offset}
            onEscape={this.handleEscape}
          >
            {clones}
          </PopupMenu>
        )}
      </>,
    )
  }
}
