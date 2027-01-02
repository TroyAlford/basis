import type * as React from 'react'
import { noop } from '../../../utilities/functions/noop'
import type { IActivatable } from '../../mixins/Activatable'
import { Activatable } from '../../mixins/Activatable'
import type { Mixin } from '../../types/Mixin'
import { Component } from '../Component/Component'

import './Button.styles.ts'

enum ButtonType {
  Button = 'button',
  Reset = 'reset',
  Submit = 'submit',
}

/** Props for the Button component. */
interface Props extends IActivatable {
  /** The type of the button. */
  type?: ButtonType,
}

/**
 * A button component that provides a unified interaction pattern.
 * @example
 * <Button onActivate={event => console.log('Button activated!')}>
 *   Click me
 * </Button>
 * @example
 * // Using data attributes with a single handler (recommended pattern)
 * <Button data-value="option1" onActivate={handleButton}>Option 1</Button>
 * <Button data-value="option2" onActivate={handleButton}>Option 2</Button>
 *
 * // With handler that reads data-value:
 * handleButton = (event: React.SyntheticEvent): void => {
 *   const target = event.currentTarget as HTMLButtonElement
 *   const value = target.dataset.value
 *   // Handle based on value
 * }
 */
export class Button extends Component<Props, HTMLButtonElement> {
  static get mixins(): Set<Mixin> { return super.mixins.add(Activatable) }
  readonly consumeActivation = true

  static readonly Type = ButtonType

  static displayName = 'Button'
  static defaultProps: Partial<Component<Props>['props']> = {
    disabled: false,
    onActivate: noop,
    type: ButtonType.Button,
  }

  get attributes() {
    const { disabled, type } = this.props
    return {
      ...super.attributes,
      'aria-disabled': !!disabled,
      'disabled': !!disabled,
      'type': type,
    }
  }

  get tag(): keyof React.JSX.IntrinsicElements { return 'button' }
}
