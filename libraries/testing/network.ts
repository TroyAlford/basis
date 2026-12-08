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
      let target = requestUrl
      let method = request.method()
      let headers: Record<string, string> = {
        ...request.headers(),
        [EXECUTION_HEADER]: execution.token,
      }
      let body = request.postDataBuffer() ?? undefined
      let response = await route.fetch({
        headers,
        maxRedirects: 0,
        method,
        postData: body,
        url: target,
      })
      for (let redirects = 0; redirects < 5; redirects += 1) {
        const status = response.status()
        if (status < 300 || status >= 400) break
        const location = response.headers().location
        if (location === undefined) break
        const next = new URL(location, target)
        if (next.origin !== origin) break
        const stub = options.stubs?.[next.toString()]
        if (stub !== undefined) {
          const resolved = typeof stub === 'string' ? { body: stub } : stub
          await route.fulfill({
            body: resolved.body,
            contentType: resolved.contentType ?? 'text/javascript',
            status: 200,
          })
          return
        }
        target = next.toString()
        if (status === 303 || ((status === 301 || status === 302) && method === 'POST')) {
          method = 'GET'
          body = undefined
          headers = { ...headers }
          delete headers['content-length']
          delete headers['content-type']
        }
        response = await route.fetch({
          headers,
          maxRedirects: 0,
          method,
          postData: body,
          url: target,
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
