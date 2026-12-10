type Callback<T> = () => T | Promise<T>

interface Options {
  interval?: number,
  maxAttempts?: number,
}

/**
 * Basis's condition-wait budget, in milliseconds.
 *
 * Consumers do not own this budget. `waitFor` never waits longer than this
 * value, even if a runtime caller supplies a larger option; compliance reports
 * every explicit override so the budget stays visible in source.
 */
export const WAIT_FOR_TIMEOUT = 2_000

/** Basis's polling interval, in milliseconds. */
export const WAIT_FOR_INTERVAL = 20

/** The file that owns the polling implementation, used to skip internal frames. */
const MODULE_FILE = `${import.meta.dir}/waitFor.ts`

/** The consumer frames that declared a condition wait. */
interface CallSite {
  /** The innermost consumer frame. */
  frame: string,
  /** Every consumer frame, suitable for an error stack. */
  stack: string,
}

/**
 * Capture the consumer frames that declared the condition wait.
 *
 * A timeout otherwise points at Basis's timer callback, which says nothing
 * about the condition that failed. Keeping the declaring frames makes the error
 * identify the consumer call site directly.
 * @returns The declaring frame and its consumer stack.
 */
const callSite = (): CallSite => {
  const location = new Error()
  if (typeof Error.captureStackTrace === 'function') {
    Error.captureStackTrace(location, waitFor)
  }
  const frames = (location.stack ?? '').split('\n').slice(1)
    .map(frame => frame.trim())
    .filter(frame => frame.startsWith('at ') && !frame.includes(MODULE_FILE))
  return {
    frame: frames[0] ?? 'at an unknown call site',
    stack: frames.join('\n'),
  }
}

/**
 * Wait until a callback produces a truthy value.
 *
 * Polling ends exactly once. Resolution, callback rejection, the condition
 * timeout, and attempt exhaustion all clear the outstanding timer and stop any
 * future callback invocation. A timeout or exhaustion error names the consumer
 * call site that declared the condition.
 * @param callback - The condition to poll.
 * @param options - Optional interval and attempt limit.
 * @returns The first truthy callback result.
 */
export const waitFor = <T>(callback: Callback<T>, options: Options = {}): Promise<T> => (
  new Promise<T>((resolve, reject) => {
    const { interval = WAIT_FOR_INTERVAL, maxAttempts } = options
    /*
     * The option is intentionally absent from the public type. A JavaScript
     * caller can still supply one, so the runtime clamps it rather than ever
     * waiting longer than the Basis budget.
     */
    const requestedTimeout = (options as { timeout?: number }).timeout
    const timeout = requestedTimeout === undefined
      ? WAIT_FOR_TIMEOUT
      : Math.min(requestedTimeout, WAIT_FOR_TIMEOUT)
    const declaring = callSite()

    let attempts = 0
    let settled = false
    let expiry: ReturnType<typeof setTimeout> | null = null
    let poll: ReturnType<typeof setTimeout> | null = null

    const failure = (message: string): Error => {
      const error = new Error(`${message} (${declaring.frame})`)
      error.stack = `${error.name}: ${error.message}\n${declaring.stack || declaring.frame}`
      return error
    }

    const clearExpiry = (): void => {
      if (expiry === null) return
      clearTimeout(expiry)
      expiry = null
    }

    const clearPoll = (): void => {
      if (poll === null) return
      clearTimeout(poll)
      poll = null
    }

    const settle = (complete: () => void): void => {
      if (settled) return
      settled = true
      clearExpiry()
      clearPoll()
      complete()
    }

    const rejectWith = (error: Error): void => {
      settle(() => reject(error))
    }

    expiry = setTimeout(() => {
      rejectWith(failure('waitFor: timeout reached'))
    }, Math.max(0, timeout))

    const attempt = async (): Promise<void> => {
      if (settled) return
      if (maxAttempts !== undefined && attempts >= maxAttempts) {
        rejectWith(failure('waitFor: maxAttempts reached'))
        return
      }

      attempts += 1

      let result: T
      try {
        result = await callback()
      } catch (error) {
        rejectWith(error instanceof Error ? error : new Error(String(error)))
        return
      }

      if (settled) return
      if (result) {
        settle(() => resolve(result))
        return
      }

      poll = setTimeout(() => {
        poll = null
        void attempt()
      }, Math.max(0, interval))
    }

    void attempt()
  })
)
