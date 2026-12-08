import { AsyncLocalStorage } from 'node:async_hooks'
import type { OwnerDatabase } from './Database'

/** Request header carrying one transactional E2E execution association. */
export const EXECUTION_HEADER = 'x-basis-execution'

/** Failure to resolve an execution association to its owning database. */
export class ExecutionAssociationError extends Error {
  /**
   * Create one association resolution failure.
   * @param message - Human-readable association failure.
   */
  constructor(message: string) {
    super(message)
    this.name = 'ExecutionAssociationError'
  }
}

/** One live borrowed transaction and the capabilities that resolve to it. */
export interface ExecutionAssociation {
  /** Run explicit owner work through the same guarded borrowed transaction. */
  asOwner<T>(work: (owner: OwnerDatabase) => Promise<T>): Promise<T>,
  /** Reject a top-level operation invoked inside this transaction's savepoint. */
  assertTopLevel(): void,
  /** Restricted app-role capability exposed to direct test work. */
  readonly database: OwnerDatabase,
  /** End the association and make its token stale. */
  end(): void,
  /** The exact canonical managed database that owns this execution. */
  readonly owner: object,
  /** Serialize one associated request inside the borrowed transaction. */
  runRequest<T>(work: () => Promise<T>): Promise<T>,
  /** Restricted app-role capability resolved by the stable server database. */
  readonly serverDatabase: OwnerDatabase,
  /** Wait for every accepted request and settle the association for rollback. */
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
 * Resolve one request token and run it through the association's native scope.
 * @param token - Opaque association token from the request header.
 * @param owner - The canonical managed database dispatching the request.
 * @param work - Request dispatch work.
 * @returns The request result.
 * @throws {ExecutionAssociationError} When the token is missing, stale, or owned by another database.
 */
export async function runWithExecution<T>(
  token: string,
  owner: object,
  work: () => Promise<T>,
): Promise<T> {
  const association = associations.get(token)
  if (!association) {
    throw new ExecutionAssociationError(
      'Basis: transactional E2E execution association is missing or expired',
    )
  }
  if (association.owner !== owner) {
    throw new ExecutionAssociationError(
      'Basis: transactional E2E execution association belongs to another database',
    )
  }
  return await association.runRequest(() => storage.run(association, work))
}
