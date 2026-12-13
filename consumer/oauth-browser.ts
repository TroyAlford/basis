/**
 * Consumer-facing entrypoint for the Basis browser OAuth surface.
 *
 * Kept separate from `basis/oauth` so a client bundle never pulls the
 * server-only identity cookie and its `node:crypto` implementation. The helper
 * uses the server flow mounted by `server.oauth`; it owns no crypto, provider
 * credentials, or session storage of its own.
 */

export type { SignInHandle, SignInMode, SignInOptions, SignInResult } from '../libraries/oauth/browser'
export { embedded, OAUTH_COMPLETE_CHANNEL, signIn } from '../libraries/oauth/browser'
