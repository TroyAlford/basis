import { describe, expect, test } from 'bun:test'
import { HttpVerb, Logger, parseURI } from '../../utilities'
import type { RouteContext } from '../types/RouteContext'
import { Controller } from './Controller'
import { Server } from './Server'

type EmptyContext = Record<string, never>
interface DeckParams { deckId: string }

const silent = new Logger({ colors: false, silent: true })

/**
 * Build a request context for direct controller construction.
 * @param context - The application context value.
 * @param request - The request the controller should observe.
 * @returns A complete route context with a silent logger.
 */
function routeContext<AppContext extends object>(
  context: AppContext,
  request = new Request('http://localhost/api/test'),
): RouteContext<AppContext> {
  return { context, logger: silent, request }
}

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
  test('derives implemented prototype methods in canonical order', () => {
    class DecksController extends Controller<EmptyContext> {
      async delete() { return new Response(null, { status: 204 }) }
      async get() { return new Response('decks') }
      async post() { return new Response('created', { status: 201 }) }
    }

    expect(Controller.verbs(DecksController)).toEqual([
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

    expect(Controller.verbs(DeckController)).toEqual([HttpVerb.Get, HttpVerb.Put])
  })

  test('uses an override in place of the inherited implementation', async () => {
    class BaseController extends Controller<EmptyContext> {
      async get() { return new Response('base') }
    }

    class OverrideController extends BaseController {
      async get() { return new Response('override') }
    }

    const response = await new OverrideController(routeContext({}), {}).dispatch(HttpVerb.Get)

    expect(await response.text()).toBe('override')
  })

  test('rejects direct dispatch of an unimplemented verb', async () => {
    class ReadOnlyController extends Controller<EmptyContext> {
      async get() { return new Response('read') }
    }

    await expect(new ReadOnlyController(routeContext({}), {}).dispatch(HttpVerb.Post))
      .rejects.toThrow('Basis: controller does not implement POST')
  })
})

describe('Server.controller', () => {
  test('constructs a controller per request and dispatches each implemented method', async () => {
    class DecksController extends Controller<EmptyContext> {
      async get() { return Response.json({ verb: 'GET' }) }
      async post() { return Response.json({ verb: 'POST' }) }
    }

    const server = new Server().controller('decks', DecksController)

    expect(await (await call(server, '/api/decks'))?.json()).toEqual({ verb: 'GET' })
    expect(await (await call(server, '/api/decks', 'POST'))?.json()).toEqual({ verb: 'POST' })
  })

  test('passes matched params to inherited and concrete implementations', async () => {
    abstract class ReadController<Params extends object> extends Controller<EmptyContext, Params> {
      async get() { return Response.json(this.params) }
    }

    class DeckController extends ReadController<DeckParams> {
      async delete() { return new Response(this.params.deckId) }
    }

    const server = new Server().controller('decks/:deckId', DeckController)

    expect(await (await call(server, '/api/decks/deck-1'))?.json()).toEqual({ deckId: 'deck-1' })
    expect(await (await call(server, '/api/decks/deck-1', 'DELETE'))?.text()).toBe('deck-1')
  })

  test('constructs a fresh controller for every request', async () => {
    class CounterController extends Controller<EmptyContext> {
      #count = 0

      async get() {
        this.#count += 1
        return Response.json({ count: this.#count })
      }
    }

    const server = new Server().controller('counter', CounterController)

    expect(await (await call(server, '/api/counter'))?.json()).toEqual({ count: 1 })
    expect(await (await call(server, '/api/counter'))?.json()).toEqual({ count: 1 })
  })

  test('exposes the resolved request context and route params', async () => {
    interface Context { greeting: string }

    const server = new Server<Context>()
      .context(async () => ({ context: { greeting: 'hello' } }))

    class ContextController extends Controller<Context, DeckParams> {
      async get() {
        return Response.json({
          db: this.db === server.db,
          deckId: this.params.deckId,
          greeting: this.context.greeting,
          identity: this.identity,
          logger: this.logger === server.logger,
          path: new URL(this.request.url).pathname,
        })
      }
    }

    server.controller('context/:deckId', ContextController)

    expect(await (await call(server, '/api/context/deck-9'))?.json()).toEqual({
      db: true,
      deckId: 'deck-9',
      greeting: 'hello',
      identity: null,
      logger: true,
      path: '/api/context/deck-9',
    })
  })

  test('does not match a method the controller does not implement', async () => {
    class ReadOnlyController extends Controller<EmptyContext> {
      async get() { return new Response('read') }
    }

    const server = new Server().controller('decks', ReadOnlyController)

    expect(await call(server, '/api/decks', 'POST')).toBeNull()

    const boundary = await server.handle(new Request('http://localhost/api/decks', { method: 'POST' }))
    expect(boundary?.status).toBe(400)
  })

  test('coexists with function-based api routes', async () => {
    class DecksController extends Controller<EmptyContext> {
      async get() { return new Response('controller') }
    }

    const server = new Server()
      .api([HttpVerb.Get], 'ping', () => new Response('api'))
      .controller('decks', DecksController)

    expect(await (await call(server, '/api/ping'))?.text()).toBe('api')
    expect(await (await call(server, '/api/decks'))?.text()).toBe('controller')
  })

  test('rejects a controller that implements no HTTP methods', () => {
    class EmptyController extends Controller<EmptyContext> {}

    expect(() => new Server().controller('empty', EmptyController))
      .toThrow('Basis: controller for "empty" implements no HTTP methods')
  })
})
