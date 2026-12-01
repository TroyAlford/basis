import type { ILogger } from '../../utilities'
import { HttpVerb } from '../../utilities'
import type { RouteContext } from '../types/RouteContext'
import type { RouteRegistrar } from '../types/RouteRegistrar'
import { addControllerRoute } from './ControllerMetadata'
import type { Database } from './Database'

/** A synchronous or asynchronous controller response. */
type ControllerResponse = Response | Promise<Response>

/** A method decorator that declares a relative controller route. */
type MethodRouteDecorator = <This, Return extends ControllerResponse>(
  value: (this: This) => Return,
  context: ClassMethodDecoratorContext<This, (this: This) => Return>,
) => void

/**
 * A concrete controller constructor the server mounts.
 *
 * Basis owns construction so it can supply the resolved request context and
 * route parameters and create a fresh instance for every request. A controller
 * may also declare child controllers and function routes through its optional
 * static `routes` hook.
 */
export type ControllerClass<
  AppContext extends object = Record<string, never>,
  Params extends object = object,
> = (new (
  context: RouteContext<AppContext>,
  params: Params,
) => Controller<AppContext, Params>) & {
  routes?(registrar: RouteRegistrar<AppContext>): void,
}

/**
 * A request-scoped API controller.
 *
 * A controller claims a resource subtree. It decorates relative operations
 * with {@link Get}, {@link Post}, {@link Put}, {@link Patch}, {@link Delete},
 * or {@link Options}, and may mount child controllers in its static `routes`
 * hook. Basis resolves the composed routes at registration and constructs a
 * fresh controller for each request with the resolved {@link RouteContext} and
 * all matched route parameters.
 *
 * Methods and inherited helpers read the request through the protected fields
 * below, so request-specific state cannot leak between concurrent requests.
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
  /** All route parameters matched for this request, including ancestor params. */
  protected readonly params: Params
  /** The incoming request. */
  protected readonly request: Request

  /**
   * Create a request-scoped controller.
   * @param context - The resolved request context.
   * @param params - All matched route parameters.
   */
  constructor(context: RouteContext<AppContext>, params: Params) {
    this.context = context.context
    this.db = context.db
    this.identity = context.identity
    this.logger = context.logger
    this.params = params
    this.request = context.request
  }
}

/**
 * Declare a `DELETE` operation at a relative route.
 * @param template - The relative route template; empty means the mount root.
 * @returns The method decorator.
 */
export function Delete(template = ''): MethodRouteDecorator {
  return route(HttpVerb.Delete, template)
}

/**
 * Declare a `GET` operation at a relative route.
 * @param template - The relative route template; empty means the mount root.
 * @returns The method decorator.
 */
export function Get(template = ''): MethodRouteDecorator {
  return route(HttpVerb.Get, template)
}

/**
 * Declare an `OPTIONS` operation at a relative route.
 * @param template - The relative route template; empty means the mount root.
 * @returns The method decorator.
 */
export function Options(template = ''): MethodRouteDecorator {
  return route(HttpVerb.Options, template)
}

/**
 * Declare a `PATCH` operation at a relative route.
 * @param template - The relative route template; empty means the mount root.
 * @returns The method decorator.
 */
export function Patch(template = ''): MethodRouteDecorator {
  return route(HttpVerb.Patch, template)
}

/**
 * Declare a `POST` operation at a relative route.
 * @param template - The relative route template; empty means the mount root.
 * @returns The method decorator.
 */
export function Post(template = ''): MethodRouteDecorator {
  return route(HttpVerb.Post, template)
}

/**
 * Declare a `PUT` operation at a relative route.
 * @param template - The relative route template; empty means the mount root.
 * @returns The method decorator.
 */
export function Put(template = ''): MethodRouteDecorator {
  return route(HttpVerb.Put, template)
}

/**
 * Build the shared route decorator for one HTTP verb.
 * @param verb - The HTTP verb to declare.
 * @param template - The relative route template.
 * @returns The method decorator.
 */
function route(verb: HttpVerb, template: string): MethodRouteDecorator {
  return <This, Return extends ControllerResponse>(
    value: (this: This) => Return,
    context: ClassMethodDecoratorContext<This, (this: This) => Return>,
  ): void => {
    if (context.kind !== 'method' || context.private || context.static) {
      throw new Error('Basis: controller route decorators require a public instance method')
    }
    addControllerRoute(value, verb, template)
  }
}
