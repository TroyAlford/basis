import { join } from 'node:path'
import { Identity } from './consumer/oauth'
import { HttpVerb, Server } from './consumer/server'

/**
 * Resolve the public origin of one request behind the preview gateway.
 * @param request - The incoming request.
 * @returns The public origin, or the request origin when no proxy headers exist.
 */
function publicOrigin(request?: Request): string {
  if (request === undefined) return 'http://127.0.0.1'
  const host = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim()
  const protocol = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim()
  if (host !== undefined && host !== '' && (protocol === 'http' || protocol === 'https')) {
    return `${protocol}://${host}`
  }
  return new URL(request.url).origin
}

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

/**
 * The docs preview session.
 *
 * A process-random secret keeps the demonstration cookie unguessable and
 * non-persistent; the preview provider only proves the browser flow and the
 * server session contract, with no application data or privilege behind it.
 */
const session = new Identity({
  provider: 'preview',
  public: 'preview',
  secret: crypto.randomUUID(),
})

const server = new Server()
  .root(join(import.meta.dir, 'libraries/docs'))
  .main('./Application.tsx')

server.api([HttpVerb.Get], 'session', (_params, { identity }) => Response.json({ identity }))

/**
 * A same-origin consent page for the interactive docs preview.
 *
 * The preview exercises the popup presentation on an ordinary top-level page
 * when the toggle is enabled; the real provider-independent callback, state,
 * enrollment, and session flow is unchanged.
 */
server.api([HttpVerb.Get], 'oauth-preview/provider', (_params, { request }) => {
  const state = new URL(request.url).searchParams.get('state') ?? ''
  const callback = new URL('/api/oauth/callback', publicOrigin(request))
  callback.searchParams.set('code', 'preview-code')
  callback.searchParams.set('state', state)
  const denied = new URL(callback)
  denied.searchParams.delete('code')
  denied.searchParams.set('error', 'access_denied')
  const body = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Preview provider</title></head>
<body style="font: 16px/1.5 system-ui, sans-serif; margin: 2rem">
<h1>Preview provider</h1>
<p>This controlled provider returns to the canonical Basis OAuth callback.</p>
<p><a data-testid="consent" href="${escapeAttribute(callback.toString())}">Authorize</a></p>
<p><a data-testid="deny" href="${escapeAttribute(denied.toString())}">Deny</a></p>
</body>
</html>
`
  return new Response(body, {
    headers: {
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      'Content-Type': 'text/html; charset=utf-8',
    },
  })
})

server.oauth({
  authorize: (state, _credentials, request) => {
    const provider = new URL('/api/oauth-preview/provider', publicOrigin(request))
    provider.searchParams.set('state', state)
    return provider.toString()
  },
  exchange: async () => 'preview-token',
  identity: async () => ({ displayName: 'Preview User', subject: 'preview-user' }),
  returnTo: '/oauth/preview',
  session,
  trustForwardedOrigin: true,
})

server.start()
