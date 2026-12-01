import { describe, expect, test } from 'bun:test'
import { HttpVerb, Logger, parseURI } from '../../utilities'
import type { RouteContext } from '../types/RouteContext'
import { Controller } from './Controller'
import { Server } from './Server'

type EmptyContext = Record<string, never>
interface DeckParams { deckId: string }

const silent = new Logger({ colors: false, silent: true })

/**
 * Call an API route through the server's matcher and context lifecycle.
 * @param server - The server whose route table should be used.
 * @param path - The request path.
 * @param method - The HTTP method to send.
 * @returns The API response, or null when no route matches.
 */
async function call<AppContext extends object>(
  server: Server<AppContext>,
  path: string,
  method = 'GET',
): Promise<Response | null> {
  const request = new Request(`http://localhost${path}`, { method })
  return server.handleAPI(parseURI(request.url), request)
}

describe('Controller verbs', () => {
  test('derives implemented methods in canonical order', () => {
    class DecksController extends Controller<EmptyContext> {
      async delete() { return new Response(null, { status: 204 }) }
      async get() { return new Response('decks') }
      async post() { return new Response('created', { status: 201 }) }
    }

    expect(new DecksController().verbs).toEqual([
      HttpVerb.Get,
      HttpVerb.Post,
      HttpVerb.Delete,
    ])
  })

  test('includes inherited implementations from an application base class', () => {
    abstract class AuthenticatedController<
      Params extends object,
    > extends Controller<EmptyContext, Params> {
      async get() {
        return new Response('authenticated read')
      }
    }

    class DeckController extends AuthenticatedController<DeckParams> {
      async put() {
        return new Response('write')
      }
    }

    expect(new DeckController().verbs).toEqual([HttpVerb.Get, HttpVerb.Put])
  })

  test('uses an override in place of the inherited implementation', async () => {
    class BaseController extends Controller<EmptyContext> {
      async get() { return new Response('base') }
    }

    class OverrideController extends BaseController {
      async get() { return new Response('override') }
    }

    const controller = new OverrideController()
    const response = await controller.dispatch(HttpVerb.Get, {}, {
      context: {},
      logger: silent,
      request: new Request('http://localhost/api/override'),
    })

    expect(await response.text()).toBe('override')
  })

  test('rejects direct dispatch of an unimplemented verb', async () => {
    class ReadOnlyController extends Controller<EmptyContext> {
      async get() { return new Response('read') }
    }

    await expect(new ReadOnlyController().dispatch(HttpVerb.Post, {}, {
      context: {},
      logger: silent,
      request: new Request('http://localhost/api/read', { method: 'POST' }),
    })).rejects.toThrow('Basis: controller does not implement POST')
  })
})

describe('Server.controller', () => {
  test('dispatches each implemented method', async () => {
    class DecksController extends Controller<EmptyContext> {
      async get() { return Response.json({ verb: 'GET' }) }
      async post() { return Response.json({ verb: 'POST' }) }
    }

    const server = new Server().controller('decks', new DecksController())

    expect(await (await call(server, '/api/decks'))?.json()).toEqual({ verb: 'GET' })
    expect(await (await call(server, '/api/decks', 'POST'))?.json()).toEqual({ verb: 'POST' })
  })

  test('passes matched params to inherited and concrete implementations', async () => {
    abstract class ReadController<Params extends object> extends Controller<EmptyContext, Params> {
      async get(params: Params) { return Response.json(params) }
    }

    class DeckController extends ReadController<DeckParams> {
      async delete({ deckId }: DeckParams) { return new Response(deckId) }
    }

    const server = new Server().controller('decks/:deckId', new DeckController())

    expect(await (await call(server, '/api/decks/deck-1'))?.json()).toEqual({ deckId: 'deck-1' })
    expect(await (await call(server, '/api/decks/deck-1', 'DELETE'))?.text()).toBe('deck-1')
  })

  test('does not match a method the controller does not implement', async () => {
    class ReadOnlyController extends Controller<EmptyContext> {
      async get() { return new Response('read') }
    }

    const server = new Server().controller('decks', new ReadOnlyController())

    expect(await call(server, '/api/decks', 'POST')).toBeNull()

    const boundary = await server.handle(new Request('http://localhost/api/decks', { method: 'POST' }))
    expect(boundary?.status).toBe(400)
  })

  test('runs in the same context lifecycle as a function api route', async () => {
    interface Context { greeting: string }

    class ContextController extends Controller<Context> {
      async get(_params: object, { context, request }: RouteContext<Context>) {
        return Response.json({
          greeting: context.greeting,
          path: new URL(request.url).pathname,
        })
      }
    }

    const server = new Server<Context>()
      .context(async () => ({ context: { greeting: 'hello' } }))
      .controller('context', new ContextController())

    expect(await (await call(server, '/api/context'))?.json()).toEqual({
      greeting: 'hello',
      path: '/api/context',
    })
  })

  test('coexists with function-based api routes', async () => {
    class DecksController extends Controller<EmptyContext> {
      async get() { return new Response('controller') }
    }

    const server = new Server()
      .api([HttpVerb.Get], 'ping', () => new Response('api'))
      .controller('decks', new DecksController())

    expect(await (await call(server, '/api/ping'))?.text()).toBe('api')
    expect(await (await call(server, '/api/decks'))?.text()).toBe('controller')
  })

  test('rejects a controller that implements no HTTP methods', () => {
    class EmptyController extends Controller<EmptyContext> {}

    expect(() => new Server().controller('empty', new EmptyController()))
      .toThrow('Basis: controller for "empty" implements no HTTP methods')
  })
})
