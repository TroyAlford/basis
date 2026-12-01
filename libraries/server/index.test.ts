import { expect, test } from 'bun:test'
import type { RouteRegistrar } from './index'
import { buildVendor, Controller, Get, HttpVerb, Post, Server } from './index'

type AppContext = Record<string, never>
interface ChildParams { childId: string, itemId: string }
interface ItemParams { itemId: string }

class ChildController extends Controller<AppContext, ChildParams> {
  @Get(':childId')
  async read() {
    return Response.json({
      childId: this.params.childId,
      itemId: this.params.itemId,
    })
  }
}

class ItemsController extends Controller<AppContext, ItemParams> {
  @Get()
  async list() {
    return new Response('items')
  }

  @Post()
  async create() {
    return new Response('created', { status: 201 })
  }

  @Get(':itemId')
  async read() {
    return Response.json({ itemId: this.params.itemId })
  }

  static routes(registrar: RouteRegistrar<AppContext>) {
    registrar
      .controller(':itemId/children', ChildController)
      .api([HttpVerb.Get], 'ping', () => new Response('pong'))
  }
}

test('exports HttpVerb alongside Server from the server surface', () => {
  expect(String(HttpVerb.Get)).toBe('GET')
  expect(String(HttpVerb.Post)).toBe('POST')

  const verbs: HttpVerb[] = [HttpVerb.Get]
  const server = new Server().api(verbs, 'ping', () => new Response('pong'))
  expect(server).toBeInstanceOf(Server)
})

test('exports the vendor builder from the server surface', () => {
  expect(typeof buildVendor).toBe('function')
})

test('exports the controller authoring surface', async () => {
  expect(typeof Controller).toBe('function')
  expect(typeof Get).toBe('function')
  expect(typeof Post).toBe('function')

  const server = new Server<AppContext>().controller('items', ItemsController)
  const response = await server.handle(new Request('http://localhost/api/items/item-1'))
  const nested = await server.handle(new Request('http://localhost/api/items/item-1/children/child-1'))
  const ping = await server.handle(new Request('http://localhost/api/items/ping'))

  expect(await response?.json()).toEqual({ itemId: 'item-1' })
  expect(await nested?.json()).toEqual({ childId: 'child-1', itemId: 'item-1' })
  expect(await ping?.text()).toBe('pong')
})
