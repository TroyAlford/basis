import type { HttpVerb } from '../../utilities'
import type { RouteContext } from '../types/RouteContext'
import type { ApiHandler, RouteRegistrar } from '../types/RouteRegistrar'
import type { ControllerClass } from './Controller'
import { collectControllerOperations } from './ControllerMetadata'
import { joinTemplate } from './RouteTemplate'

/** One fully qualified route queued by a controller composition. */
export interface ComposedRoute<AppContext extends object> {
  /** The handler for the route. */
  readonly handler: (params: object, context: RouteContext<AppContext>) => Response | Promise<Response>,
  /** The supported HTTP verbs. */
  readonly verbs: HttpVerb[],
}

/**
 * The registration state shared by one controller mount composition.
 *
 * A composition starts at a root `Server.controller` call and includes every
 * nested child controller reached from that controller's static `routes` hook.
 * Routes are buffered until the whole composition validates, then committed to
 * the server's existing route table in matching order.
 */
export interface ControllerRegistration<AppContext extends object> {
  /** Fully qualified templates registered by decorated methods. */
  readonly decoratedTemplates: Set<string>,
  /** Fully qualified templates registered by explicit `api` calls. */
  readonly explicitTemplates: Set<string>,
  /** The fully qualified prefix of the controller currently being mounted. */
  readonly path: string,
  /** Fully qualified routes queued by this composition. */
  readonly routes: Map<string, ComposedRoute<AppContext>>,
  /** Controller classes already being mounted in this recursive composition. */
  readonly stack: readonly object[],
}

/** One fully qualified template and the operations registered at it. */
interface RouteGroup {
  /** The fully qualified route template. */
  readonly template: string,
  /** The declared method name for each supported HTTP verb. */
  readonly verbs: Map<HttpVerb, string>,
}

/** A template's static and parameter segment counts. */
interface RouteSpecificity {
  /** The number of parameter segments. */
  readonly parameters: number,
  /** The number of static segments. */
  readonly statics: number,
}

/**
 * Mount one controller and recursively mount its declared children.
 * @param registration - The current composition state.
 * @param template - The relative template for this controller mount.
 * @param controller - The controller class to mount.
 */
export function mountController<AppContext extends object, Params extends object>(
  registration: ControllerRegistration<AppContext>,
  template: string,
  controller: ControllerClass<AppContext, Params>,
): void {
  if (registration.stack.includes(controller)) {
    const chain = [...registration.stack, controller]
      .map(value => (value as { name?: string }).name || '<anonymous>')
      .join(' -> ')
    throw new Error(`Basis: controller containment cycle detected: ${chain}`)
  }

  const path = joinTemplate(registration.path, template)
  const groups = groupControllerOperations(controller, path)

  for (const group of groups) {
    if (registration.explicitTemplates.has(group.template)) {
      throw new Error(
        `Basis: "${group.template}" is declared by both a decorated controller method and an explicit api route`,
      )
    }
    if (registration.decoratedTemplates.has(group.template)) {
      throw new Error(`Basis: "${group.template}" is declared by more than one controller`)
    }

    registration.decoratedTemplates.add(group.template)
    registration.routes.set(group.template, {
      handler: (params, context) => {
        const method = group.verbs.get(context.request.method as HttpVerb)
        if (!method) {
          throw new Error(
            `Basis: controller does not implement ${context.request.method} for "${group.template}"`,
          )
        }

        const instance = new controller(context, params as Params)
        const handler = Reflect.get(instance, method) as unknown
        if (typeof handler !== 'function') {
          throw new Error(`Basis: controller method "${method}" is not callable`)
        }
        return handler.call(instance) as Response | Promise<Response>
      },
      verbs: [...group.verbs.keys()],
    })
  }

  const registrar = createScopedRegistrar({
    decoratedTemplates: registration.decoratedTemplates,
    explicitTemplates: registration.explicitTemplates,
    path,
    routes: registration.routes,
    stack: [...registration.stack, controller],
  })
  controller.routes?.(registrar)
}

/**
 * Order composed routes so literal segments precede parameter segments.
 *
 * Ties keep the composition's insertion order.
 * @param routes - The queued routes for one controller composition.
 * @returns The routes in matching order.
 */
export function sortComposedRoutes<AppContext extends object>(
  routes: ReadonlyMap<string, ComposedRoute<AppContext>>,
): [string, ComposedRoute<AppContext>][] {
  return [...routes.entries()].sort(([left], [right]) => compareTemplates(left, right))
}

/**
 * Build a prefix-bound registrar for one controller's static `routes` hook.
 * @param registration - The registration state for the controller's mount.
 * @returns The scoped registrar.
 */
function createScopedRegistrar<AppContext extends object>(
  registration: ControllerRegistration<AppContext>,
): RouteRegistrar<AppContext> {
  const registrar: RouteRegistrar<AppContext> = {
    api: <Params extends object = object>(
      verbs: HttpVerb[],
      template: string,
      handler: ApiHandler<AppContext, Params>,
    ): RouteRegistrar<AppContext> => {
      const fullTemplate = joinTemplate(registration.path, template)
      if (registration.decoratedTemplates.has(fullTemplate)) {
        throw new Error(
          `Basis: "${fullTemplate}" is declared by both a decorated controller method and an explicit api route`,
        )
      }
      registration.explicitTemplates.add(fullTemplate)
      registration.routes.set(fullTemplate, {
        handler: (params, context) => handler(params as Params, context),
        verbs,
      })
      return registrar
    },
    controller: <Params extends object = object>(
      template: string,
      controller: ControllerClass<AppContext, Params>,
    ): RouteRegistrar<AppContext> => {
      mountController(registration, template, controller)
      return registrar
    },
  }
  return registrar
}

/**
 * Group a controller's effective operations by fully qualified template.
 * @param controller - The controller class being mounted.
 * @param path - The fully qualified mount prefix.
 * @returns The groups in declaration order.
 */
function groupControllerOperations<AppContext extends object, Params extends object>(
  controller: ControllerClass<AppContext, Params>,
  path: string,
): RouteGroup[] {
  const groups = new Map<string, RouteGroup>()

  for (const operation of collectControllerOperations(controller)) {
    const template = joinTemplate(path, operation.template)
    let group = groups.get(template)
    if (!group) {
      group = { template, verbs: new Map() }
      groups.set(template, group)
    }
    if (group.verbs.has(operation.verb)) {
      throw new Error(
        `Basis: controller "${controller.name}" declares ${operation.verb} ${template} more than once`,
      )
    }
    group.verbs.set(operation.verb, operation.method)
  }

  return [...groups.values()]
}

/**
 * Compare two route templates by specificity.
 * @param left - The first route template.
 * @param right - The second route template.
 * @returns The comparison result.
 */
function compareTemplates(left: string, right: string): number {
  const leftSpecificity = routeSpecificity(left)
  const rightSpecificity = routeSpecificity(right)
  return rightSpecificity.statics - leftSpecificity.statics
    || leftSpecificity.parameters - rightSpecificity.parameters
}

/**
 * Count a template's static and parameter path segments.
 * @param template - The fully qualified template.
 * @returns The segment counts.
 */
function routeSpecificity(template: string): RouteSpecificity {
  const [path = ''] = template.split('?')
  const segments = path.split('/').filter(Boolean)
  let parameters = 0
  for (const segment of segments) {
    if (segment.startsWith(':')) parameters += 1
  }
  return { parameters, statics: segments.length - parameters }
}
