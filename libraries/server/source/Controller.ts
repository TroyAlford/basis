import { HttpVerb } from '../../utilities'
import type { RouteContext } from '../types/RouteContext'

/** A controller's response-producing HTTP method implementation. */
type ControllerHandler<
  AppContext extends object,
  Params extends object,
> = (
  params: Params,
  context: RouteContext<AppContext>,
) => Response | Promise<Response>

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
  delete?(params: Params, context: RouteContext<AppContext>): Response | Promise<Response>,

  /** Handles `GET` requests for the mounted resource. */
  get?(params: Params, context: RouteContext<AppContext>): Response | Promise<Response>,

  /** Handles `OPTIONS` requests for the mounted resource. */
  options?(params: Params, context: RouteContext<AppContext>): Response | Promise<Response>,

  /** Handles `PATCH` requests for the mounted resource. */
  patch?(params: Params, context: RouteContext<AppContext>): Response | Promise<Response>,

  /** Handles `POST` requests for the mounted resource. */
  post?(params: Params, context: RouteContext<AppContext>): Response | Promise<Response>,

  /** Handles `PUT` requests for the mounted resource. */
  put?(params: Params, context: RouteContext<AppContext>): Response | Promise<Response>,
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
 * class supplies dispatch. Every interface member is optional, so merged
 * instances are valid whether or not a controller implements a verb.
 */
/* eslint-disable @typescript-eslint/no-unsafe-declaration-merging -- deliberate optional-verb interface merge */
/**
 * A mounted API controller.
 *
 * A controller owns its supported HTTP verbs: implement any of `get`, `post`,
 * `put`, `patch`, `delete`, or `options`, and the implemented methods become
 * the route's verbs when registered with {@link Server.controller}. Inherited
 * implementations count, so application base classes can own shared resource
 * resolution, validation, authorization, or domain behavior.
 */
export abstract class Controller<
  AppContext extends object = Record<string, never>,
  Params extends object = object,
> {
  /**
   * The HTTP verbs this controller implements, including inherited methods.
   * @returns The supported verbs in canonical registration order.
   */
  get verbs(): HttpVerb[] {
    const verbs: HttpVerb[] = []
    for (const [verb, method] of HTTP_METHODS) {
      if (this.#handler(method)) verbs.push(verb)
    }
    return verbs
  }

  /**
   * Dispatch a request to the controller method for an HTTP verb.
   * @param verb - The matched request method.
   * @param params - The matched route parameters.
   * @param context - The request context.
   * @returns The controller method's response.
   */
  async dispatch(
    verb: HttpVerb,
    params: Params,
    context: RouteContext<AppContext>,
  ): Promise<Response> {
    const method = HTTP_METHODS.get(verb)
    const handler = method ? this.#handler(method) : undefined
    if (!handler) {
      throw new Error(`Basis: controller does not implement ${verb}`)
    }
    return handler.call(this, params, context)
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
