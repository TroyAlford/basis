import { signIn } from 'basis/oauth/browser'
import { Button } from 'basis/react'
import type { SyntheticEvent } from 'react'
import { DocumentationPage } from '../components/DocumentationPage'

/** The preview page's browser state. */
interface State {
  forcePopup: boolean,
  identity: string | null,
  outcome: string,
}

/**
 * Interactive preview of the canonical browser sign-in mechanism.
 *
 * The preview provider is controlled by the docs server, so the operator can
 * exercise the real popup round trip from an ordinary top-level page with the
 * force-popup toggle. The displayed identity always comes from the server
 * session; a browser completion is only a revalidation trigger.
 */
export class OAuthPreviewDocs extends DocumentationPage<State> {
  static override defaultProps = {
    ...DocumentationPage.defaultProps,
    initialValue: { forcePopup: false, identity: null, outcome: 'idle' } as State,
  }

  override componentDidMount(): void {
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
    await this.setState({ current: { ...this.current, identity: await this.readSession() } })
  }

  /** Begin sign-in, revalidate, and acknowledge a visible session. */
  async start(): Promise<void> {
    const handle = signIn(this.current.forcePopup ? { mode: 'popup' } : {})
    const result = await handle.result
    const identity = await this.readSession()
    await this.setState({ current: { ...this.current, identity, outcome: result.status } })
    if (identity !== null) handle.acknowledge()
  }

  /** Continue in this window when the frame cannot read the session. */
  fallback = (): void => {
    signIn({ mode: 'redirect' })
  }

  /**
   * Toggle the forced popup presentation.
   * @param event - The checkbox change event.
   */
  toggle = (event: SyntheticEvent): void => {
    const target = event.currentTarget as HTMLInputElement
    void this.setState({ current: { ...this.current, forcePopup: target.checked } })
  }

  content() {
    const { forcePopup, identity, outcome } = this.current
    const fallback = outcome === 'blocked'
      || outcome === 'expired'
      || outcome === 'unverified'
      || (outcome === 'complete' && identity === null)
    return (
      <article>
        <h1>OAuth browser preview</h1>
        <p>This page exercises the real Basis OAuth popup against a controlled preview provider. The identity below always comes from the server session, never from the browser completion message.</p>
        <label>
          <input
            checked={forcePopup}
            data-testid="force-popup"
            type="checkbox"
            onChange={this.toggle}
          />
          <span>Force popup on an ordinary top-level page</span>
        </label>
        <p>
          <Button data-testid="sign-in" onActivate={() => { void this.start() }}>Sign in with the preview provider</Button>
        </p>
        {fallback ? <p><Button data-testid="fallback" onActivate={this.fallback}>Continue here</Button></p> : null}
        <p>Server session: <output data-testid="session">{identity ?? 'anonymous'}</output></p>
        <p>Last completion: <output data-testid="outcome">{outcome}</output></p>
      </article>
    )
  }
}
