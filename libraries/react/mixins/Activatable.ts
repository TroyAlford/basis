import * as React from 'react'
import { Keyboard } from '../types/Keyboard'
import type { Mixin } from '../types/Mixin'

/** Activation by primary click, Enter or Space. */
export interface IActivatable {
  /** Suppress activation while disabled. */
  disabled?: boolean,
  /** Handle the original activation event. */
  onActivate?: (event: React.SyntheticEvent) => void,
  /** Suppress activation while read-only. */
  readOnly?: boolean,
}

interface ActivationTarget {
  /** Component-specific action. Return false to decline activation. */
  activate?: (event: React.SyntheticEvent) => boolean,
  /** Consume the event after activation. */
  consumeActivation?: boolean,
  props: IActivatable,
}

/** Share root activation while leaving the action to the component. */
export const Activatable: Mixin<IActivatable> = {
  defaultProps: {},

  render<T extends React.ReactElement>(element: T, component: ActivationTarget): T {
    const { disabled, onActivate, readOnly } = component.props
    const { onKeyDown } = element.props as React.HTMLAttributes<HTMLElement>
    const activate = (event: React.SyntheticEvent): void => {
      if (disabled || readOnly) return
      if (component.activate) {
        if (component.activate(event) === false) return
      } else {
        onActivate?.(event)
      }
      if (component.consumeActivation) {
        event.preventDefault()
        event.stopPropagation()
      } else if (element.type === 'button' && event.type === 'keydown') {
        // A native button would otherwise synthesize a second click.
        event.preventDefault()
      }
    }

    return React.cloneElement(element, {
      onClick: (event: React.MouseEvent<HTMLElement>) => {
        if (event.button === 0) activate(event)
      },
      onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
        onKeyDown?.(event)
        if (event.defaultPrevented) return
        if (event.key === Keyboard.Enter || event.key === Keyboard.Space) activate(event)
      },
    } as React.HTMLAttributes<HTMLElement>) as T
  },
}
