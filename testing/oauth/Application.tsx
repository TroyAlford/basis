import type { SignInHandle } from 'basis/oauth/browser'
import { signIn } from 'basis/oauth/browser'
import { Component } from 'basis/react'
import * as React from 'react'

/** The fixture's browser state. */
interface State {
  forcePopup: boolean,
  identity: string | null,
  outcome: string,
  pending: boolean,
}

/**
 * A minimal application that starts sign-in from a user gesture, revalidates
 * the server session after a completion, and uses the handle contract:
 * acknowledge a confirmed session, release an unavailable one, or cancel an
 * unsettled attempt explicitly.
 */
export class Application extends Component<object, HTMLElement, State> {
  static displayName = 'Application'

  state: State = { forcePopup: false, identity: null, outcome: 'idle', pending: false }

  #handle: SignInHandle | null = null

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
    await this.setState({ identity: await this.readSession() })
  }

  /**
   * Begin sign-in, revalidate the server session, and finish the handle
   * lifecycle: acknowledge a confirmed session, release an unavailable one.
   */
  async start(): Promise<void> {
    const handle = signIn(this.state.forcePopup ? { mode: 'popup' } : {})
    this.#handle = handle
    await this.setState({ outcome: 'waiting', pending: true })
    const result = await handle.result
    const identity = await this.readSession()
    this.#handle = null
    await this.setState({ identity, outcome: result.status, pending: false })
    if (result.status === 'complete' && identity !== null) handle.acknowledge()
    else handle.release()
  }

  /** Explicitly cancel an unsettled attempt. */
  cancel = (): void => {
    this.#handle?.cancel()
  }

  content(): React.ReactNode {
    const { forcePopup, identity, outcome, pending } = this.state
    const fallback = outcome === 'blocked'
      || outcome === 'expired'
      || outcome === 'failed'
      || (outcome === 'complete' && identity === null)
    const fallbackLink = fallback
      ? <a data-testid="fallback" href="/" rel="noopener" target="_blank">Continue</a>
      : null
    return (
      <main>
        <h1>OAuth fixture</h1>
        <label>
          <input
            checked={forcePopup}
            data-testid="force-popup"
            type="checkbox"
            onChange={event => this.setState({ forcePopup: event.currentTarget.checked })}
          />
          <span>Force popup away from a frame</span>
        </label>
        <p>
          <button data-testid="sign-in" onClick={() => { void this.start() }}>Sign in</button>
          {pending
            ? <button data-testid="cancel" onClick={this.cancel}>Cancel sign-in</button>
            : null}
        </p>
        {fallbackLink === null ? null : <p>{fallbackLink}</p>}
        <output data-testid="session">{identity ?? 'anonymous'}</output>
        <output data-testid="outcome">{outcome}</output>
      </main>
    )
  }
}
