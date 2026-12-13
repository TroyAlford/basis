import { signIn } from 'basis/oauth/browser'
import { Component } from 'basis/react'
import * as React from 'react'

/** The fixture's browser state. */
interface State {
  forcePopup: boolean,
  identity: string | null,
  outcome: string,
}

/**
 * A minimal application that starts sign-in from a user gesture, revalidates
 * the server session after a completion, and acknowledges the completion
 * surface only when the server session is actually visible.
 */
export class Application extends Component<object, HTMLElement, State> {
  static displayName = 'Application'

  state: State = { forcePopup: false, identity: null, outcome: 'idle' }

  componentDidMount(): void {
    super.componentDidMount()
    void this.refresh()
  }

  /**
   * Read the verified server identity.
   * @returns The signed-in user id, or null.
   */
  async readSession(): Promise<string | null> {
    const response = await fetch('/api/session')
    const body = await response.json() as { identity: string | null }
    return body.identity
  }

  /** Refresh the displayed server session. */
  async refresh(): Promise<void> {
    this.setState({ identity: await this.readSession() })
  }

  /**
   * Begin sign-in, revalidate the server session, and acknowledge the
   * completion surface only when the session is visible.
   */
  async start(): Promise<void> {
    const handle = signIn(this.state.forcePopup ? { mode: 'popup' } : {})
    const result = await handle.result
    const identity = await this.readSession()
    this.setState({ identity, outcome: result.status })
    if (identity !== null) handle.acknowledge()
  }

  /** Continue in this window when the frame cannot read the session. */
  fallback = (): void => {
    signIn({ mode: 'redirect' })
  }

  content(): React.ReactNode {
    const fallback = this.state.outcome === 'blocked'
      || this.state.outcome === 'expired'
      || this.state.outcome === 'unverified'
      || (this.state.outcome === 'complete' && this.state.identity === null)
    return (
      <main>
        <h1>OAuth fixture</h1>
        <label>
          <input
            checked={this.state.forcePopup}
            data-testid="force-popup"
            type="checkbox"
            onChange={event => this.setState({ forcePopup: event.currentTarget.checked })}
          />
          <span>Force popup away from a frame</span>
        </label>
        <button data-testid="sign-in" onClick={() => { void this.start() }}>Sign in</button>
        {fallback
          ? <button data-testid="fallback" onClick={this.fallback}>Continue in this window</button>
          : null}
        <output data-testid="session">{this.state.identity ?? 'anonymous'}</output>
        <output data-testid="outcome">{this.state.outcome}</output>
      </main>
    )
  }
}
