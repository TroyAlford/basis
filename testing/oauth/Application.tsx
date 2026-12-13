import { signIn } from 'basis/oauth/browser'
import { Component } from 'basis/react'
import * as React from 'react'

/** The fixture's browser state. */
interface State {
  identity: string | null,
  outcome: string,
}

/**
 * A minimal application that starts sign-in from a user gesture and revalidates
 * the server session after a popup completion. The browser message is never
 * treated as authentication: the identity shown comes from `/api/session`.
 */
export class Application extends Component<object, HTMLElement, State> {
  static displayName = 'Application'

  state: State = { identity: null, outcome: 'idle' }

  componentDidMount(): void {
    super.componentDidMount()
    void this.refresh()
  }

  /** Read the verified server identity. */
  async refresh(): Promise<void> {
    const response = await fetch('/api/session')
    const body = await response.json() as { identity: string | null }
    this.setState({ identity: body.identity })
  }

  /** Begin sign-in and revalidate after a completion report. */
  async start(): Promise<void> {
    const result = await signIn()
    this.setState({ outcome: result.status })
    if (result.status === 'complete') await this.refresh()
  }

  content(): React.ReactNode {
    return (
      <main>
        <h1>OAuth fixture</h1>
        <button data-testid="sign-in" onClick={() => { void this.start() }}>Sign in</button>
        <output data-testid="session">{this.state.identity ?? 'anonymous'}</output>
        <output data-testid="outcome">{this.state.outcome}</output>
      </main>
    )
  }
}
