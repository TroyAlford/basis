import { Component } from 'basis/react'
import type * as React from 'react'

interface State {
  /** Number of completed browser interactions. */
  readonly count: number,
}

/** Proves the reference application hydrated and accepts real browser input. */
export class Counter extends Component<object, HTMLDivElement, State> {
  static displayName = 'Counter'

  get defaultState(): State {
    return { count: 0 }
  }

  componentDidMount(): void {
    super.componentDidMount()
    const globals = globalThis as { __basisHydrated?: boolean }
    globals.__basisHydrated = true
  }

  increment(): void {
    this.setState({ count: this.state.count + 1 })
  }

  content(): React.ReactNode {
    const label = `Clicked ${this.state.count}`
    return <button data-testid="counter" type="button" onClick={() => this.increment()}>{label}</button>
  }
}
