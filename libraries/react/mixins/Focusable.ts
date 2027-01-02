import * as React from 'react'
import { noop } from '../../utilities/functions/noop'
import type { Mixin } from '../types/Mixin'

/** Interface for elements that can receive focus. */
export interface IFocusable {
  /** Whether the element can automatically receive focus. */
  autoFocus?: boolean,
  /** Whether the element is disabled. */
  disabled?: boolean,
  /** Callback function called when the element loses focus. */
  onBlur?: (event: React.FocusEvent<HTMLElement>) => void,
  /** Callback function called when the element receives focus. */
  onFocus?: (event: React.FocusEvent<HTMLElement>) => void,
  /** Whether the element is read-only. */
  readOnly?: boolean,
  /** Tab index for keyboard navigation. */
  tabIndex?: number,
}

/** Mixin for focusable elements. */
export const Focusable: Mixin<IFocusable> = {
  attributes: () => ({
    onBlur: undefined,
    onFocus: undefined,
    tabIndex: undefined,
  }),

  componentDidMount(component): void {
    if (component.props.autoFocus && component.rootNode) {
      const control = component.rootNode.querySelector<HTMLElement>('[autofocus]')
      const target = control ?? component.rootNode
      target.focus()
    }
  },

  /**
   * Applies focusable props to a React element.
   * @param element The React element to apply props to.
   * @param component The component instance with focusable props.
   * @param component.props The props for the element.
   * @returns The enhanced React element.
   */
  content<T extends React.ReactNode>(
    element: T,
    component: { props: IFocusable },
  ): T {
    if (!React.isValidElement(element)) return element

    const { autoFocus, disabled, onBlur, onFocus, readOnly, tabIndex } = component.props
    const elementProps = element.props as React.InputHTMLAttributes<HTMLElement>
    const inactive = disabled || readOnly || elementProps.disabled

    return React.cloneElement(element, {
      ...elementProps,
      autoFocus,
      disabled: disabled || elementProps.disabled,
      onBlur: (event: React.FocusEvent<HTMLElement>) => {
        elementProps.onBlur?.(event)
        if (onBlur !== elementProps.onBlur) onBlur?.(event)
      },
      onFocus: (event: React.FocusEvent<HTMLElement>) => {
        elementProps.onFocus?.(event)
        if (onFocus !== elementProps.onFocus) onFocus?.(event)
      },
      readOnly,
      tabIndex: inactive ? -1 : tabIndex,
    } as React.HTMLAttributes<HTMLElement>) as T
  },

  /** Default props for focusable elements. */
  defaultProps: {
    disabled: false,
    onBlur: noop,
    onFocus: noop,
    readOnly: false,
    tabIndex: 0,
  },
}
