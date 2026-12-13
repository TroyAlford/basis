import { Identity } from 'basis/oauth'
import type { ServerOAuthOptions } from 'basis/server'
import { HttpVerb, Server } from 'basis/server'

/** The fixture's sealed identity capability; no database is involved. */
const session = new Identity({ provider: 'test', public: 'e2e-client', secret: 'e2e-secret' })

/**
 * Escape one value for an HTML attribute.
 * @param value - Attribute value.
 * @returns The escaped value.
 */
function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/** The framed host page; the application itself is served at `/`. */
const FRAMED_PAGE = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Framed application</title></head>
<body style="margin:0">
<iframe data-testid="frame" src="/" title="Embedded application" style="border:0;height:100vh;width:100vw"></iframe>
</body>
</html>
`

export const server = new Server()
  .root(import.meta.dir)
  .main('./Application.tsx')

/**
 * A controlled provider on a distinct origin.
 *
 * The app server answers `http://localhost:<port>` while the application is
 * `http://127.0.0.1:<port>`, so the response is cross-origin, refuses framing,
 * and severs the opener with `Cross-Origin-Opener-Policy`. The link is an
 * explicit consent gesture back to the canonical callback.
 */
server.api([HttpVerb.Get], 'e2e/provider', (_params, { request }) => {
  const url = new URL(request.url)
  const redirect = url.searchParams.get('redirect_uri')
  if (redirect === null) return new Response('missing redirect_uri', { status: 400 })
  const callback = new URL(redirect)
  callback.searchParams.set('code', 'e2e-code')
  callback.searchParams.set('state', url.searchParams.get('state') ?? '')
  const body = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Controlled provider</title></head>
<body style="font: 16px/1.5 system-ui, sans-serif; margin: 2rem">
<h1>Controlled provider</h1>
<p>This page refuses framing and severs the opener before returning.</p>
<a data-testid="consent" href="${escapeAttribute(callback.toString())}">Authorize</a>
</body>
</html>
`
  return new Response(body, {
    headers: {
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      'Content-Type': 'text/html; charset=utf-8',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'X-Frame-Options': 'DENY',
    },
  })
})

/** Provider seams that navigate to the controlled provider. */
const oauth: Omit<ServerOAuthOptions, 'session'> = {
  authorize: (state, _credentials, request) => {
    const app = new URL(request?.url ?? 'http://127.0.0.1')
    const callback = new URL('/api/oauth/callback', app)
    const provider = new URL('/api/e2e/provider', app)
    provider.hostname = 'localhost'
    provider.searchParams.set('state', state)
    provider.searchParams.set('redirect_uri', callback.toString())
    return provider.toString()
  },
  exchange: async () => 'e2e-token',
  identity: async () => ({ displayName: 'E2E User', subject: 'e2e-user' }),
  returnTo: '/',
}

server.oauth({ ...oauth, session })

server.api([HttpVerb.Get], 'session', (_params, { identity }) => Response.json({ identity }))

server.api([HttpVerb.Get], 'e2e/frame', () => new Response(FRAMED_PAGE, {
  headers: { 'Content-Type': 'text/html; charset=utf-8' },
}))

if (import.meta.main) server.start({ hmr: false })
