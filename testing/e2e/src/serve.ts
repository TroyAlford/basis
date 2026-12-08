import type { Identity } from 'basis/oauth'
import { HttpVerb, Server } from 'basis/server'
import { fixtureGraph } from '../graph'

/**
 * The canonical unstarted E2E application server.
 *
 * The testing preload binds the run-owned database and artifact before starting
 * this server. Direct execution remains available for manual inspection.
 */
export const server = new Server()
  .root(`${import.meta.dir}/..`)
  .assets('./assets')
  .main('./Application.tsx')
  .graph(fixtureGraph)
  .database()
  .identity({ get: request => request.headers.get('x-actor') } as unknown as Identity)

server.context(async () => {
  const probes = await server.db.query<{ code: string }>('MigrationProbe', {
    fields: ['code'],
    orderBy: 'code',
  })
  return { context: { probes: probes.map(probe => probe.code) } }
})

server.api([HttpVerb.Get, HttpVerb.Post], 'e2e/probes', async (_params, { db, request }) => {
  if (request.method === HttpVerb.Get) {
    return Response.json(await db.query('MigrationProbe', { fields: ['code'], orderBy: 'code' }))
  }
  const { code } = await request.json() as { code: string }
  return Response.json(await db.create('MigrationProbe', { code, name: code }))
})

server.api([HttpVerb.Get], 'e2e/guarded', async (_params, { db }) => (
  Response.json(await db.query('GuardedWorkspace', {
    fields: ['id', 'title'],
    orderBy: 'title',
  }))
))

server.api([HttpVerb.Get], 'e2e/fail', () => {
  throw new Error('expected request failure')
})

server.api([HttpVerb.Post], 'e2e/enroll', async (_params, { request }) => {
  const authorization = server.auth
  if (!authorization) return new Response('Authorization is not configured', { status: 500 })
  const { subject } = await request.json() as { subject: string }
  const userId = await authorization.enrollIdentity('e2e', subject, {
    displayName: subject,
    email: `${subject}@example.com`,
  })
  return Response.json({ userId })
})

if (import.meta.main) server.start()
