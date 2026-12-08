import type { TestOptions } from 'bun:test'
import { runAsActor } from '../server/source/ActorContext'
import type { OwnerDatabase } from '../server/source/Database'
import { withExecutionTransaction } from '../server/source/Database'
import { EXECUTION_HEADER } from '../server/source/ExecutionAssociation'
import { callerFile, testLane } from './caller'
import { preparedE2E } from './e2eEnvironment'
import { test } from './test'
import type { Visit } from './visit'
import { createVisit } from './visit'

/** The shared application request capability for one E2E test. */
export interface E2EServer {
  /** Request the shared application with the test's execution association. */
  request(path: string, init?: RequestInit): Promise<Response>,
}

/** The shared browser capability for one E2E test. */
export interface E2EBrowser {
  /** Visit the shared application with the test's execution association. */
  readonly visit: Visit,
}

/** The context for one transactionally registered E2E test. */
export interface E2EContext {
  /** The shared browser visit capability. */
  readonly browser: E2EBrowser,
  /** Restricted app-role operations bound to this test's rollback transaction. */
  readonly database: OwnerDatabase,
  /** The shared application request capability. */
  readonly server: E2EServer,
}

/** Options for one E2E registration. */
export interface E2EOptions extends TestOptions {
  /** Verified actor bound to direct test database work, or null for anonymous. */
  readonly actor?: string | null,
}

/** The callback accepted by {@link e2e}. */
export type E2EBody = (context: E2EContext) => unknown

/** A transactional E2E registration function. */
export type E2ERegistration = (
  label: string,
  body: E2EBody,
  options?: E2EOptions,
) => void

/** The native Basis test registration shape wrapped by {@link e2e}. */
type NativeRegistration = (label: string, body: () => unknown, options?: number | TestOptions) => void

/**
 * Wrap one native Basis registration with the transactional E2E context.
 * @param native - Native Basis registration or modifier.
 * @returns The E2E registration with the same modifier semantics.
 */
function registerE2E(native: NativeRegistration): E2ERegistration {
  return (label, body, options = {}): void => {
    const file = callerFile()
    if (!file || testLane(file) !== 'e2e') {
      throw new Error('Basis e2e() registration requires a .e2e test file')
    }
    const { actor = null, ...testOptions } = options
    native(label, async () => {
      const environment = preparedE2E()
      const origin = new URL(environment.url).origin
      const appRole = environment.artifact.appRole ?? 'basis_app'
      await runAsActor({ id: actor }, async () => {
        await withExecutionTransaction(environment.ownerDatabase, {
          actor,
          appRole,
          entities: environment.graph.definitions,
          owner: environment.database,
          schema: environment.graph.schema,
        }, async association => {
          const server: E2EServer = {
            request: async (path, init = {}) => {
              let target = new URL(path, environment.url)
              for (let redirects = 0; redirects < 5; redirects += 1) {
                if (target.origin !== origin) {
                  throw new Error(
                    'Basis: e2e server requests must target the shared application origin',
                  )
                }
                const headers = new Headers(init.headers)
                headers.set(EXECUTION_HEADER, association.token)
                const response = await fetch(target, {
                  ...init,
                  headers,
                  redirect: 'manual',
                })
                if (response.status < 300 || response.status >= 400) return response
                const location = response.headers.get('location')
                if (location === null) return response
                target = new URL(location, target)
              }
              throw new Error('Basis: e2e server request exceeded the redirect limit')
            },
          }
          const browser: E2EBrowser = {
            visit: createVisit(environment.url, association.token),
          }
          await body({ browser, database: association.database, server })
        })
      })
    }, testOptions)
  }
}

/**
 * Register one E2E test with the shared application and one rollback transaction.
 *
 * Direct database work, HTTP requests, and browser visits resolve to the same
 * restricted-role transaction. The transaction always rolls back. WebSocket and
 * SSE work are unsupported and fail closed.
 */
export const e2e = Object.assign(registerE2E(test), {
  concurrent: registerE2E(test.concurrent),
  only: registerE2E(test.only),
  serial: registerE2E(test.serial),
  skip: registerE2E(test.skip),
})
