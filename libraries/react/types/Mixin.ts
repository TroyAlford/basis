import type * as React from 'react'
import type { Component } from '../components/Component/Component'

/** Type for mixin objects. */
export interface Mixin<Props = unknown> {
  /** Attributes to apply to the component. */
  attributes?: (props: Props) => Record<string, boolean | string | undefined>,
  /** Called after component mounts. */
  componentDidMount?<E extends HTMLElement | SVGElement, S>(
    component: Component<Props, E, S>,
  ): void,
  /** Called after component updates. */
  componentDidUpdate?<E extends HTMLElement | SVGElement, S>(
    component: Component<Props, E, S>,
    prevProps: Props,
    prevState: unknown,
  ): void,
  /** Called before component unmounts. */
  componentWillUnmount?<E extends HTMLElement | SVGElement, S>(
    component: Component<Props, E, S>,
  ): void,
  /** Applies mixin props to a React element. */
  content?<T extends React.ReactElement>(
    element: T,
    component: { props: Props },
  ): T,
  /** Contribute fields to the single render-prop context before resolving functional children. */
  contentContext?<E extends HTMLElement | SVGElement, S>(
    component: Component<Props, E, S>,
  ): Record<string, unknown>,
  /** Default props for the mixin. */
  defaultProps: Partial<Props>,
  /** Optional state merged into the component's default state. */
  defaultState?: Record<string, unknown>,
  /** Whether this mixin should be applied after other mixins (mutative mixins). */
  post?: boolean,
  /** Applies mixin props to a React element. */
  render?<T extends React.ReactElement>(
    element: T,
    component: { props: Props, state: unknown },
  ): T,
}
