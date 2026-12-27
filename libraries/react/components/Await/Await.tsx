import * as React from 'react'
import { LatestOperation } from '../../utilities/LatestOperation'

interface Props {
  children: React.ReactNode | Promise<React.ReactNode>,
  fallback: React.ReactNode,
}
interface State {
  children?: React.ReactNode,
  loaded: boolean,
}

// eslint-disable-next-line @basis/component-architecture -- Promise children do not fit the Component props contract.
export class Await extends React.Component<Props, State> {
  static displayName = 'Await'

  readonly #operation = new LatestOperation()

  state: State = {
    loaded: false,
  }

  override componentDidMount(): void {
    void this.#resolveChildren()
  }

  override componentDidUpdate(prevProps: Readonly<Props>): void {
    if (prevProps.children !== this.props.children) {
      void this.#resolveChildren()
    }
  }

  override componentWillUnmount(): void { this.#operation.invalidate() }

  #isThenable(value: unknown): value is Promise<React.ReactNode> {
    return (
      typeof value === 'object'
      && value != null
      && 'then' in value
      && typeof (value as PromiseLike<unknown>).then === 'function'
    )
  }

  async #resolveChildren(): Promise<void> {
    const raw = this.props.children
    const current = this.#operation.start()

    if (!this.#isThenable(raw)) {
      this.setState({
        children: raw as React.ReactNode,
        loaded: true,
      })
      return
    }

    if (this.state.loaded) {
      this.setState({ loaded: false })
    }

    const resolved = await raw
    if (!current()) return
    this.setState({
      children: resolved,
      loaded: true,
    })
  }

  override render(): React.ReactNode {
    if (!this.state.loaded) return this.props.fallback
    return this.state.children
  }
}
