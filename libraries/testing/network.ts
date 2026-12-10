import type { Page } from 'playwright'
import { EXECUTION_HEADER } from '../server/source/ExecutionAssociation'

/** A response a {@link NetworkOptions.stubs} entry fulfils with. */
export interface StubResponse {
  /** Response body. */
  body: string,
  /** Response content type. Defaults to `text/javascript`. */
  contentType?: string,
}

/** One transactional E2E execution association applied only to its application origin. */
export interface NetworkExecution {
  /** Application origin whose requests carry the association. */
  readonly origin: string,
  /** Opaque association token. */
  readonly token: string,
}

/** Network policy for a page. */
export interface NetworkOptions {
  /** Extra hostnames allowed through; loopback and Google Fonts are always allowed. */
  allow?: string[],
  /** Fulfil these external URLs locally instead of blocking them. */
  stubs?: Record<string, StubResponse | string>,
}

/**
 * Hosts every test may reach, in addition to loopback.
 *
 * Google Fonts serves the type the Basis docs are designed around. Allowing it
 * by default renders text with the real web fonts instead of falling back to
 * whatever `sans-serif`/`monospace` resolves to on the host, which differs
 * between machines and made snapshots host-dependent. Consumers get the same
 * deterministic type without maintaining an allow-list of their own.
 */
export const DEFAULT_ALLOWED_HOSTS = [
  'fonts.googleapis.com',
  'fonts.gstatic.com',
]

/**
 * Decide whether a request may reach the network.
 *
 * Loopback and {@link DEFAULT_ALLOWED_HOSTS} are always reachable; callers may
 * add more through {@link NetworkOptions.allow}.
 * @param url - The request URL.
 * @param options - Allowed hosts and stubs.
 * @returns True when the request may proceed.
 */
export const isRequestAllowed = (url: string, options: NetworkOptions = {}): boolean => {
  const allowed = new Set(['127.0.0.1', 'localhost', ...DEFAULT_ALLOWED_HOSTS, ...(options.allow ?? [])])
  try {
    return allowed.has(new URL(url).hostname)
  } catch {
    return false
  }
}

/** HTTP statuses that carry a redirect. `304 Not Modified` is not one. */
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308])

/** Maximum same-origin asset-version redirects one request may traverse. */
const MAX_ASSET_REDIRECTS = 5

/** The fail-closed response for a redirect this transaction cannot replay. */
const UNSUPPORTED_REDIRECT = 'Basis: unsupported redirect in transactional E2E visits'

/**
 * Whether an HTTP status is an actual redirect.
 * @param status - The response status.
 * @returns True for a redirect status, false for responses such as `304`.
 */
const isRedirectStatus = (status: number): boolean => REDIRECT_STATUSES.has(status)

/**
 * Resolve the next same-origin asset-version redirect.
 *
 * Basis serves an unversioned or stale asset with a `307` to the same asset
 * path carrying a new `v` query. Only that exact producer contract is replayable
 * inside a transactional visit; other redirect statuses, application redirects,
 * cross-origin targets, path/query/credential/fragment changes, and responses
 * without a changed nonempty version remain unsupported.
 * @param status - The response status.
 * @param location - The response `Location` header, when present.
 * @param requestUrl - The URL that produced the response.
 * @param origin - The application origin allowed to receive the association.
 * @returns The validated target, or null when the redirect is unsupported.
 */
export function assetVersionRedirect(
  status: number,
  location: string | null,
  requestUrl: string,
  origin: string,
): URL | null {
  if (status !== 307) return null
  if (!location) return null

  let current: URL
  let target: URL
  try {
    current = new URL(requestUrl)
    target = new URL(location, current)
  } catch {
    return null
  }

  if (current.origin !== origin || target.origin !== origin) return null
  if (!target.pathname.startsWith('/assets/')) return null
  if (target.pathname !== current.pathname) return null
  if (target.username !== current.username || target.password !== current.password) return null
  if (target.hash !== current.hash) return null

  const versions = target.searchParams.getAll('v')
  if (versions.length !== 1) return null
  const version = versions[0]
  if (version === undefined || version.length === 0) return null
  if (version === current.searchParams.get('v')) return null

  const otherParameters = (query: URLSearchParams): string => [...query.entries()]
    .filter(([key]) => key !== 'v')
    .map(([key, value]) => new URLSearchParams([[key, value]]).toString())
    .sort()
    .join('&')
  if (otherParameters(target.searchParams) !== otherParameters(current.searchParams)) return null
  return target
}

/**
 * Make a page deterministic.
 *
 * Every request is blocked unless it targets loopback, Google Fonts, or an
 * allowed host, so a snapshot cannot silently depend on a CDN while still
 * rendering the real web type; a request listed in `stubs` is fulfilled locally
 * instead. Registration order is deliberate: the catch-all is installed first,
 * so a later stub wins for the URLs it matches.
 * @param page - The page to constrain.
 * @param options - Allowed hosts and stubs.
 * @param execution - Optional same-origin transactional execution association.
 */
export async function installNetwork(
  page: Page,
  options: NetworkOptions = {},
  execution?: NetworkExecution,
): Promise<void> {
  const origin = execution?.origin.replace(/\/$/, '')
  await page.route('**', async route => {
    const request = route.request()
    const requestUrl = request.url()
    if (execution && origin !== undefined && new URL(requestUrl).origin === origin) {
      const headers = {
        ...request.headers(),
        [EXECUTION_HEADER]: execution.token,
      }
      let currentUrl = new URL(requestUrl).href
      const visited = new Set([currentUrl])
      let response = await route.fetch({ headers, maxRedirects: 0 })
      while (isRedirectStatus(response.status())) {
        const target = assetVersionRedirect(
          response.status(),
          response.headers().location ?? null,
          currentUrl,
          origin,
        )
        if (
          target === null
          || visited.has(target.href)
          || visited.size > MAX_ASSET_REDIRECTS
        ) {
          await route.fulfill({
            body: UNSUPPORTED_REDIRECT,
            contentType: 'text/plain',
            status: 501,
          })
          return
        }
        visited.add(target.href)
        currentUrl = target.href
        response = await route.fetch({
          headers,
          maxRedirects: 0,
          url: currentUrl,
        })
      }
      await route.fulfill({ response })
      return
    }
    if (isRequestAllowed(requestUrl, options)) await route.continue()
    else await route.abort()
  })

  for (const [url, response] of Object.entries(options.stubs ?? {})) {
    const stub = typeof response === 'string' ? { body: response } : response
    await page.route(url, route => route.fulfill({
      body: stub.body,
      contentType: stub.contentType ?? 'text/javascript',
      status: 200,
    }))
  }
}
