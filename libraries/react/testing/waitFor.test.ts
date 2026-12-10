import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test'
import { WAIT_FOR_TIMEOUT, waitFor } from './waitFor'

/*
 * These are deterministic lifecycle regressions: fake timers drive the poll and
 * expiry clocks, and `jest.getTimerCount()` proves settlement leaves no timer
 * behind. No test sleeps or depends on wall-clock scheduling.
 */
const flush = async (milliseconds: number): Promise<void> => {
  /*
   * Let the current attempt settle before advancing the fake clock; the next
   * poll timer is scheduled from that continuation.
   */
  for (let tick = 0; tick < 6; tick += 1) await Promise.resolve()
  jest.advanceTimersByTime(milliseconds)
  for (let tick = 0; tick < 6; tick += 1) await Promise.resolve()
}

/** A promise the test settles explicitly. */
interface Deferred<T> {
  promise: Promise<T>,
  reject: (reason: unknown) => void,
  resolve: (value: T) => void,
}

/**
 * Create a promise whose settlement the test controls.
 * @returns The promise and its settlement functions.
 */
const deferred = <T>(): Deferred<T> => {
  let resolve: ((value: T) => void) | null = null
  let reject: ((reason: unknown) => void) | null = null
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve
    reject = onReject
  })
  return {
    promise,
    reject: reason => { reject?.(reason) },
    resolve: value => { resolve?.(value) },
  }
}

describe('waitFor lifecycle', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  test('resolves on the first truthy result and stops polling', async () => {
    let calls = 0
    const promise = waitFor(() => {
      calls += 1
      return calls === 2 ? 'ready' : false
    }, { interval: 1_000 })

    expect(calls).toBe(1)
    await flush(1_000)
    await expect(promise).resolves.toBe('ready')
    expect(jest.getTimerCount()).toBe(0)

    await flush(5_000)
    expect(calls).toBe(2)
  })

  test('propagates a callback rejection and stops polling', async () => {
    const failure = new Error('condition failed')
    let calls = 0
    const promise = waitFor(() => {
      calls += 1
      throw failure
    }, { interval: 1_000 })

    await expect(promise).rejects.toBe(failure)
    expect(calls).toBe(1)
    expect(jest.getTimerCount()).toBe(0)

    await flush(5_000)
    expect(calls).toBe(1)
  })

  test('times out and leaves no callback invocation or timer behind', async () => {
    let calls = 0
    const promise = waitFor(() => {
      calls += 1
      return false
    }, { interval: 1_000 })

    expect(calls).toBe(1)
    await flush(1_000)
    expect(calls).toBe(2)
    await flush(1_000)
    await expect(promise).rejects.toThrow('waitFor: timeout reached')

    const callsAtTimeout = calls
    expect(jest.getTimerCount()).toBe(0)

    await flush(10_000)
    expect(calls).toBe(callsAtTimeout)
    expect(jest.getTimerCount()).toBe(0)
  })

  test('stops at maxAttempts without waiting for the timeout', async () => {
    let calls = 0
    const promise = waitFor(() => {
      calls += 1
      return false
    }, { interval: 100, maxAttempts: 2 })

    await flush(100)
    await flush(100)
    await expect(promise).rejects.toThrow('waitFor: maxAttempts reached')
    expect(calls).toBe(2)
    expect(jest.getTimerCount()).toBe(0)

    await flush(10_000)
    expect(calls).toBe(2)
  })

  test('times out while a callback is pending and ignores its later resolution', async () => {
    const pending = deferred<boolean>()
    let calls = 0
    const promise = waitFor(() => {
      calls += 1
      return pending.promise
    }, { interval: 1_000 })

    expect(calls).toBe(1)
    await flush(WAIT_FOR_TIMEOUT)
    await expect(promise).rejects.toThrow('waitFor: timeout reached')

    const callsAtTimeout = calls
    pending.resolve(true)
    await flush(10_000)
    expect(calls).toBe(callsAtTimeout)
    expect(jest.getTimerCount()).toBe(0)
  })

  test('times out while a callback is pending and absorbs its later rejection', async () => {
    const pending = deferred<boolean>()
    let calls = 0
    const promise = waitFor(() => {
      calls += 1
      return pending.promise
    }, { interval: 1_000 })

    await flush(WAIT_FOR_TIMEOUT)
    await expect(promise).rejects.toThrow('waitFor: timeout reached')

    pending.reject(new Error('late condition failure'))
    await flush(10_000)
    expect(calls).toBe(1)
    expect(jest.getTimerCount()).toBe(0)
  })

  test('preserves a non-Error callback rejection reason', async () => {
    const failure = { reason: 'condition failed' }
    const promise = waitFor(() => {
      throw failure
    }, { interval: 1_000 })

    const caught = await promise.catch((reason: unknown) => reason)
    expect(caught).toBe(failure)
    expect(jest.getTimerCount()).toBe(0)
  })

  test('reports the consumer call site instead of the timer', async () => {
    const promise = waitFor(() => false, { interval: 1_000 })

    await flush(WAIT_FOR_TIMEOUT)
    const error = await promise.catch((failure: unknown) => failure)

    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toContain('waitFor: timeout reached')
    expect((error as Error).message).toContain('waitFor.test.ts')
    expect((error as Error).stack).toContain('waitFor.test.ts')
  })

  test('ignores a shorter legacy timeout option', async () => {
    let calls = 0
    let state = 'pending'
    const promise = waitFor(() => {
      calls += 1
      return false
    }, { interval: 1_000, timeout: 1 } as never)
    void promise.then(
      () => { state = 'resolved' },
      () => { state = 'rejected' },
    )

    await flush(1_000)
    expect(calls).toBe(2)
    expect(state).toBe('pending')
    expect(jest.getTimerCount()).toBeGreaterThan(0)

    await flush(1_000)
    await expect(promise).rejects.toThrow('waitFor: timeout reached')
    expect(jest.getTimerCount()).toBe(0)
  })

  test('ignores a larger legacy timeout option', async () => {
    let calls = 0
    const promise = waitFor(() => {
      calls += 1
      return false
    }, { interval: 1_000, timeout: 60_000 } as never)

    await flush(1_000)
    await flush(1_000)
    await expect(promise).rejects.toThrow('waitFor: timeout reached')

    const callsAtTimeout = calls
    await flush(60_000)
    expect(calls).toBe(callsAtTimeout)
    expect(jest.getTimerCount()).toBe(0)
  })
})
