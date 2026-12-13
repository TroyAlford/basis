/**
 * A provider-agnostic OAuth authorization-code flow built on {@link Identity}.
 *
 * The flow owns the parts every provider shares — a CSRF state cookie, the
 * authorize redirect, the callback's code exchange and user resolution, and
 * the session cookie — while the provider specifics stay with the caller:
 * `authorize`, `exchange`, and `identity` are injected, and credentials come
 * from the {@link Identity} capability. A consumer therefore wires any OAuth
 * provider (Discord, GitHub, Google, …) without reimplementing the dance.
 *
 * Failures never log a code, token, or credential; they return a small JSON
 * error.
 */

import { readCookie, serializeCookie } from '../../oauth/cookies'
import type { Identity, IdentityCredentials } from '../../oauth/identity'
import { IDENTITY_CREDENTIALS } from '../../oauth/identity'
import type { ILogger } from '../../utilities'

/** Cookie holding the CSRF state for one authorization round trip. */
const STATE_COOKIE = 'basis_oauth_state'

/** Cookie holding the validated post-login destination. */
const RETURN_TO_COOKIE = 'basis_oauth_return_to'

/** Cookie holding the correlation attempt for one popup authorization. */
const POPUP_COOKIE = 'basis_oauth_popup'

/** The same-origin completion surface used by popup authorization. */
const COMPLETION_PATH = '/api/oauth/complete'

/** The attempt identifier shape accepted from the browser sign-in helper. */
const POPUP_ATTEMPT = /^[A-Za-z0-9_-]{8,128}$/

/** How long an authorization round trip has to finish. */
const STATE_MAX_AGE_SECONDS = 600

/** Optional verified profile returned alongside a provider subject. */
export interface OAuthIdentity {
  /** Human-readable display name. */
  readonly displayName?: string,
  /** Verified email address. */
  readonly email?: string,
  /** Stable provider subject. */
  readonly subject: string,
}

/** Options accepted by {@link OAuth}. */
export interface OAuthOptions {
  /**
   * Build the provider authorize URL for a state value, using the client
   * credentials. Called on login; the caller closes over its provider's
   * endpoint and scopes, and uses the request for the redirect URI when the
   * application answers on more than one host.
   */
  authorize: (state: string, credentials: IdentityCredentials, request?: Request) => string,
  /** Optional shared domain for the one-shot state and return cookies. */
  cookieDomain?: string,
  /**
   * Exchange an authorization code for an access token, or `null` on failure.
   * Called on callback with the client credentials and the callback request.
   */
  exchange: (code: string, credentials: IdentityCredentials, request?: Request) => Promise<string | null>,
  /**
   * Resolve the provider subject and optional profile from an access token, or
   * `null` on failure. Called on callback.
   */
  identity: (accessToken: string) => Promise<string | OAuthIdentity | null>,
  /** Optional logger for flow failures. */
  logger?: ILogger,
  /** Fallback destination when a request has no valid `returnTo`. Defaults to `/`. */
  returnTo?: string,
  /**
   * Explicit domains that may receive cross-host return targets, including their
   * subdomains. Omit to allow only the request's own origin.
   */
  returnToDomains?: readonly string[],
  /** The identity cookie capability used to sign the session in and out. */
  session: Identity,
  /** State cookie lifetime in seconds. Defaults to 600. */
  stateMaxAgeSeconds?: number,
  /**
   * Trust `X-Forwarded-Host` and `X-Forwarded-Proto` from an ingress that
   * overwrites them. Defaults to false; forwarded headers never expand the
   * destination allowlist on their own.
   */
  trustForwardedOrigin?: boolean,
}

/**
 * The provider-agnostic OAuth authorization-code flow.
 *
 * `login`, `callback`, and `logout` return responses a Basis server can route
 * to; `session` reads the verified user id for any request.
 */
export class OAuth {
  #options: OAuthOptions

  /**
   * Build the flow.
   * @param options - Provider seams, the session capability, and optional policy.
   */
  constructor(options: OAuthOptions) {
    this.#options = options
  }

  /**
   * Begin a sign-in: set the CSRF state cookie and redirect to the provider.
   * @param request - The login request, when routed through a server.
   * @returns A redirect to the provider authorize URL.
   */
  login(request?: Request): Response {
    const state = Array.from(
      crypto.getRandomValues(new Uint8Array(16)),
      byte => byte.toString(16).padStart(2, '0'),
    ).join('')
    const search = request ? new URL(request.url).searchParams : null
    const popup = search?.get('popup') ?? null
    if (popup !== null && !POPUP_ATTEMPT.test(popup)) {
      return new Response(JSON.stringify({ error: 'invalid_popup' }), {
        headers: { 'Content-Type': 'application/json' },
        status: 400,
      })
    }
    const returnTarget = search?.get('returnTo') ?? null
    let returnTo: string | null = null
    if (returnTarget !== null && request) {
      returnTo = safeReturnTo(
        returnTarget,
        request,
        this.#options.returnToDomains,
        this.#options.trustForwardedOrigin ?? false,
      )
    }
    const headers = new Headers({ Location: this.#options.authorize(state, this.#credentials(), request) })
    headers.append('Set-Cookie', serializeCookie(STATE_COOKIE, state, this.#cookieOptions()))
    headers.append('Set-Cookie', serializeCookie(
      RETURN_TO_COOKIE,
      returnTo === null ? '' : encodeURIComponent(returnTo),
      this.#cookieOptions(returnTo === null ? 0 : this.#stateMaxAge()),
    ))
    headers.append('Set-Cookie', serializeCookie(
      POPUP_COOKIE,
      popup ?? '',
      this.#cookieOptions(popup === null ? 0 : this.#stateMaxAge()),
    ))
    return new Response(null, { headers, status: 302 })
  }

  /**
   * Finish a sign-in: verify the state, exchange the code, resolve the user id,
   * and set the identity cookie before redirecting back to the application.
   * @param request - The provider's callback request.
   * @returns A redirect on success, or a JSON error when the round trip fails.
   */
  async callback(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const code = url.searchParams.get('code')
    const state = url.searchParams.get('state')
    const expected = readCookie(request.headers.get('cookie'), STATE_COOKIE)
    const popup = this.#popupAttempt(request)

    if (code === null || state === null || expected === null || !sameState(state, expected)) {
      let reason = 'state_mismatch'
      if (code === null) reason = 'missing_code'
      else if (state === null) reason = 'missing_state'
      else if (expected === null) reason = 'missing_state_cookie'
      this.#options.logger?.info(`oauth invalid_state: ${reason}`)
      return this.#fail(request, 'invalid_state', 400, undefined, popup, reason)
    }

    let accessToken: string | null
    try {
      accessToken = await this.#options.exchange(code, this.#credentials(), request)
    } catch (error) {
      return this.#fail(request, 'exchange_failed', 401, error, popup)
    }
    if (accessToken === null) return this.#fail(request, 'exchange_failed', 401, undefined, popup)

    let identity: string | OAuthIdentity | null
    try {
      identity = await this.#options.identity(accessToken)
    } catch (error) {
      return this.#fail(request, 'identity_failed', 401, error, popup)
    }
    const userId = typeof identity === 'string' ? identity : identity?.subject ?? null
    if (userId === null) return this.#fail(request, 'identity_failed', 401, undefined, popup)

    const returnTo = safeReturnTo(
      decodeReturnTo(readCookie(request.headers.get('cookie'), RETURN_TO_COOKIE)),
      request,
      this.#options.returnToDomains,
      this.#options.trustForwardedOrigin ?? false,
    ) ?? this.#options.returnTo ?? '/'
    const headers = new Headers({
      Location: popup === null
        ? returnTo
        : this.#completionURL(popup, 'success', undefined, returnTo),
    })
    this.#clearRoundTrip(headers)
    this.#options.session.set(request, headers, userId)
    return new Response(null, { headers, status: 302 })
  }

  /**
   * End the session by clearing the identity cookie at its configured scope.
   * @param request - The incoming request.
   * @returns A redirect back to the application.
   */
  logout(request: Request): Response {
    const returnTo = safeReturnTo(
      new URL(request.url).searchParams.get('returnTo'),
      request,
      this.#options.returnToDomains,
      this.#options.trustForwardedOrigin ?? false,
    ) ?? this.#options.returnTo ?? '/'
    const headers = new Headers({ Location: returnTo })
    this.#options.session.set(request, headers, null)
    return new Response(null, { headers, status: 302 })
  }

  /**
   * Read the verified user id for a request.
   * @param request - The incoming request.
   * @returns The user id, or `null` when the request is anonymous.
   */
  session(request: Request): string | null {
    return this.#options.session.get(request)
  }

  /**
   * The Basis-owned same-origin surface a popup returns to.
   *
   * The page reports completion to the originating window and closes only
   * after the originating application acknowledges that it revalidated its
   * server session. It carries no credentials, code, token, or session value.
   * Its only navigation target is validated through the same return-destination
   * contract as the login and callback flows and rendered server-side.
   * @param request - The completion request.
   * @returns The completion page.
   */
  completion(request: Request): Response {
    const returnTo = safeReturnTo(
      new URL(request.url).searchParams.get('returnTo'),
      request,
      this.#options.returnToDomains,
      this.#options.trustForwardedOrigin ?? false,
    ) ?? '/'
    return new Response(COMPLETION_PAGE.replace('__RETURN_TO__', () => escapeHTMLAttribute(returnTo)), {
      headers: {
        'Cache-Control': 'no-store',
        'Content-Security-Policy': [
          "default-src 'none'",
          "script-src 'unsafe-inline'",
          "style-src 'unsafe-inline'",
          "base-uri 'none'",
          "form-action 'none'",
          "frame-ancestors 'none'",
        ].join('; '),
        'Content-Type': 'text/html; charset=utf-8',
        'Referrer-Policy': 'no-referrer',
        'X-Frame-Options': 'DENY',
      },
      status: 200,
    })
  }

  /**
   * The resolved client credentials the flow hands to the provider seams.
   * @returns The client id and secret.
   */
  #credentials(): IdentityCredentials {
    return this.#options.session[IDENTITY_CREDENTIALS]()
  }

  /**
   * Build the failure response for one callback attempt.
   *
   * A popup attempt returns to the same-origin completion surface so the popup
   * can report failure and close; an ordinary attempt keeps the JSON failure.
   * @param request - The callback request.
   * @param reason - Machine-readable error code.
   * @param status - HTTP status for the JSON failure.
   * @param cause - Optional underlying error, logged but never returned.
   * @param popup - Correlation attempt, or null for a top-level flow.
   * @param detail - Specific completion reason; defaults to the error code.
   * @returns The redirect or JSON error response.
   */
  #fail(
    request: Request,
    reason: string,
    status: number,
    cause: unknown,
    popup: string | null,
    detail: string = reason,
  ): Response {
    if (popup === null) return this.#failure(reason, status, cause)
    if (cause !== undefined) {
      const message = cause instanceof Error ? cause.message : String(cause)
      this.#options.logger?.error(`oauth ${reason}: ${message}`)
    }
    const returnTo = safeReturnTo(
      decodeReturnTo(readCookie(request.headers.get('cookie'), RETURN_TO_COOKIE)),
      request,
      this.#options.returnToDomains,
      this.#options.trustForwardedOrigin ?? false,
    ) ?? this.#options.returnTo ?? '/'
    const headers = new Headers({
      Location: this.#completionURL(popup, 'error', detail, returnTo),
    })
    this.#clearRoundTrip(headers)
    return new Response(null, { headers, status: 302 })
  }

  /**
   * Read the correlation attempt for a popup authorization round trip.
   * @param request - The callback request.
   * @returns The validated attempt, or null for an ordinary flow.
   */
  #popupAttempt(request: Request): string | null {
    const value = readCookie(request.headers.get('cookie'), POPUP_COOKIE)
    return value !== null && POPUP_ATTEMPT.test(value) ? value : null
  }

  /**
   * Build a same-origin relative URL for the completion surface.
   * @param attempt - Correlation attempt.
   * @param status - Completion status.
   * @param reason - Failure reason, when applicable.
   * @param returnTo - Validated application target, when applicable.
   * @returns The relative completion URL.
   */
  #completionURL(
    attempt: string,
    status: 'error' | 'success',
    reason?: string,
    returnTo?: string,
  ): string {
    const query = new URLSearchParams({ attempt, status })
    if (reason !== undefined) query.set('reason', reason)
    if (returnTo !== undefined) query.set('returnTo', returnTo)
    return `${COMPLETION_PATH}?${query.toString()}`
  }

  /**
   * Clear every one-shot OAuth cookie on a response.
   * @param headers - Response headers receiving the `Set-Cookie` values.
   */
  #clearRoundTrip(headers: Headers): void {
    headers.append('Set-Cookie', serializeCookie(STATE_COOKIE, '', this.#cookieOptions(0)))
    headers.append('Set-Cookie', serializeCookie(RETURN_TO_COOKIE, '', this.#cookieOptions(0)))
    headers.append('Set-Cookie', serializeCookie(POPUP_COOKIE, '', this.#cookieOptions(0)))
  }

  /**
   * Build a failure response, clearing the one-shot OAuth cookies.
   * @param reason - Machine-readable error code.
   * @param status - HTTP status.
   * @param cause - Optional underlying error, logged but never returned.
   * @returns The JSON error response.
   */
  #failure(reason: string, status: number, cause?: unknown): Response {
    if (cause !== undefined) {
      const message = cause instanceof Error ? cause.message : String(cause)
      this.#options.logger?.error(`oauth ${reason}: ${message}`)
    }
    const headers = new Headers({ 'Content-Type': 'application/json' })
    this.#clearRoundTrip(headers)
    return new Response(JSON.stringify({ error: reason }), { headers, status })
  }

  /**
   * The configured state lifetime.
   * @returns Lifetime in seconds.
   */
  #stateMaxAge(): number {
    return this.#options.stateMaxAgeSeconds ?? STATE_MAX_AGE_SECONDS
  }

  /**
   * Cookie attributes for the one-shot state and return cookies.
   * @param maxAgeSeconds - Lifetime in seconds.
   * @returns Cookie options, including the configured shared domain.
   */
  #cookieOptions(maxAgeSeconds = this.#stateMaxAge()): { domain?: string, maxAgeSeconds: number } {
    return this.#options.cookieDomain
      ? { domain: this.#options.cookieDomain, maxAgeSeconds }
      : { maxAgeSeconds }
  }
}

/**
 * Decode a stored return target, rejecting malformed values.
 * @param value - Encoded cookie value, or `null`.
 * @returns The decoded target, or `null`.
 */
function decodeReturnTo(value: string | null): string | null {
  if (value === null) return null
  try {
    return decodeURIComponent(value)
  } catch {
    return null
  }
}

/**
 * Resolve the public request origin after a reverse proxy.
 * @param request - The incoming request.
 * @param trustForwardedOrigin - Whether the ingress is trusted to overwrite forwarding headers.
 * @returns The request URL with forwarded host and protocol, when trusted.
 */
function publicRequestURL(request: Request, trustForwardedOrigin: boolean): URL {
  const url = new URL(request.url)
  if (!trustForwardedOrigin) return url

  const host = firstHeader(request, 'x-forwarded-host') ?? request.headers.get('host')
  const protocol = firstHeader(request, 'x-forwarded-proto')?.toLowerCase()
  if (host) {
    try {
      const publicHost = new URL(`http://${host}`)
      url.hostname = publicHost.hostname
      url.port = publicHost.port
    } catch {
      // Keep the request URL when a proxy supplies an invalid host.
    }
  }
  if (protocol === 'http' || protocol === 'https') url.protocol = `${protocol}:`
  return url
}

/**
 * Read the first value of a comma-separated request header.
 * @param request - The incoming request.
 * @param name - Header name.
 * @returns The first trimmed value, or null.
 */
function firstHeader(request: Request, name: string): string | null {
  const value = request.headers.get(name)
  return value?.split(',')[0]?.trim() || null
}

/**
 * Accept a relative path on the current origin, or an absolute URL on the
 * current origin or an explicitly trusted application domain.
 * @param value - Candidate return target.
 * @param request - The login, callback, or logout request.
 * @param domains - Explicit trusted domains, including their subdomains.
 * @param trustForwardedOrigin - Whether forwarding headers define the public protocol and port.
 * @returns A safe path or absolute URL, or `null` when the candidate is unsafe.
 */
function safeReturnTo(
  value: string | null,
  request: Request,
  domains: readonly string[] = [],
  trustForwardedOrigin = false,
): string | null {
  if (value === null || value === '' || value.includes('\\')) return null
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code <= 0x20 || code === 0x7f) return null
  }

  const internal = new URL(request.url)
  const publicOrigin = publicRequestURL(request, trustForwardedOrigin)
  let target: URL
  try {
    target = new URL(value, publicOrigin)
  } catch {
    return null
  }

  if (target.username !== '' || target.password !== '') return null
  if (value.startsWith('/')) {
    if (target.pathname.startsWith('//')) return null
    return target.origin === publicOrigin.origin
      ? `${target.pathname}${target.search}${target.hash}`
      : null
  }

  if (target.origin === internal.origin) return target.href
  if (target.protocol !== publicOrigin.protocol || target.port !== publicOrigin.port) return null
  return isTrustedReturnHost(target.hostname, domains) ? target.href : null
}

/**
 * Whether a target host is one of the explicitly trusted domains or its subdomains.
 * @param hostname - Target hostname.
 * @param domains - Explicit trusted domains.
 * @returns True when the target host is trusted.
 */
function isTrustedReturnHost(hostname: string, domains: readonly string[]): boolean {
  const candidate = hostname.toLowerCase()
  return domains.some(domain => {
    const trusted = domain.trim().toLowerCase().replace(/^\./, '')
    return trusted.length > 0 && (candidate === trusted || candidate.endsWith(`.${trusted}`))
  })
}

/**
 * Escape one value for an HTML attribute.
 * @param value - Attribute value.
 * @returns The escaped value.
 */
function escapeHTMLAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/**
 * Compare two state values without leaking where they differ.
 * @param a - One value.
 * @param b - The other.
 * @returns True when they are equal.
 */
function sameState(a: string, b: string): boolean {
  const left = new TextEncoder().encode(a)
  const right = new TextEncoder().encode(b)
  if (left.length !== right.length) return false
  let diff = 0
  for (let index = 0; index < left.length; index++) diff |= (left[index] ?? 0) ^ (right[index] ?? 0)
  return diff === 0
}

/**
 * The same-origin completion page returned to a popup.
 *
 * It reports the attempt and status to the originating window, offers the
 * validated application link, and closes only after the originating
 * application acknowledges that it revalidated its server session. It never
 * reads or transmits the session cookie, an authorization code, or a provider
 * token. Its wording is neutral: the server session is the authority.
 */
const COMPLETION_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign-in</title>
<style>
:root { color-scheme: light dark; }
body {
  margin: 0;
  min-height: 100vh;
  display: grid;
  place-items: center;
  padding: 2rem;
  font: 16px/1.5 system-ui, sans-serif;
}
main { max-width: 28rem; text-align: center; }
a, button { font: inherit; }
a { display: inline-block; margin-top: 1rem; }
button { margin-top: 1rem; padding: 0.5rem 1rem; }
</style>
</head>
<body>
<main>
<h1>Sign-in</h1>
<p>You can return to the application.</p>
<p><a id="continue" href="__RETURN_TO__">Return to the application</a></p>
<button id="close" type="button">Close window</button>
</main>
<script>
(() => {
  const query = new URLSearchParams(location.search)
  const attemptPattern = /^[A-Za-z0-9_-]{8,128}$/
  const reasonPattern = /^[A-Za-z0-9_-]{1,64}$/
  const rawAttempt = query.get('attempt') ?? ''
  const attempt = attemptPattern.test(rawAttempt) ? rawAttempt : ''
  const rawStatus = query.get('status')
  const status = rawStatus === 'success' ? 'success' : (rawStatus === 'error' ? 'error' : null)
  const rawReason = query.get('reason') ?? ''
  const reason = reasonPattern.test(rawReason) ? rawReason : undefined
  if (attempt !== '' && status !== null) {
    const message = {
      attempt,
      channel: 'basis-oauth',
      reason: status === 'success' ? undefined : (reason ?? 'provider_failed'),
      status,
      type: 'complete',
    }
    try {
      if (window.opener !== null) window.opener.postMessage(message, location.origin)
    } catch {}
    try {
      if (typeof BroadcastChannel === 'function') {
        const channel = new BroadcastChannel('basis-oauth')
        channel.postMessage(message)
        channel.close()
      }
    } catch {}
  }
  const close = () => {
    try {
      window.close()
    } catch {}
  }
  const acknowledge = data => {
    if (typeof data !== 'object' || data === null) return
    if (data.channel !== 'basis-oauth' || data.type !== 'ack' || data.attempt !== attempt) return
    close()
  }
  window.addEventListener('message', event => {
    if (event.origin !== location.origin) return
    if (event.source !== window.opener) return
    acknowledge(event.data)
  })
  if (typeof BroadcastChannel === 'function') {
    try {
      const channel = new BroadcastChannel('basis-oauth')
      channel.onmessage = event => acknowledge(event.data)
    } catch {}
  }
  const button = document.getElementById('close')
  if (button !== null) button.addEventListener('click', close)
})()
</script>
</body>
</html>
`
