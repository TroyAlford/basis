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

/**
 * How long a closed or unobservable popup may still deliver its correlated
 * completion before the attempt is reported as unverified. This is the bounded
 * opportunity for a same-origin broadcast; it is not authentication polling.
 */
const COMPLETION_GRACE_MS = 2_000

/** The accepted provider-failure reason shape. */
const REASON_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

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
 *
 * `unverified` means the popup became closed or unobservable before a
 * correlated completion arrived. Offer the explicit top-level fallback; do not
 * report cancellation or success.
 */
export type SignInResult =
  | { readonly status: 'blocked' }
  | { readonly status: 'cancelled' }
  | { readonly status: 'complete' }
  | { readonly status: 'expired' }
  | { readonly reason: string, readonly status: 'failed' }
  | { readonly status: 'redirected' }
  | { readonly status: 'unverified' }

/**
 * One in-flight or completed sign-in request.
 *
 * `result` observes the attempt. `acknowledge()` closes the completion surface
 * only after the application has revalidated its server session; without it,
 * the popup leaves a usable continuation page open. `cancel()` explicitly
 * abandons an unsettled attempt.
 */
export interface SignInHandle {
  /** Close the completion surface after the application revalidates. */
  acknowledge(): void,
  /** Abandon an unsettled attempt and release its resources. */
  cancel(): void,
  /** The observed outcome. */
  readonly result: Promise<SignInResult>,
}

/** One validated completion message from the Basis completion surface. */
interface CompletionMessage {
  readonly attempt: string,
  readonly channel: typeof OAUTH_COMPLETE_CHANNEL,
  readonly reason?: string,
  readonly status: 'error' | 'success',
  readonly type: 'complete',
}

/** One acknowledgement sent to the completion surface. */
interface AcknowledgedMessage {
  readonly attempt: string,
  readonly channel: typeof OAUTH_COMPLETE_CHANNEL,
  readonly type: 'ack',
}

/**
 * The outstanding popup attempt in this document, if any.
 *
 * The server keeps one state/return/popup cookie set per round trip, so a
 * second concurrent attempt would overwrite the first. Repeat calls reuse the
 * outstanding handle; callers cancel it before starting a different
 * presentation.
 */
let outstanding: SignInHandle | null = null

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
 * inside the caller's user gesture. A popup attempt reports one outcome and
 * remains available for `acknowledge()` until the application closes it, the
 * caller cancels it, or the attempt expires.
 * @param options - Presentation, destination, and endpoint overrides.
 * @returns The in-flight request handle.
 */
export function signIn(options: SignInOptions = {}): SignInHandle {
  if (outstanding !== null) return outstanding
  const mode = options.mode ?? 'auto'
  const usePopup = mode === 'popup' || (mode === 'auto' && embedded())
  if (!usePopup) {
    window.location.assign(loginURL(options, null))
    return settled({ status: 'redirected' })
  }
  const handle = popupSignIn(options, randomAttempt())
  if (handle !== null) outstanding = handle
  return handle ?? settled({ status: 'blocked' })
}

/**
 * A handle that already settled and owns no browser resources.
 * @param result - The settled outcome.
 * @returns The inert handle.
 */
function settled(result: SignInResult): SignInHandle {
  return {
    acknowledge: (): void => undefined,
    cancel: (): void => undefined,
    result: Promise.resolve(result),
  }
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
    && typeof candidate.attempt === 'string'
    && candidate.attempt === attempt
    && (candidate.status === 'success' || candidate.status === 'error')
    && (
      candidate.reason === undefined
      || (typeof candidate.reason === 'string' && REASON_PATTERN.test(candidate.reason))
    )
}

/**
 * Complete one popup sign-in.
 *
 * The opener validates both the message origin and the originating window for
 * `postMessage`, and correlates the attempt on the same-origin broadcast
 * fallback used when a provider severs the opener relationship. A closed or
 * unobservable popup is not treated as cancellation: it gets a bounded chance
 * to deliver its correlated completion before the attempt is reported
 * unverified. Every listener, timer, and channel is released when the attempt
 * is acknowledged, cancelled, or expires.
 * @param options - Caller options.
 * @param attempt - The outstanding attempt identifier.
 * @returns The in-flight handle, or null when the popup was blocked.
 */
function popupSignIn(options: SignInOptions, attempt: string): SignInHandle | null {
  let popup: Window | null
  try {
    const features = options.popupFeatures ?? DEFAULT_POPUP_FEATURES
    popup = window.open(loginURL(options, attempt), `basis-oauth-${attempt}`, features)
  } catch {
    return null
  }
  if (popup === null) return null

  let resolveResult!: (result: SignInResult) => void
  const result = new Promise<SignInResult>(resolve => { resolveResult = resolve })
  let settledResult = false
  let released = false
  let grace: ReturnType<typeof setTimeout> | null = null
  let deadline: ReturnType<typeof setTimeout> | null = null
  let channel: BroadcastChannel | null = null

  /**
   * Detach the observer listeners without closing the acknowledgement channel.
   */
  const detach = (): void => {
    window.removeEventListener('message', onMessage)
    window.removeEventListener('focus', onClosed)
    document.removeEventListener('visibilitychange', onVisibility)
  }

  /**
   * Settle the observed outcome exactly once.
   * @param outcome - The observed outcome.
   */
  const settle = (outcome: SignInResult): void => {
    if (settledResult) return
    settledResult = true
    if (grace !== null) {
      clearTimeout(grace)
      grace = null
    }
    resolveResult(outcome)
    if (outcome.status !== 'complete' && outcome.status !== 'failed') release()
    else detach()
  }

  /**
   * Release every listener, timer, and channel owned by the attempt.
   */
  const release = (): void => {
    if (released) return
    released = true
    detach()
    if (grace !== null) {
      clearTimeout(grace)
      grace = null
    }
    if (deadline !== null) {
      clearTimeout(deadline)
      deadline = null
    }
    channel?.close()
    channel = null
    if (outstanding === handle) outstanding = null
  }

  /**
   * Accept one correlated completion payload.
   * @param value - Browser message payload.
   * @param source - Originating window for `postMessage`, when available.
   */
  const accept = (value: unknown, source?: MessageEventSource | null): void => {
    if (!isCompletion(value, attempt)) return
    if (source !== undefined && source !== popup) return
    settle(value.status === 'success'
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
   * Observe a popup that became closed or unobservable.
   *
   * A provider may sever the `WindowProxy` with `Cross-Origin-Opener-Policy`,
   * so `closed` is not proof that the reader cancelled. Keep the correlated
   * channel available for a bounded grace before reporting the attempt
   * unverified.
   */
  const onClosed = (): void => {
    if (settledResult) return
    if (popup?.closed !== true) return
    if (grace !== null) return
    grace = setTimeout(() => {
      grace = null
      settle({ status: 'unverified' })
    }, COMPLETION_GRACE_MS)
  }

  /** Observe the document becoming visible again. */
  const onVisibility = (): void => {
    if (document.visibilityState === 'visible') onClosed()
  }

  /**
   * Acknowledge the completion surface after server revalidation and close it.
   */
  const acknowledge = (): void => {
    if (!settledResult) return
    const message: AcknowledgedMessage = {
      attempt,
      channel: OAUTH_COMPLETE_CHANNEL,
      type: 'ack',
    }
    try {
      popup?.postMessage(message, window.location.origin)
    } catch {
      // A provider may sever the opener relationship; the same-origin channel carries the ack.
    }
    try {
      channel?.postMessage(message)
    } catch {
      // A partitioned or closed channel is an unavailable transport, not a failure.
    }
    try {
      popup?.close()
    } catch {
      // A provider may sever the opener relationship; the completion surface closes itself.
    }
    release()
  }

  /**
   * Abandon an unsettled attempt and close its window.
   */
  const cancel = (): void => {
    const unsettled = !settledResult
    if (unsettled) settle({ status: 'cancelled' })
    try {
      popup?.close()
    } catch {
      // Closing is best-effort; the attempt is settled either way.
    }
    release()
  }

  const handle: SignInHandle = { acknowledge, cancel, result }

  window.addEventListener('message', onMessage)
  window.addEventListener('focus', onClosed)
  document.addEventListener('visibilitychange', onVisibility)
  if (typeof BroadcastChannel === 'function') {
    try {
      channel = new BroadcastChannel(OAUTH_COMPLETE_CHANNEL)
      channel.onmessage = event => accept(event.data)
    } catch {
      channel = null
    }
  }
  deadline = setTimeout(() => {
    const expired = !settledResult
    if (expired) settle({ status: 'expired' })
    if (expired) {
      try {
        popup?.close()
      } catch {
        // The window is already unavailable.
      }
    }
    release()
  }, ATTEMPT_MAX_AGE_MS)

  return handle
}
