import type { HttpVerb } from '../../utilities'
import type { ControllerClass } from '../source/Controller'
import type { RouteContext } from './RouteContext'

/** A function-based API handler registered through a route registrar. */
export type ApiHandler<
  AppContext extends object,
  Params extends object = object,
> = (
  params: Params,
  context: RouteContext<AppContext>,
) => Response | Promise<Response>

/**
 * The shared registration contract for function endpoints and controllers.
 *
 * `Server` implements the root registrar. A controller's static `routes` hook
 * receives the same contract scoped to its mount, so ordinary function routes
 * and child controller mounts use one registration mechanism.
 */
export interface RouteRegistrar<AppContext extends object = Record<string, never>> {
  /**
   * Register a function endpoint at a template relative to this registrar.
   * @param verbs - The HTTP methods to handle.
   * @param template - The relative template URI to handle.
   * @param handler - The handler for the API route.
   * @returns This registrar for fluent composition.
   */
  api<Params extends object = object>(
    verbs: HttpVerb[],
    template: string,
    handler: ApiHandler<AppContext, Params>,
  ): RouteRegistrar<AppContext>,

  /**
   * Mount a controller at a template relative to this registrar.
   * @param template - The relative template URI to mount.
   * @param controller - The controller class to mount.
   * @returns This registrar for fluent composition.
   */
  controller<Params extends object = object>(
    template: string,
    controller: ControllerClass<AppContext, Params>,
  ): RouteRegistrar<AppContext>,
}
