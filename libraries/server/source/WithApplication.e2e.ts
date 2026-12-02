/* eslint-disable @basis/no-custom-test-server -- withApplication owns the shared real server lifecycle. */
import { withApplication } from 'basis/testing'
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
  .api([HttpVerb.Post], 'fail', async (_params, context) => {
    await context.db.tx(async tx => {
      await tx.create('Owner', { label: 'failed', name: 'failed' })
      throw new Error('request failure')
    })
    return new Response(null, { status: 500 })
  })

test('withApplication shares one transaction across requests and pages', async () => {
  await withApplication({ factory: application, graph }, async ({ db, request, visit }) => {
    await db.create('Owner', { label: 'scoped', name: 'scoped' })
    const first = await request('/api/owners')
    expect(await first.json()).toEqual([
      { id: expect.any(String), label: 'scoped' },
    ])
    const text = await visit('/api/page', async page => await page.textContent('#owners'))
    expect(text).toBe('scoped')
  })
}, 120_000)

test('withApplication rolls owner writes back before the next test', async () => {
  await withApplication({ factory: application, graph }, async ({ db, request }) => {
    await db.asOwner(owner => owner.create('Owner', { label: 'owner', name: 'owner' }))
    const response = await request('/api/owners')
    expect(await response.json()).toEqual([
      { id: expect.any(String), label: 'owner' },
    ])
  })
})

test('withApplication starts each test from the same seeded baseline', async () => {
  await withApplication({ factory: application, graph }, async ({ request }) => {
    const response = await request('/api/owners')
    expect(await response.json()).toEqual([])
  })
})

test('withApplication rolls back failed request writes', async () => {
  await withApplication({ factory: application, graph }, async ({ db, request }) => {
    const response = await request('/api/fail', { method: 'POST' })
    expect(response.status).toBe(500)
    expect(await db.query('Owner', { fields: ['label'] })).toEqual([])
  })
})

test('withApplication rejects a foreign scope token', async () => {
  await withApplication({ factory: application, graph }, async ({ url }) => {
    const response = await fetch(`${url}/api/owners`, {
      headers: { 'x-basis-test-scope': 'not-a-real-token' },
    })
    expect(response.status).toBe(500)
  })
})

test('withApplication reuses one application per factory and Graph', async () => {
  let first: Server | undefined
  await withApplication({ factory: application, graph }, async ({ server }) => {
    first = server
  })
  await withApplication({ factory: application, graph }, async ({ server }) => {
    expect(server).toBe(first as Server)
  })
})
