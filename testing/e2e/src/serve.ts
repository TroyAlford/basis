import type { Identity } from 'basis/oauth'
import { HttpVerb, Server } from 'basis/server'
import { fixtureGraph } from '../graph'

interface E2EBarrier {
  readonly started: () => void,
  readonly wait: Promise<void>,
}

const e2eGlobal = globalThis as { __basisE2EBarrier?: E2EBarrier }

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

server.context(async ({ request }) => {
  const probes = await server.db.query<{ code: string }>('MigrationProbe', {
    fields: ['code'],
    orderBy: 'code',
  })
  const path = new URL(request.url).pathname.replace(/^\/+/, '')
  return { context: { path, probes: probes.map(probe => probe.code) } }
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

server.api([HttpVerb.Get], 'e2e/redirect', (_params, { request }) => (
  Response.redirect(new URL('/api/e2e/probes', request.url), 302)
))

server.api([HttpVerb.Get], 'e2e/redirect-cross', () => (
  Response.redirect(new URL(`http://localhost:${server.port}/api/e2e/probes`), 302)
))

server.api<{ code: string }>([HttpVerb.Get], 'e2e/stub-mutation/:code', async (params, { db }) => {
  await db.create('MigrationProbe', { code: params.code, name: params.code })
  return Response.json({ code: params.code })
})

server.api([HttpVerb.Get], 'e2e/barrier', async () => {
  const barrier = e2eGlobal.__basisE2EBarrier
  if (!barrier) return new Response('No E2E barrier is configured', { status: 500 })
  barrier.started()
  await barrier.wait
  return new Response('released')
})

server.api([HttpVerb.Get], 'e2e/fail', async (_params, { db }) => {
  await db.sql.unsafe('select * from "MissingE2ETable"')
  return new Response('unreachable')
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
