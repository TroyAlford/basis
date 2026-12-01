import type { ILogger } from '../../utilities'
import { HttpVerb } from '../../utilities'
import type { RouteContext } from '../types/RouteContext'
import type { Database } from './Database'

/** A controller method implementation bound to its request-scoped instance. */
type ControllerHandler<
  AppContext extends object,
  Params extends object,
> = (
  this: Controller<AppContext, Params>,
) => Response | Promise<Response>

/**
 * A concrete controller constructor the server mounts.
 *
 * Basis owns construction so it can supply the resolved request context and
 * route parameters and create a fresh instance for every request.
 */
export type ControllerClass<
  AppContext extends object = Record<string, never>,
  Params extends object = object,
> = new (
  context: RouteContext<AppContext>,
  params: Params,
) => Controller<AppContext, Params>

/**
 * The optional HTTP methods a {@link Controller} may implement.
 *
 * These are interface members rather than runtime methods, so a controller
 * implements only the verbs it supports and verb discovery can tell an
 * implemented method from an inherited or absent one.
 */
export interface Controller<
  AppContext extends object = Record<string, never>,
  Params extends object = object,
> {
  /** Handles `DELETE` requests for the mounted resource. */
  delete?(this: Controller<AppContext, Params>): Response | Promise<Response>,

  /** Handles `GET` requests for the mounted resource. */
  get?(this: Controller<AppContext, Params>): Response | Promise<Response>,

  /** Handles `OPTIONS` requests for the mounted resource. */
  options?(this: Controller<AppContext, Params>): Response | Promise<Response>,

  /** Handles `PATCH` requests for the mounted resource. */
  patch?(this: Controller<AppContext, Params>): Response | Promise<Response>,

  /** Handles `POST` requests for the mounted resource. */
  post?(this: Controller<AppContext, Params>): Response | Promise<Response>,

  /** Handles `PUT` requests for the mounted resource. */
  put?(this: Controller<AppContext, Params>): Response | Promise<Response>,
}

/** The method names a controller may implement for an HTTP verb. */
type ControllerMethod = 'delete' | 'get' | 'options' | 'patch' | 'post' | 'put'

/** The canonical HTTP verb to controller method mapping, in registration order. */
const HTTP_METHODS = new Map<HttpVerb, ControllerMethod>([
  [HttpVerb.Get, 'get'],
  [HttpVerb.Post, 'post'],
  [HttpVerb.Put, 'put'],
  [HttpVerb.Patch, 'patch'],
  [HttpVerb.Delete, 'delete'],
  [HttpVerb.Options, 'options'],
])

/*
 * The interface supplies optional verb signatures with no runtime methods; the
 * class supplies construction and dispatch. Every interface member is
 * optional, so merged instances are valid whether or not a controller
 * implements a verb.
 */
/* eslint-disable @typescript-eslint/no-unsafe-declaration-merging -- deliberate optional-verb interface merge */
/**
 * A request-scoped API controller.
 *
 * A controller owns its supported HTTP verbs: implement any of `get`, `post`,
 * `put`, `patch`, `delete`, or `options` as prototype methods, and the
 * implemented methods become the route's verbs when registered with
 * {@link Server.controller}. Inherited implementations count, so application
 * base classes can own shared resource resolution, validation, authorization,
 * or domain behavior.
 *
 * Basis constructs a fresh instance for each request with the resolved
 * {@link RouteContext} and matched route parameters. Methods and inherited
 * helpers read that request through the protected fields below, so
 * request-specific state cannot leak between concurrent requests.
 */
export abstract class Controller<
  AppContext extends object = Record<string, never>,
  Params extends object = object,
> {
  /** The application context resolved for this request. */
  protected readonly context: AppContext
  /** The request-scoped database capability. */
  protected readonly db: Database | undefined
  /** The verified canonical user id, or null for an anonymous request. */
  protected readonly identity: string | null | undefined
  /** The server's lifecycle logger. */
  protected readonly logger: ILogger
  /** The matched route parameters. */
  protected readonly params: Params
  /** The incoming request. */
  protected readonly request: Request

  /**
   * Create a request-scoped controller.
   * @param context - The resolved request context.
   * @param params - The matched route parameters.
   */
  constructor(context: RouteContext<AppContext>, params: Params) {
    this.context = context.context
    this.db = context.db
    this.identity = context.identity
    this.logger = context.logger
    this.params = params
    this.request = context.request
  }

  /**
   * The HTTP verbs a controller class implements, including inherited methods.
   *
   * Discovery reads the class prototype, so implementations must be methods
   * rather than instance fields.
   * @param controller - The concrete controller class to inspect.
   * @returns The supported verbs in canonical registration order.
   */
  static verbs<AppContext extends object, Params extends object>(
    controller: ControllerClass<AppContext, Params>,
  ): HttpVerb[] {
    const verbs: HttpVerb[] = []
    for (const [verb, method] of HTTP_METHODS) {
      if (typeof controller.prototype[method] === 'function') verbs.push(verb)
    }
    return verbs
  }

  /**
   * Dispatch a request to the controller method for an HTTP verb.
   * @param verb - The matched request method.
   * @returns The controller method's response.
   */
  async dispatch(verb: HttpVerb): Promise<Response> {
    const method = HTTP_METHODS.get(verb)
    const handler = method ? this.#handler(method) : undefined
    if (!handler) {
      throw new Error(`Basis: controller does not implement ${verb}`)
    }
    return handler.call(this)
  }

  /**
   * Resolve the effective method implementation for one controller method.
   *
   * Property lookup follows the instance and prototype chain, so an override
   * wins and an inherited implementation is still discovered.
   * @param method - The controller method name.
   * @returns The implementation, or `undefined` when it is not implemented.
   */
  #handler(method: ControllerMethod): ControllerHandler<AppContext, Params> | undefined {
    const handler = Reflect.get(this, method) as unknown
    return typeof handler === 'function'
      ? handler as ControllerHandler<AppContext, Params>
      : undefined
  }
}
/* eslint-enable @typescript-eslint/no-unsafe-declaration-merging */
