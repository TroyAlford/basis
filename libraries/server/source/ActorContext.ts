import { AsyncLocalStorage } from 'node:async_hooks'
import { currentExecution } from './ExecutionAssociation'

/** One request-scoped canonical actor, with anonymous represented explicitly. */
export interface RequestActor {
  /** The canonical User id, or null for an anonymous request. */
  readonly id: string | null,
}

const storage = new AsyncLocalStorage<RequestActor>()

/**
 * Run work under one request actor.
 * @param actor - The canonical actor, or null for anonymous.
 * @param callback - Work that may open native transactions.
 * @returns The callback result.
 */
export function runAsActor<T>(actor: RequestActor, callback: () => T): T {
  return storage.run(actor, callback)
}

/**
 * Run one verified request under its actor.
 *
 * When a transactional E2E execution is active, also bind the actor on the
 * borrowed transaction and restore the previous actor afterward, including on
 * failure. Outside that prepared runtime this is the existing actor scope.
 * @param actor - The verified request actor, or anonymous.
 * @param callback - Request work.
 * @returns The callback result.
 */
export async function runAsRequestActor<T>(
  actor: RequestActor,
  callback: () => T | Promise<T>,
): Promise<T> {
  const execution = currentExecution()
  return await storage.run(actor, async () => {
    if (!execution) return await callback()
    return await execution.withActor(actor.id, callback)
  })
}

/**
 * Read the actor for the active request context.
 * @returns The actor, or undefined outside a request.
 */
export function currentActor(): RequestActor | undefined {
  return storage.getStore()
}
