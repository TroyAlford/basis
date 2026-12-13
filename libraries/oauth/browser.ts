/**
 * Browser-side sign-in for a Basis OAuth flow.
 *
 * A top-level application signs in with a full-page navigation to
 * `/api/oauth/login`. An application embedded in a frame cannot navigate the
 * frame to an external provider whose authorization page refuses framing, so it
 * opens the same login endpoint in a popup instead.
 *
 * The helper never treats a browser message as proof of authentication. A
 * completion only tells the caller to revalidate through its server session
 * contract; the session cookie remains HttpOnly and is verified by the server.
 */

/** Message channel shared by the completion surface and the originating window. */
export const OAUTH_COMPLETE_CHANNEL = 'basis-oauth'

/** Provider-independent login endpoint mounted by `server.oauth`. */
const DEFAULT_LOGIN_PATH = '/api/oauth/login'

/** A compact popup window; providers render their own consent UI. */
const DEFAULT_POPUP_FEATURES = 'popup=yes,width=520,height=720'

/** Bounded lifetime for one outstanding popup attempt, matching the state cookie. */
const ATTEMPT_MAX_AGE_MS = 10 * 60 * 1000

/** How often a closed popup is observed while an attempt is outstanding. */
const CLOSED_CHECK_MS = 500

/** How the browser presents the provider authorization page. */
export type SignInMode = 'auto' | 'popup' | 'redirect'

/** Options for {@link signIn}. */
export interface SignInOptions {
  /** Login endpoint override. Defaults to `/api/oauth/login`. */
  readonly loginPath?: string,
  /**
   * Presentation override. `auto` (the default) uses popup authorization only
   * when the document is embedded in a frame, and full-page navigation
   * otherwise.
   */
  readonly mode?: SignInMode,
  /** Popup window features. Defaults to a compact 520×720 window. */
  readonly popupFeatures?: string,
  /**
   * Same-origin destination after a top-level sign-in, and the fallback target
   * offered by the popup completion surface. Defaults to the current URL.
   */
  readonly returnTo?: string,
}

/**
 * The observed outcome of one sign-in request.
 *
 * `complete` is a completion report, not an authentication claim. Revalidate
 * the server session before showing authenticated state.
 */
export type SignInResult =
  | { readonly status: 'blocked' }
  | { readonly status: 'cancelled' }
  | { readonly status: 'complete' }
  | { readonly reason: string, readonly status: 'failed' }
  | { readonly status: 'redirected' }

/** One validated completion message from the Basis completion surface. */
interface CompletionMessage {
  readonly attempt: string,
  readonly channel: typeof OAUTH_COMPLETE_CHANNEL,
  readonly reason?: string,
  readonly status: 'error' | 'success',
  readonly type: 'complete',
}

/**
 * Whether the current document is being displayed inside a frame.
 * @returns True when the document has a distinct parent window.
 */
export function embedded(): boolean {
  try {
    return window.self !== window.top
  } catch {
    return true
  }
}

/**
 * Begin a Basis OAuth sign-in.
 *
 * The popup is opened synchronously, before this function returns, so it stays
 * inside the caller's user gesture. The returned promise settles on a
 * completion report, a closed popup, a blocked popup, or the attempt lifetime.
 * @param options - Presentation, destination, and endpoint overrides.
 * @returns The observed outcome.
 */
export function signIn(options: SignInOptions = {}): Promise<SignInResult> {
  const mode = options.mode ?? 'auto'
  const usePopup = mode === 'popup' || (mode === 'auto' && embedded())
  if (!usePopup) {
    window.location.assign(loginURL(options, null))
    return Promise.resolve({ status: 'redirected' })
  }
  return popupSignIn(options, randomAttempt())
}

/**
 * Build the login URL for one presentation mode.
 * @param options - Caller options.
 * @param attempt - Popup attempt identifier, or null for a top-level flow.
 * @returns The absolute same-origin login URL.
 */
function loginURL(options: SignInOptions, attempt: string | null): string {
  const url = new URL(options.loginPath ?? DEFAULT_LOGIN_PATH, window.location.origin)
  if (attempt !== null) url.searchParams.set('popup', attempt)
  url.searchParams.set('returnTo', options.returnTo ?? currentPath())
  return url.toString()
}

/**
 * The current document path, query, and hash.
 * @returns A same-origin relative target.
 */
function currentPath(): string {
  return `${window.location.pathname}${window.location.search}${window.location.hash}`
}

/**
 * Generate an unguessable, cookie-safe attempt identifier.
 * @returns The attempt identifier.
 */
function randomAttempt(): string {
  const source = globalThis.crypto
  if (typeof source.randomUUID === 'function') return source.randomUUID()
  const bytes = source.getRandomValues(new Uint8Array(16))
  return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * Whether a value is the completion message for one attempt.
 * @param value - Browser message payload.
 * @param attempt - The outstanding attempt identifier.
 * @returns True for a matching completion message.
 */
function isCompletion(value: unknown, attempt: string): value is CompletionMessage {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Partial<CompletionMessage>
  return candidate.channel === OAUTH_COMPLETE_CHANNEL
    && candidate.type === 'complete'
    && candidate.attempt === attempt
    && (candidate.status === 'success' || candidate.status === 'error')
}

/**
 * Complete one popup sign-in.
 *
 * The opener validates both the message origin and the originating window for
 * `postMessage`, and correlates the attempt on the same-origin broadcast
 * fallback used when a provider severs the opener relationship. Every listener
 * and timer is released when the attempt settles.
 * @param options - Caller options.
 * @param attempt - The outstanding attempt identifier.
 * @returns The observed outcome.
 */
function popupSignIn(options: SignInOptions, attempt: string): Promise<SignInResult> {
  let popup: Window | null
  try {
    const features = options.popupFeatures ?? DEFAULT_POPUP_FEATURES
    popup = window.open(loginURL(options, attempt), `basis-oauth-${attempt}`, features)
  } catch {
    return Promise.resolve({ status: 'blocked' })
  }
  if (popup === null) return Promise.resolve({ status: 'blocked' })

  return new Promise<SignInResult>(resolve => {
    let settled = false
    let channel: BroadcastChannel | undefined

    /**
     * Settle the attempt exactly once and release every listener and timer.
     * @param result - The observed outcome.
     */
    const finish = (result: SignInResult): void => {
      if (settled) return
      settled = true
      window.removeEventListener('message', onMessage)
      window.removeEventListener('focus', onFocus)
      if (interval !== undefined) clearInterval(interval)
      if (timeout !== undefined) clearTimeout(timeout)
      channel?.close()
      if (result.status === 'complete' || result.status === 'failed') {
        try {
          popup?.close()
        } catch {
          // A provider may sever the opener relationship; the completion surface closes itself.
        }
      }
      resolve(result)
    }

    /**
     * Accept one completion payload and settle the attempt.
     * @param value - Browser message payload.
     * @param source - Originating window for `postMessage`, when available.
     */
    const accept = (value: unknown, source?: MessageEventSource | null): void => {
      if (!isCompletion(value, attempt)) return
      if (source !== undefined && source !== popup) return
      finish(value.status === 'success'
        ? { status: 'complete' }
        : { reason: value.reason ?? 'provider_failed', status: 'failed' })
    }

    /**
     * Validate and accept one cross-window completion message.
     * @param event - The browser message event.
     */
    const onMessage = (event: MessageEvent): void => {
      if (event.origin !== window.location.origin) return
      accept(event.data, event.source)
    }

    /**
     * Observe a popup the reader closed before it reported completion.
     */
    const onFocus = (): void => {
      if (popup?.closed === true) finish({ status: 'cancelled' })
    }

    window.addEventListener('message', onMessage)
    window.addEventListener('focus', onFocus)
    const interval = setInterval(onFocus, CLOSED_CHECK_MS)
    const timeout = setTimeout(() => finish({ status: 'cancelled' }), ATTEMPT_MAX_AGE_MS)
    if (typeof BroadcastChannel === 'function') {
      channel = new BroadcastChannel(OAUTH_COMPLETE_CHANNEL)
      channel.onmessage = event => accept(event.data)
    }
  })
}
