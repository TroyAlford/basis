import { AsyncLocalStorage } from 'node:async_hooks'
import type { AdminConnection, OwnerDatabase } from './Database'

/** Request header carrying one transactional E2E execution association. */
export const EXECUTION_HEADER = 'x-basis-execution'

/** One live borrowed transaction and the capabilities that resolve to it. */
export interface ExecutionAssociation {
  /** Run explicit owner work through the same borrowed transaction. */
  asOwner<T>(work: (owner: OwnerDatabase) => Promise<T>): Promise<T>,
  /** Restricted app-role operations bound to the borrowed transaction. */
  readonly database: OwnerDatabase,
  /** End the association and make its token stale. */
  end(): void,
  /** Open one guarded owner-role administrative scope in the transaction. */
  openAdmin(): Promise<AdminConnection>,
  /** Serialize one associated request against this execution's borrowed scope. */
  runRequest<T>(work: () => Promise<T>): Promise<T>,
  /** Wait for every associated request started under this execution to settle. */
  settle(): Promise<void>,
  /** Opaque association token carried by associated requests. */
  readonly token: string,
  /** Bind one actor for work and restore the previous actor on the shared transaction. */
  withActor<T>(actor: string | null, work: () => T | Promise<T>): Promise<T>,
}

const storage = new AsyncLocalStorage<ExecutionAssociation>()
const associations = new Map<string, ExecutionAssociation>()

/**
 * Register one live execution association.
 * @param association - Association whose token will resolve requests.
 */
export function registerExecution(association: ExecutionAssociation): void {
  associations.set(association.token, association)
}

/**
 * Read the execution association for the active asynchronous scope.
 * @returns The association, or undefined outside prepared transactional work.
 */
export function currentExecution(): ExecutionAssociation | undefined {
  return storage.getStore()
}

/**
 * Run work under one execution association without crossing a request boundary.
 * @param association - The live association.
 * @param work - Work that resolves canonical database operations.
 * @returns The work result.
 */
export function runInExecution<T>(
  association: ExecutionAssociation,
  work: () => T | Promise<T>,
): T | Promise<T> {
  return storage.run(association, work)
}

/**
 * Remove one execution association.
 * @param token - Association token.
 */
export function removeExecution(token: string): void {
  associations.delete(token)
}

/**
 * Resolve one request token and run it through the association's serialized scope.
 * @param token - Opaque association token from the request header.
 * @param work - Request dispatch work.
 * @returns The request result.
 * @throws {Error} When the token is missing, stale, or already ended.
 */
export async function runWithExecution<T>(
  token: string,
  work: () => Promise<T>,
): Promise<T> {
  const association = associations.get(token)
  if (!association) {
    throw new Error('Basis: transactional E2E execution association is missing or expired')
  }
  return await association.runRequest(() => storage.run(association, work))
}
