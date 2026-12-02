/* eslint-disable @basis/no-custom-test-server -- withServer owns the shared real server lifecycle. */
import { withServer } from 'basis/testing'
import { expect, test } from 'bun:test'
import { HttpVerb } from '../../utilities'
import { Action, Graph, Security } from './Graph'
import { Server } from './Server'

const graph = new Graph({
  entities: [{
    fields: [{ field: 'label', type: 'String' }],
    name: 'Owner',
    security: {
      [Action.Create]: Security.Public,
      [Action.Read]: Security.Public,
      [Action.Update]: Security.Public,
    },
  }],
})

const application = (installedGraph: Graph) => new Server()
  .graph(installedGraph)
  .api([HttpVerb.Get], 'owners', async (_params, context) => (
    Response.json(await context.db.query('Owner', { fields: ['id', 'label'] }))
  ))
  .api([HttpVerb.Get], 'page', async (_params, context) => {
    const owners = await context.db.query<{ label: string }>('Owner', { fields: ['label'] })
    return new Response(
      `<!doctype html><html><body><ul id="owners">${
        owners.map(owner => `<li>${owner.label}</li>`).join('')
      }</ul></body></html>`,
      { headers: { 'content-type': 'text/html' } },
    )
  })

test('withServer isolates requests in the fixture transaction', async () => {
  await withServer('with-server-write', application, async ({ db, request }) => {
    await db.create('Owner', { label: 'scoped', name: 'scoped' })
    const first = await request('/api/owners')
    expect(await first.json()).toEqual([
      { id: expect.any(String), label: 'scoped' },
    ])
    const second = await request('/api/owners')
    expect(await second.json()).toEqual([
      { id: expect.any(String), label: 'scoped' },
    ])
  }, { graph })
})

test('withServer rolls owner writes back before the next test', async () => {
  await withServer('with-server-owner-write', application, async ({ db, request }) => {
    await db.asOwner(owner => owner.create('Owner', { label: 'owner', name: 'owner' }))
    const response = await request('/api/owners')
    expect(await response.json()).toEqual([
      { id: expect.any(String), label: 'owner' },
    ])
  }, { graph })
})

test('withServer starts each test from the same seeded baseline', async () => {
  await withServer('with-server-baseline', application, async ({ request }) => {
    const response = await request('/api/owners')
    expect(await response.json()).toEqual([])
  }, { graph })
})

test('withServer serves real browser requests with the same scope', async () => {
  await withServer('with-server-browser', application, async ({ db, visit }) => {
    await db.create('Owner', { label: 'browser', name: 'browser' })
    const text = await visit('/api/page', async page => await page.textContent('#owners'))
    expect(text).toBe('browser')
  }, { graph })
}, 120_000)

test('withServer rejects a foreign scope token on the fixture origin', async () => {
  await withServer('with-server-foreign-token', application, async ({ url }) => {
    const status = await fetch(`${url}/api/owners`, {
      headers: { 'x-basis-test-scope': 'not-a-real-token' },
    }).then(response => response.status).catch(() => 500)
    expect(status).toBe(500)
  }, { graph })
})
