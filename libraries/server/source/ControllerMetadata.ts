import type { HttpVerb } from '../../utilities'
import { normalizeTemplate } from './RouteTemplate'

/** One relative route declared on a controller method. */
export interface ControllerRoute {
  /** The relative route template. */
  readonly template: string,
  /** The HTTP verb for the route. */
  readonly verb: HttpVerb,
}

/** One effective controller operation after inheritance and overrides. */
export interface ControllerOperation extends ControllerRoute {
  /** The prototype method name that owns the operation. */
  readonly method: string,
}

/** One operation plus the prototype level that declared it. */
interface ResolvedOperation extends ControllerOperation {
  /** The prototype-chain level that declared the operation. */
  readonly level: number,
}

/** A decorated controller method function used as a route metadata key. */
type DecoratedMethod = (...args: never[]) => unknown

/*
 * Standard method decorators receive the method function rather than the
 * declaring prototype. Keying by the function keeps each declaration isolated:
 * an override carries its own metadata, while an undecorated override resolves
 * to the inherited declaration at composition time. The WeakMap is populated
 * during class definition and only read during registration, so it never
 * mutates inherited metadata.
 */
const ROUTES = new WeakMap<DecoratedMethod, ControllerRoute[]>()

/**
 * Record one route declaration for a decorated controller method.
 * @param method - The method function receiving the declaration.
 * @param verb - The HTTP verb for the route.
 * @param template - The relative route template.
 */
export function addControllerRoute(method: DecoratedMethod, verb: HttpVerb, template: string): void {
  const routes = ROUTES.get(method) ?? []
  routes.push({ template: normalizeTemplate(template), verb })
  ROUTES.set(method, routes)
}

/**
 * Resolve the effective decorated operations for a controller class.
 *
 * The prototype chain is scanned from base to concrete. A decorated override
 * replaces every inherited declaration for the same method name, while an
 * undecorated override keeps the inherited declarations and resolves to the
 * concrete method at request time. A same verb and template declared by a
 * different method in a subclass replaces the inherited declaration; the same
 * collision within one class is ambiguous and rejected.
 * @param controller - The concrete controller class to inspect.
 * @param controller.name - The class name used in configuration errors.
 * @param controller.prototype - The concrete controller prototype.
 * @returns The effective operations in declaration order.
 */
export function collectControllerOperations(
  controller: { readonly name: string, readonly prototype: object },
): ControllerOperation[] {
  const levels: object[] = []
  let prototype = controller.prototype as object | null
  while (prototype && prototype !== Object.prototype) {
    levels.push(prototype)
    prototype = Object.getPrototypeOf(prototype)
  }
  levels.reverse()

  const operations: ResolvedOperation[] = []
  levels.forEach((level, levelIndex) => {
    for (const name of Object.getOwnPropertyNames(level)) {
      if (name === 'constructor') continue
      const descriptor = Object.getOwnPropertyDescriptor(level, name)
      if (!descriptor || typeof descriptor.value !== 'function') continue

      const declarations = ROUTES.get(descriptor.value as DecoratedMethod)
      if (!declarations) continue

      for (let index = operations.length - 1; index >= 0; index -= 1) {
        if (operations[index]?.method === name) operations.splice(index, 1)
      }

      for (const declaration of declarations) {
        const collision = operations.findIndex(operation => operation.verb === declaration.verb
          && operation.template === declaration.template)

        if (collision !== -1) {
          const existing = operations[collision]
          if (existing && existing.level === levelIndex) {
            const route = `${declaration.verb} ${declaration.template}`
            throw new Error(`Basis: controller "${controller.name}" declares ${route} more than once`)
          }
          operations.splice(collision, 1)
        }

        operations.push({
          level: levelIndex,
          method: name,
          template: declaration.template,
          verb: declaration.verb,
        })
      }
    }
  })

  return operations.map(({ method, template, verb }) => ({ method, template, verb }))
}
