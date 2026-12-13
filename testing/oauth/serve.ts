import { Identity } from 'basis/oauth'
import type { ServerOAuthOptions } from 'basis/server'
import { HttpVerb, Server } from 'basis/server'

/** The fixture's sealed identity capability; no database is involved. */
const session = new Identity({ provider: 'test', public: 'e2e-client', secret: 'e2e-secret' })

/**
 * A same-origin provider seam and completion recipient.
 *
 * `/api/e2e/authorize` stands in for the external provider page: it immediately
 * returns to the canonical Basis callback with a code and the state it was
 * given. That keeps the browser navigation real while remaining deterministic.
 */
const oauth: Omit<ServerOAuthOptions, 'session'> = {
  authorize: state => `/api/e2e/authorize?state=${encodeURIComponent(state)}`,
  exchange: async () => 'e2e-token',
  identity: async () => ({ displayName: 'E2E User', subject: 'e2e-user' }),
  returnTo: '/',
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
  .oauth({ ...oauth, session })

server.api([HttpVerb.Get], 'session', (_params, { identity }) => Response.json({ identity }))

server.api([HttpVerb.Get], 'e2e/authorize', (_params, { request }) => {
  const state = new URL(request.url).searchParams.get('state') ?? ''
  const callback = new URL('/api/oauth/callback', request.url)
  callback.searchParams.set('code', 'e2e-code')
  callback.searchParams.set('state', state)
  return Response.redirect(callback.toString(), 302)
})

server.api([HttpVerb.Get], 'e2e/frame', () => new Response(FRAMED_PAGE, {
  headers: { 'Content-Type': 'text/html; charset=utf-8' },
}))

if (import.meta.main) server.start({ hmr: false })
