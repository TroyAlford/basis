import type { SignInHandle } from 'basis/oauth/browser'
import { signIn } from 'basis/oauth/browser'
import { Button } from 'basis/react'
import type { SyntheticEvent } from 'react'
import { DocumentationPage } from '../components/DocumentationPage'

/** The preview page's browser state. */
interface State {
  forcePopup: boolean,
  identity: string | null,
  outcome: string,
  pending: boolean,
}

/**
 * Interactive preview of the canonical browser sign-in mechanism.
 *
 * The preview provider is controlled by the docs server, so the operator can
 * exercise the real popup round trip from an ordinary top-level page with the
 * force-popup toggle. The displayed identity always comes from the server
 * session; a browser completion is only a revalidation trigger. A confirmed
 * session acknowledges the completion surface, an unavailable one releases it,
 * and an unsettled attempt can be cancelled explicitly.
 */
export class OAuthPreviewDocs extends DocumentationPage<State> {
  static override readonly heading = 'OAuth browser preview'
  static override readonly introduction = (
    <p>This page exercises the real Basis OAuth popup against a controlled preview provider. The identity below always comes from the server session, never from the browser completion message.</p>
  )

  static override defaultProps = {
    ...DocumentationPage.defaultProps,
    initialValue: { forcePopup: false, identity: null, outcome: 'idle', pending: false } as State,
  }

  #handle: SignInHandle | null = null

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

  /**
   * Begin sign-in, revalidate, and finish the handle lifecycle: acknowledge a
   * confirmed session or release an unavailable one.
   */
  async start(): Promise<void> {
    const handle = signIn(this.current.forcePopup ? { mode: 'popup' } : {})
    this.#handle = handle
    await this.setState({ current: { ...this.current, outcome: 'waiting', pending: true } })
    const result = await handle.result
    const identity = await this.readSession()
    this.#handle = null
    await this.setState({
      current: { ...this.current, identity, outcome: result.status, pending: false },
    })
    if (result.status === 'complete' && identity !== null) handle.acknowledge()
    else handle.release()
  }

  /** Explicitly cancel an unsettled attempt. */
  cancel = (): void => {
    this.#handle?.cancel()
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
    const { forcePopup, identity, outcome, pending } = this.current
    const fallback = outcome === 'blocked'
      || outcome === 'expired'
      || outcome === 'failed'
      || (outcome === 'complete' && identity === null)
    const fallbackLink = fallback
      ? <a data-testid="fallback" href="/oauth/preview" rel="noopener" target="_blank">Continue</a>
      : null
    return (
      <article>
        <h1>{OAuthPreviewDocs.heading}</h1>
        {OAuthPreviewDocs.introduction}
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
          {pending
            ? <Button data-testid="cancel" onActivate={this.cancel}>Cancel sign-in</Button>
            : null}
        </p>
        {fallbackLink === null ? null : <p>{fallbackLink}</p>}
        <p>Server session: <output data-testid="session">{identity ?? 'anonymous'}</output></p>
        <p>Last completion: <output data-testid="outcome">{outcome}</output></p>
      </article>
    )
  }
}
