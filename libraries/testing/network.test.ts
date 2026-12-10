import { describe, expect, test } from 'bun:test'
import type { Page } from 'playwright'
import { EXECUTION_HEADER } from '../server/source/ExecutionAssociation'
import { assetVersionRedirect, DEFAULT_ALLOWED_HOSTS, installNetwork, isRequestAllowed } from './network'

describe('network policy', () => {
  test('allows loopback by default', () => {
    expect(isRequestAllowed('http://localhost:3000/app')).toBe(true)
    expect(isRequestAllowed('http://127.0.0.1:3000/app')).toBe(true)
  })

  test('allows Google Fonts by default so text renders the real web type', () => {
    expect(DEFAULT_ALLOWED_HOSTS).toContain('fonts.googleapis.com')
    expect(DEFAULT_ALLOWED_HOSTS).toContain('fonts.gstatic.com')
    expect(isRequestAllowed('https://fonts.googleapis.com/css2?family=Ubuntu')).toBe(true)
    expect(isRequestAllowed('https://fonts.gstatic.com/s/ubuntu/v20/abc.woff2')).toBe(true)
  })

  test('blocks other CDNs by default', () => {
    expect(isRequestAllowed('https://esm.sh/shiki@3.0.0')).toBe(false)
    expect(isRequestAllowed('https://cdn.example.com/thing.js')).toBe(false)
  })

  test('allows extra hosts the caller opts into', () => {
    expect(isRequestAllowed('https://esm.sh/shiki@3.0.0', { allow: ['esm.sh'] })).toBe(true)
  })

  test('blocks a malformed URL', () => {
    expect(isRequestAllowed('not a url')).toBe(false)
  })
})

describe('asset version redirects', () => {
  const origin = 'http://127.0.0.1:3000'
  const request = `${origin}/assets/vendor/vendor.js`

  test('resolves the same asset path carrying a version', () => {
    expect(assetVersionRedirect(307, '/assets/vendor/vendor.js?v=abc', request, origin)?.href)
      .toBe(`${origin}/assets/vendor/vendor.js?v=abc`)
  })

  test('accepts an absolute same-origin location', () => {
    expect(assetVersionRedirect(307, `${request}?v=abc`, request, origin)?.href)
      .toBe(`${request}?v=abc`)
  })

  test('accepts stale-version correction with unchanged non-version parameters', () => {
    const stale = `${request}?v=old&alpha=1&beta=2`
    expect(assetVersionRedirect(
      307,
      '/assets/vendor/vendor.js?beta=2&v=new&alpha=1',
      stale,
      origin,
    )?.href).toBe(`${request}?beta=2&v=new&alpha=1`)
  })

  test('does not treat a not-modified response as a redirect', () => {
    expect(assetVersionRedirect(304, null, request, origin)).toBeNull()
  })

  test('accepts only the asset producer status', () => {
    for (const status of [301, 302, 303, 308]) {
      expect(assetVersionRedirect(status, '/assets/vendor/vendor.js?v=abc', request, origin)).toBeNull()
    }
  })

  test('does not follow application redirects', () => {
    expect(assetVersionRedirect(302, '/api/e2e/labels', request, origin)).toBeNull()
  })

  test('does not follow redirects that change the asset path', () => {
    expect(assetVersionRedirect(307, '/assets/vendor/other.js?v=abc', request, origin)).toBeNull()
  })

  test('does not follow redirects without a version', () => {
    expect(assetVersionRedirect(307, '/assets/vendor/vendor.js', request, origin)).toBeNull()
  })

  test('does not follow an empty or unchanged version', () => {
    expect(assetVersionRedirect(307, '/assets/vendor/vendor.js?v=', request, origin)).toBeNull()
    expect(assetVersionRedirect(
      307,
      '/assets/vendor/vendor.js?v=old',
      `${request}?v=old`,
      origin,
    )).toBeNull()
  })

  test('does not follow changes to non-version query parameters', () => {
    expect(assetVersionRedirect(
      307,
      '/assets/vendor/vendor.js?v=new&size=2',
      `${request}?v=old&size=1`,
      origin,
    )).toBeNull()
    expect(assetVersionRedirect(
      307,
      '/assets/vendor/vendor.js?v=new&size=1',
      `${request}?v=old`,
      origin,
    )).toBeNull()
  })

  test('does not admit ambiguous encoded query parameter boundaries', () => {
    expect(assetVersionRedirect(
      307,
      '/assets/vendor/vendor.js?v=new&a%00b=c',
      `${request}?v=old&a=b%00c`,
      origin,
    )).toBeNull()
  })

  test('accepts unchanged percent-encoded query values across a version update', () => {
    const encoded = '/assets/vendor/vendor.js?v=new&message=a%20b%26c'
    expect(assetVersionRedirect(
      307,
      encoded,
      `${request}?v=old&message=a%20b%26c`,
      origin,
    )?.href).toBe(`${origin}${encoded}`)
  })

  test('does not follow credential or fragment changes', () => {
    expect(assetVersionRedirect(
      307,
      'http://user:secret@127.0.0.1:3000/assets/vendor/vendor.js?v=abc',
      request,
      origin,
    )).toBeNull()
    expect(assetVersionRedirect(307, '/assets/vendor/vendor.js?v=abc#section', request, origin)).toBeNull()
  })

  test('does not follow a cross-origin redirect', () => {
    expect(assetVersionRedirect(307, 'https://example.com/assets/vendor/vendor.js?v=abc', request, origin))
      .toBeNull()
  })
})

interface ApiResponse {
  headers(): Record<string, string>,
  status(): number,
}

interface RouteFetchOptions {
  headers: Record<string, string>,
  maxRedirects: number,
  url?: string,
}

interface RouteRequest {
  headers(): Record<string, string>,
  url(): string,
}

interface Route {
  fetch(options: RouteFetchOptions): Promise<ApiResponse>,
  fulfill(result: unknown): Promise<void>,
  request(): RouteRequest,
}

interface RouteExecution {
  origin: string,
  token: string,
}

/**
 * Install the transactional route against a captured page stub.
 * @param execution - Optional execution association.
 * @returns The installed route handler.
 */
async function routeHandler(execution?: RouteExecution): Promise<(route: Route) => Promise<void>> {
  let handler: ((route: Route) => Promise<void>) | undefined
  const page = {
    route: async (_pattern: string, next: (route: Route) => Promise<void>) => {
      handler = next
    },
  } as unknown as Page
  await installNetwork(page, {}, execution)
  if (!handler) throw new Error('installNetwork did not register a route handler')
  return handler
}

describe('transactional asset redirect traversal', () => {
  const origin = 'http://127.0.0.1:3000'
  const url = `${origin}/assets/vendor/vendor.js`
  const execution = { origin, token: 'association-token' }

  test('replays the versioned asset request with the execution association', async () => {
    const handler = await routeHandler(execution)
    const fetched: RouteFetchOptions[] = []
    let fulfilled: unknown
    await handler({
      fetch: async options => {
        fetched.push(options)
        return fetched.length === 1
          ? { headers: () => ({ location: '/assets/vendor/vendor.js?v=abc' }), status: () => 307 }
          : { headers: () => ({}), status: () => 200 }
      },
      fulfill: async result => { fulfilled = result },
      request: () => ({ headers: () => ({}), url: () => url }),
    })

    expect(fetched).toHaveLength(2)
    expect(fetched[1]?.url).toBe(`${url}?v=abc`)
    expect(fetched[1]?.headers[EXECUTION_HEADER]).toBe(execution.token)
    expect((fulfilled as { response: ApiResponse }).response.status()).toBe(200)
  })

  test('rejects a redirect loop instead of traversing it again', async () => {
    const handler = await routeHandler(execution)
    let fetches = 0
    let fulfilled: { body?: string, status?: number } = {}
    await handler({
      fetch: async () => {
        fetches += 1
        return {
          headers: () => ({ location: '/assets/vendor/vendor.js?v=abc' }),
          status: () => 307,
        }
      },
      fulfill: async result => { fulfilled = result as { body?: string, status?: number } },
      request: () => ({ headers: () => ({}), url: () => url }),
    })

    expect(fetches).toBe(2)
    expect(fulfilled.status).toBe(501)
    expect(fulfilled.body).toContain('unsupported redirect')
  })

  test('allows five asset redirects before returning the real response', async () => {
    const handler = await routeHandler(execution)
    const fetched: RouteFetchOptions[] = []
    let fulfilled: { response: ApiResponse } | undefined
    await handler({
      fetch: async options => {
        fetched.push(options)
        const location = `/assets/vendor/vendor.js?v=v${fetched.length}`
        return fetched.length <= 5
          ? { headers: () => ({ location }), status: () => 307 }
          : { headers: () => ({}), status: () => 200 }
      },
      fulfill: async result => { fulfilled = result as { response: ApiResponse } },
      request: () => ({ headers: () => ({}), url: () => url }),
    })

    expect(fetched).toHaveLength(6)
    expect(fetched.every(options => (
      options.maxRedirects === 0
      && options.headers[EXECUTION_HEADER] === execution.token
    ))).toBe(true)
    expect(fulfilled?.response.status()).toBe(200)
  })

  test('rejects a sixth redirect without fetching a seventh time', async () => {
    const handler = await routeHandler(execution)
    const fetched: RouteFetchOptions[] = []
    let fulfilled: { body?: string, status?: number } = {}
    await handler({
      fetch: async options => {
        fetched.push(options)
        return {
          headers: () => ({ location: `/assets/vendor/vendor.js?v=v${fetched.length}` }),
          status: () => 307,
        }
      },
      fulfill: async result => { fulfilled = result as { body?: string, status?: number } },
      request: () => ({ headers: () => ({}), url: () => url }),
    })

    expect(fetched).toHaveLength(6)
    expect(fetched.every(options => (
      options.maxRedirects === 0
      && options.headers[EXECUTION_HEADER] === execution.token
    ))).toBe(true)
    expect(fulfilled.status).toBe(501)
    expect(fulfilled.body).toContain('unsupported redirect')
  })

  test('rejects a cross-origin redirect without fetching its destination', async () => {
    const handler = await routeHandler(execution)
    let fetches = 0
    let fulfilled: { status?: number } = {}
    await handler({
      fetch: async () => {
        fetches += 1
        return {
          headers: () => ({ location: 'https://example.com/assets/vendor/vendor.js?v=abc' }),
          status: () => 307,
        }
      },
      fulfill: async result => { fulfilled = result as { status?: number } },
      request: () => ({ headers: () => ({}), url: () => url }),
    })

    expect(fetches).toBe(1)
    expect(fulfilled.status).toBe(501)
  })

  test('returns a not-modified response unchanged', async () => {
    const handler = await routeHandler(execution)
    let fulfilled: { response: ApiResponse } | undefined
    await handler({
      fetch: async () => ({ headers: () => ({}), status: () => 304 }),
      fulfill: async result => { fulfilled = result as { response: ApiResponse } },
      request: () => ({ headers: () => ({}), url: () => url }),
    })

    expect(fulfilled?.response.status()).toBe(304)
  })
})
