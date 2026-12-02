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
    security: { [Action.Create]: Security.Public, [Action.Read]: Security.Public },
  }],
})

const application = () => new Server()
  .graph(graph)
  .api([HttpVerb.Get], 'owners', async (_params, context) => (
    Response.json(await context.db.query('Owner', { fields: ['id', 'label'] }))
  ))

test('withServer isolates requests in the fixture transaction', async () => {
  await withServer('with-server-write', application, async ({ db, request }) => {
    await db.create('Owner', { label: 'scoped', name: 'scoped' })
    const response = await request('/api/owners')
    expect(await response.json()).toEqual([
      { id: expect.any(String), label: 'scoped' },
    ])
  }, { graph })

  await withServer('with-server-read', application, async ({ request }) => {
    const response = await request('/api/owners')
    expect(await response.json()).toEqual([])
  }, { graph })
})
