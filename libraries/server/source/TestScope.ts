import { AsyncLocalStorage } from 'node:async_hooks'
import type { OwnerDatabase } from './Database'

const scopes = new Map<string, OwnerDatabase>()
const active = new AsyncLocalStorage<OwnerDatabase>()

/**
 * Register one opaque test scope token.
 * @param token - Opaque same-origin test token.
 * @param database - Scoped operational database capability.
 * @returns A function that unregisters the token.
 */
export function registerTestScope(token: string, database: OwnerDatabase): () => void {
  scopes.set(token, database)
  return () => {
    scopes.delete(token)
  }
}

/**
 * Run work under one test scope token, failing closed when it is missing or expired.
 * @param token - Opaque same-origin test token.
 * @param work - Work that may access the scoped database.
 * @returns The work result.
 */
export function runTestScope<T>(token: string | null, work: () => T): T {
  if (!token) return work()
  const database = scopes.get(token)
  if (!database) throw new Error('Test database scope is missing or expired')
  return active.run(database, work)
}

/**
 * Read the active test scope database.
 * @returns The scoped capability, or undefined outside a test request.
 */
export function currentTestScope(): OwnerDatabase | undefined {
  return active.getStore()
}
