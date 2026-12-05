import { describe, expect, test } from 'bun:test'
import type { Identity } from '../../oauth'
import { HttpVerb, parseURI } from '../../utilities'
import type { RouteContext } from '../types/RouteContext'
import type { RouteRegistrar } from '../types/RouteRegistrar'
import { Controller, Delete, Get, Options, Patch, Post, Put } from './Controller'
import { Server } from './Server'

type EmptyContext = Record<string, never>
interface DeckParams { deckId: string }
interface WorkspaceParams { workspaceId: string }
interface CardParams { cardId: string, workspaceId: string }
interface CommentParams { cardId: string, commentId: string, workspaceId: string }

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

class DecksController extends Controller<EmptyContext, DeckParams> {
  @Get()
  async list() {
    return Response.json({ op: 'list' })
  }

  @Post()
  async create() {
    return Response.json({ op: 'create' }, { status: 201 })
  }

  @Get(':deckId')
  async read() {
    return Response.json({ deckId: this.params.deckId, op: 'read' })
  }

  @Put(':deckId')
  async update() {
    return Response.json({ deckId: this.params.deckId, op: 'update' })
  }

  @Delete(':deckId')
  async remove() {
    return new Response(null, { status: 204 })
  }

  @Get(':deckId/resources')
  async resources() {
    return Response.json({ deckId: this.params.deckId, op: 'resources' })
  }

  @Post(':deckId/save')
  async save() {
    return Response.json({ deckId: this.params.deckId, op: 'save' })
  }

  @Patch(':deckId')
  async patch() {
    return Response.json({ deckId: this.params.deckId, op: 'patch' })
  }

  @Options()
  async options() {
    return new Response(null, {
      headers: { allow: 'GET, POST, OPTIONS' },
      status: 204,
    })
  }

  @Get('special')
  async special() {
    return Response.json({ op: 'special' })
  }

  @Get('sync')
  sync() {
    return new Response('sync')
  }
}

class CommentsController extends Controller<EmptyContext, CommentParams> {
  @Get(':commentId')
  async read() {
    return Response.json({
      cardId: this.params.cardId,
      commentId: this.params.commentId,
      workspaceId: this.params.workspaceId,
    })
  }
}

class CardsController extends Controller<EmptyContext, CardParams> {
  @Get()
  async list() {
    return Response.json({ op: 'cards', workspaceId: this.params.workspaceId })
  }

  @Get(':cardId')
  async read() {
    return Response.json({
      cardId: this.params.cardId,
      workspaceId: this.params.workspaceId,
    })
  }

  static routes(registrar: RouteRegistrar<EmptyContext>) {
    registrar.controller(':cardId/comments', CommentsController)
  }
}

class WorkspacesController extends Controller<EmptyContext, WorkspaceParams> {
  @Get()
  async list() {
    return Response.json({ op: 'workspaces' })
  }

  @Get(':workspaceId')
  async read() {
    return Response.json({ workspaceId: this.params.workspaceId })
  }

  static routes(registrar: RouteRegistrar<EmptyContext>) {
    registrar
      .controller(':workspaceId/cards', CardsController)
      .api(
        [HttpVerb.Get],
        ':workspaceId/summary',
        (params: WorkspaceParams) => Response.json({ summary: params.workspaceId }),
      )
  }
}

/**
 * Compile-only controller handler return contracts.
 */
function controllerReturnTypes(): void {
  class ValidController extends Controller<EmptyContext, { id: string }> {
    @Get('sync')
    sync(): Response {
      return new Response('sync')
    }

    @Get(':id')
    async read(): Promise<Response> {
      return new Response(this.params.id)
    }
  }

  class InvalidSyncController extends Controller<EmptyContext> {
    // @ts-expect-error controller handlers must return a Response
    @Get()
    invalid(): number {
      return 1
    }
  }

  class InvalidAsyncController extends Controller<EmptyContext> {
    // @ts-expect-error controller handlers must return a Response
    @Get()
    async invalid(): Promise<string> {
      return 'not a response'
    }
  }

  void ValidController
  void InvalidSyncController
  void InvalidAsyncController
}

void controllerReturnTypes

describe('Server.controller resource operations', () => {
  const server = new Server().controller('decks', DecksController)

  test('serves collection, member, nested resource, and action operations', async () => {
    expect(await (await call(server, '/api/decks'))?.json()).toEqual({ op: 'list' })

    const created = await call(server, '/api/decks', 'POST')
    expect(created?.status).toBe(201)
    expect(await created?.json()).toEqual({ op: 'create' })

    expect(await (await call(server, '/api/decks/deck-1'))?.json()).toEqual({
      deckId: 'deck-1',
      op: 'read',
    })
    expect(await (await call(server, '/api/decks/deck-1', 'PUT'))?.json()).toEqual({
      deckId: 'deck-1',
      op: 'update',
    })
    expect((await call(server, '/api/decks/deck-1', 'DELETE'))?.status).toBe(204)

    expect(await (await call(server, '/api/decks/deck-1/resources'))?.json()).toEqual({
      deckId: 'deck-1',
      op: 'resources',
    })
    expect(await (await call(server, '/api/decks/deck-1/save', 'POST'))?.json()).toEqual({
      deckId: 'deck-1',
      op: 'save',
    })
    expect(await (await call(server, '/api/decks/deck-1', 'PATCH'))?.json()).toEqual({
      deckId: 'deck-1',
      op: 'patch',
    })

    const options = await call(server, '/api/decks', 'OPTIONS')
    expect(options?.status).toBe(204)
    expect(options?.headers.get('allow')).toBe('GET, POST, OPTIONS')
  })

  test('matches a literal action before a parameter sibling', async () => {
    expect(await (await call(server, '/api/decks/special'))?.json()).toEqual({ op: 'special' })
  })

  test('supports a synchronous handler', async () => {
    expect(await (await call(server, '/api/decks/sync'))?.text()).toBe('sync')
  })

  test('supports multiple route declarations on one method', async () => {
    class MultiController extends Controller<EmptyContext, { id: string }> {
      @Get(':id')
      @Post(':id/refresh')
      async refresh() {
        return Response.json({ id: this.params.id, method: this.request.method })
      }
    }

    const multi = new Server().controller('multi', MultiController)

    expect(await (await call(multi, '/api/multi/one'))?.json()).toEqual({
      id: 'one',
      method: 'GET',
    })
    expect(await (await call(multi, '/api/multi/one/refresh', 'POST'))?.json()).toEqual({
      id: 'one',
      method: 'POST',
    })
  })

  test('leaves unknown descendants, neighboring prefixes, and unsupported methods unmatched', async () => {
    expect(await call(server, '/api/decks/deck-1/missing')).toBeNull()
    expect(await call(server, '/api/decks-extra')).toBeNull()
    expect(await call(server, '/api/decks/deck-1/resources', 'POST')).toBeNull()

    const boundary = await server.handle(
      new Request('http://localhost/api/decks/deck-1/resources', { method: 'POST' }),
    )
    expect(boundary?.status).toBe(400)
  })
})

describe('Server.controller containment', () => {
  test('composes nested controllers and preserves ancestor params', async () => {
    const server = new Server().controller('workspaces', WorkspacesController)

    expect(await (await call(server, '/api/workspaces'))?.json()).toEqual({ op: 'workspaces' })
    expect(await (await call(server, '/api/workspaces/w1'))?.json()).toEqual({ workspaceId: 'w1' })
    expect(await (await call(server, '/api/workspaces/w1/cards'))?.json()).toEqual({
      op: 'cards',
      workspaceId: 'w1',
    })
    expect(await (await call(server, '/api/workspaces/w1/cards/c1'))?.json()).toEqual({
      cardId: 'c1',
      workspaceId: 'w1',
    })
    expect(await (await call(server, '/api/workspaces/w1/cards/c1/comments/cm1'))?.json()).toEqual({
      cardId: 'c1',
      commentId: 'cm1',
      workspaceId: 'w1',
    })
    expect(await (await call(server, '/api/workspaces/w1/summary'))?.json()).toEqual({
      summary: 'w1',
    })
  })

  test('mounts an explicit api callback through the scoped registrar', async () => {
    const server = new Server().controller('workspaces', WorkspacesController)
    const response = await call(server, '/api/workspaces/w2/summary')

    expect(await response?.json()).toEqual({ summary: 'w2' })
  })

  test('allows a controller that only mounts children', async () => {
    class ChildController extends Controller<EmptyContext, WorkspaceParams> {
      @Get()
      async read() {
        return Response.json({ workspaceId: this.params.workspaceId })
      }
    }

    class ShellController extends Controller<EmptyContext> {
      static routes(registrar: RouteRegistrar<EmptyContext>) {
        registrar.controller(':workspaceId/child', ChildController)
      }
    }

    const server = new Server().controller('shell', ShellController)

    expect(await (await call(server, '/api/shell/w1/child'))?.json()).toEqual({ workspaceId: 'w1' })
  })
})

describe('Server.controller inheritance', () => {
  class BaseController extends Controller<EmptyContext, DeckParams> {
    @Get()
    async list() {
      return new Response('base-list')
    }

    @Get(':deckId')
    async read() {
      return new Response(`base-read:${this.params.deckId}`)
    }

    @Post()
    async create() {
      return new Response('base-create')
    }
  }

  class ChildController extends BaseController {
    override async list() {
      return new Response('child-list')
    }

    @Get(':deckId')
    override async read() {
      return new Response(`child-read:${this.params.deckId}`)
    }

    @Get('special')
    async special() {
      return new Response('child-special')
    }
  }

  test('inherits, overrides, and replaces declarations without contaminating the base', async () => {
    const child = new Server().controller('decks', ChildController)
    expect(await (await call(child, '/api/decks'))?.text()).toBe('child-list')
    expect(await (await call(child, '/api/decks/deck-1'))?.text()).toBe('child-read:deck-1')
    expect(await (await call(child, '/api/decks', 'POST'))?.text()).toBe('base-create')
    expect(await (await call(child, '/api/decks/special'))?.text()).toBe('child-special')

    const base = new Server().controller('base-decks', BaseController)
    expect(await (await call(base, '/api/base-decks'))?.text()).toBe('base-list')
    expect(await (await call(base, '/api/base-decks/deck-1'))?.text()).toBe('base-read:deck-1')
  })

  test('replaces an inherited declaration when another method redeclares the same route', async () => {
    class BaseDeclaration extends Controller<EmptyContext, DeckParams> {
      @Get(':deckId')
      async read() {
        return new Response('base')
      }
    }

    class ReplacementController extends BaseDeclaration {
      @Get(':deckId')
      async fetch() {
        return new Response('child')
      }
    }

    const child = new Server().controller('child-decks', ReplacementController)
    expect(await (await call(child, '/api/child-decks/deck-1'))?.text()).toBe('child')

    const base = new Server().controller('base-decks', BaseDeclaration)
    expect(await (await call(base, '/api/base-decks/deck-1'))?.text()).toBe('base')
  })

  test('does not expose unannotated helpers as endpoints', async () => {
    class HelperController extends Controller<EmptyContext> {
      @Get()
      async read() {
        return new Response('read')
      }

      helper() {
        return new Response('helper')
      }
    }

    const server = new Server().controller('helpers', HelperController)
    expect(await (await call(server, '/api/helpers'))?.text()).toBe('read')
    expect(await call(server, '/api/helpers/helper')).toBeNull()
  })

  test('allows the same controller class at unrelated mounts', async () => {
    class ReusableController extends Controller<EmptyContext> {
      @Get()
      async read() {
        return new Response('reusable')
      }
    }

    const server = new Server()
      .controller('one', ReusableController)
      .controller('two', ReusableController)

    expect(await (await call(server, '/api/one'))?.text()).toBe('reusable')
    expect(await (await call(server, '/api/two'))?.text()).toBe('reusable')
  })
})

describe('Server.controller request scope', () => {
  test('constructs a fresh controller for every request', async () => {
    class CounterController extends Controller<EmptyContext> {
      #count = 0

      @Get()
      async read() {
        this.#count += 1
        return Response.json({ count: this.#count })
      }
    }

    const server = new Server().controller('counter', CounterController)

    expect(await (await call(server, '/api/counter'))?.json()).toEqual({ count: 1 })
    expect(await (await call(server, '/api/counter'))?.json()).toEqual({ count: 1 })
  })

  test('constructs only the matched endpoint owner and never at mount time', async () => {
    let parentConstructions = 0
    let childConstructions = 0

    class ChildController extends Controller<EmptyContext, CardParams> {
      constructor(context: RouteContext<EmptyContext>, params: CardParams) {
        super(context, params)
        childConstructions += 1
      }

      @Get(':cardId')
      async read() {
        return new Response(this.params.cardId)
      }
    }

    class ParentController extends Controller<EmptyContext, WorkspaceParams> {
      constructor(context: RouteContext<EmptyContext>, params: WorkspaceParams) {
        super(context, params)
        parentConstructions += 1
      }

      @Get(':workspaceId')
      async read() {
        return new Response(this.params.workspaceId)
      }

      static routes(registrar: RouteRegistrar<EmptyContext>) {
        registrar.controller(':workspaceId/children', ChildController)
      }
    }

    const server = new Server().controller('parents', ParentController)
    expect(parentConstructions).toBe(0)
    expect(childConstructions).toBe(0)

    expect(await (await call(server, '/api/parents/w1/children/c1'))?.text()).toBe('c1')
    expect(childConstructions).toBe(1)
    expect(parentConstructions).toBe(0)

    expect(await (await call(server, '/api/parents/w2'))?.text()).toBe('w2')
    expect(parentConstructions).toBe(1)
  })

  test('keeps overlapping async requests isolated', async () => {
    let entered = 0
    let release!: () => void
    const overlap = new Promise<void>(resolve => { release = resolve })

    class SlowController extends Controller<EmptyContext, { id: string }> {
      #seen = ''

      @Get(':id')
      async read() {
        this.#seen = this.params.id
        entered += 1
        if (entered === 2) release()
        await overlap
        return Response.json({ seen: this.#seen })
      }
    }

    const server = new Server().controller('slow', SlowController)
    const [one, two] = await Promise.all([
      call(server, '/api/slow/one'),
      call(server, '/api/slow/two'),
    ])

    expect(await one?.json()).toEqual({ seen: 'one' })
    expect(await two?.json()).toEqual({ seen: 'two' })
  })

  test('flows identity and context response metadata through the controller adapter', async () => {
    interface Context { greeting: string }

    class ContextController extends Controller<Context> {
      @Get()
      async read() {
        return Response.json({ greeting: this.context.greeting, identity: this.identity })
      }
    }

    const server = new Server<Context>()
      .identity({ get: () => 'user-42' } as unknown as Identity)
      .context(async ({ cookies }) => ({
        context: { greeting: 'hello' },
        cookies: cookies.set('theme', 'dark', { path: '/' }),
        headers: { 'X-Context': 'applied' },
      }))
      .controller('context', ContextController)

    const response = await call(server, '/api/context')
    expect(await response?.json()).toEqual({ greeting: 'hello', identity: 'user-42' })
    expect(response?.headers.get('x-context')).toBe('applied')
    expect(response?.headers.get('set-cookie')).toContain('theme=dark')
  })
})

describe('Server.controller configuration failures', () => {
  test('rejects duplicate declarations in one controller', () => {
    class DuplicateController extends Controller<EmptyContext> {
      @Get(':id')
      async first() {
        return new Response('first')
      }

      @Get(':id')
      async second() {
        return new Response('second')
      }
    }

    expect(() => new Server().controller('duplicate', DuplicateController))
      .toThrow('declares GET :id more than once')
  })

  test('rejects duplicate decorated templates across a composition', () => {
    class ChildController extends Controller<EmptyContext> {
      @Get()
      async read() {
        return new Response('child')
      }
    }

    class ParentController extends Controller<EmptyContext> {
      @Get('child')
      async read() {
        return new Response('parent')
      }

      static routes(registrar: RouteRegistrar<EmptyContext>) {
        registrar.controller('child', ChildController)
      }
    }

    expect(() => new Server().controller('parent', ParentController))
      .toThrow('declared by more than one controller')
  })

  test('rejects a decorated and explicit route at the same template', () => {
    class CollisionController extends Controller<EmptyContext> {
      @Get('child')
      async read() {
        return new Response('decorated')
      }

      static routes(registrar: RouteRegistrar<EmptyContext>) {
        registrar.api([HttpVerb.Get], 'child', () => new Response('explicit'))
      }
    }

    expect(() => new Server().controller('collision', CollisionController))
      .toThrow('declared by both a decorated controller method and an explicit api route')
  })

  test('rejects recursive containment cycles', () => {
    class CycleController extends Controller<EmptyContext> {
      static routes(registrar: RouteRegistrar<EmptyContext>) {
        registrar.controller('again', CycleController)
      }
    }

    expect(() => new Server().controller('cycle', CycleController))
      .toThrow('Basis: controller containment cycle detected')
  })
})

describe('Server.api coexistence', () => {
  test('keeps function routes and controller routes independent', async () => {
    const server = new Server()
      .api([HttpVerb.Get], 'ping', () => new Response('api'))
      .controller('decks', DecksController)

    expect(await (await call(server, '/api/ping'))?.text()).toBe('api')
    expect(await (await call(server, '/api/decks/deck-1'))?.json()).toEqual({
      deckId: 'deck-1',
      op: 'read',
    })
  })

  test('keeps ordinary api replacement semantics', async () => {
    const server = new Server()
      .api([HttpVerb.Get], 'replace', () => new Response('first'))
      .api([HttpVerb.Get], 'replace', () => new Response('second'))

    expect(await (await call(server, '/api/replace'))?.text()).toBe('second')
  })
})
