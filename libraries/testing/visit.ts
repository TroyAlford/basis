import type { Page } from 'playwright'
import type { Viewport } from './browser'
import { withPage } from './browser'
import type { NetworkOptions } from './network'
import type { NetworkExecution } from './network'
import { installNetwork } from './network'

/** Options for one deterministic application visit. */
export interface VisitOptions extends NetworkOptions {
  /** Runs before navigation, for page setup such as `page.addInitScript(...)`. */
  init?: (page: Page) => unknown,
  /** Viewport override. */
  viewport?: Viewport,
}

/** A visit callback receiving the navigated page. */
export type VisitCallback<T> = (page: Page) => Promise<T> | T

/** One deterministic page visitor for a running application. */
export interface Visit {
  <T>(path: string, fn: VisitCallback<T>): Promise<T>,
  <T>(path: string, options: VisitOptions, fn: VisitCallback<T>): Promise<T>,
}

/**
 * Build the deterministic page visitor for one running application.
 * @param url - Base application URL.
 * @param executionToken - Optional transactional E2E association token.
 * @param assertTopLevel - Optional admission assertion run before page acquisition.
 * @returns The visit function.
 */
export function createVisit(
  url: string,
  executionToken?: string,
  assertTopLevel?: () => void,
): Visit {
  return async <T>(
    path: string,
    optionsOrFn: VisitOptions | VisitCallback<T>,
    maybeFn?: VisitCallback<T>,
  ): Promise<T> => {
    assertTopLevel?.()
    const visitOptions: VisitOptions = typeof optionsOrFn === 'function' ? {} : optionsOrFn
    const callback = (typeof optionsOrFn === 'function' ? optionsOrFn : maybeFn) as VisitCallback<T>

    return await withPage(async page => {
      const networkExecution: NetworkExecution | undefined = executionToken === undefined
        ? undefined
        : { origin: url, token: executionToken }
      await installNetwork(page, visitOptions, networkExecution)
      if (visitOptions.init) await visitOptions.init(page)
      await page.goto(`${url}${path}`, { waitUntil: 'load' })
      return await callback(page)
    }, { viewport: visitOptions.viewport })
  }
}
