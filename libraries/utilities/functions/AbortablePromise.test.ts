import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test'
import { AbortablePromise } from './AbortablePromise'
import { noop } from './noop'

describe('AbortablePromise', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  test('should resolve with the correct value', async () => {
    const promise = new AbortablePromise<string>(resolve => {
      setTimeout(() => resolve('success'), 10)
    })

    jest.advanceTimersByTime(10)
    await expect(promise).resolves.toBe('success')
  })

  test('should reject with the correct error', async () => {
    const promise = new AbortablePromise<string>((_resolve, reject) => {
      setTimeout(() => reject(new Error('test error')), 10)
    })

    jest.advanceTimersByTime(10)
    await expect(promise).rejects.toThrow('test error')
  })

  test('should abort and reject with AbortError', async () => {
    const promise = new AbortablePromise<string>((_resolve, reject, signal) => {
      signal.addEventListener('abort', () => {
        reject(new Error('AbortError'))
      })

      setTimeout(() => undefined, 100)
    })

    promise.abort()

    await expect(promise).rejects.toThrow('AbortError')
  })

  test('should abort a promise that takes time to resolve', async () => {
    let resolved = false
    const promise = new AbortablePromise<string>((resolve, reject, signal) => {
      setTimeout(() => {
        if (!signal.aborted) {
          resolved = true
          resolve('success')
        }
      }, 100)

      signal.addEventListener('abort', () => {
        reject(new Error('AbortError'))
      })
    })

    jest.advanceTimersByTime(50)
    promise.abort()

    await expect(promise).rejects.toThrow('AbortError')

    jest.advanceTimersByTime(100)
    expect(resolved).toBe(false)
  })

  test('should handle multiple abort calls gracefully', async () => {
    const promise = new AbortablePromise<string>((_resolve, reject, signal) => {
      signal.addEventListener('abort', () => {
        reject(new Error('AbortError'))
      })

      setTimeout(() => undefined, 100)
    })

    promise.abort()
    promise.abort()
    promise.abort()

    await expect(promise).rejects.toThrow('AbortError')
  })

  test('should work with then() method', async () => {
    const promise = new AbortablePromise<number>(resolve => {
      setTimeout(() => resolve(42), 10)
    })

    jest.advanceTimersByTime(10)
    await expect(promise.then(value => value * 2)).resolves.toBe(84)
  })

  test('should work with catch() method', async () => {
    const promise = new AbortablePromise<string>((_resolve, reject) => {
      setTimeout(() => reject(new Error('test error')), 10)
    })

    jest.advanceTimersByTime(10)
    await expect(promise.catch((error: Error) => `caught: ${error.message}`))
      .resolves.toBe('caught: test error')
  })

  test('should work with finally() method', async () => {
    let finallyCalled = false
    const promise = new AbortablePromise<string>(resolve => {
      setTimeout(() => resolve('success'), 10)
    })

    jest.advanceTimersByTime(10)
    await expect(promise.finally(() => {
      finallyCalled = true
    })).resolves.toBe('success')
    expect(finallyCalled).toBe(true)
  })

  test('should preserve abort functionality through then()', async () => {
    const promise = new AbortablePromise<number>((resolve, reject, signal) => {
      const timeout = setTimeout(() => resolve(42), 100)

      signal.addEventListener('abort', () => {
        clearTimeout(timeout)
        reject(new Error('AbortError'))
      })
    }, { timeout: 200 })

    const chainedPromise = promise.then(value => value * 2)
    promise.abort()

    await expect(chainedPromise).rejects.toThrow('AbortError')
  })

  test('should preserve abort functionality through catch()', async () => {
    const promise = new AbortablePromise<string>((_resolve, reject, signal) => {
      const timeout = setTimeout(() => reject(new Error('test error')), 100)

      signal.addEventListener('abort', () => {
        clearTimeout(timeout)
        reject(new Error('AbortError'))
      })
    }, { timeout: 200 })

    const chainedPromise = promise.catch((error: Error) => {
      if (error.message === 'AbortError') throw error
      return `caught: ${error.message}`
    })

    promise.abort()

    await expect(chainedPromise).rejects.toThrow('AbortError')
  })

  test('should preserve abort functionality through finally()', async () => {
    const promise = new AbortablePromise<string>((_resolve, reject, signal) => {
      const timeout = setTimeout(() => reject(new Error('success')), 100)

      signal.addEventListener('abort', () => {
        clearTimeout(timeout)
        reject(new Error('AbortError'))
      })
    }, { timeout: 200 })

    const chainedPromise = promise.finally(noop)
    promise.abort()

    await expect(chainedPromise).rejects.toThrow('AbortError')
  })

  test('should work with complex chaining', async () => {
    const promise = new AbortablePromise<number>(resolve => {
      setTimeout(() => resolve(10), 10)
    })

    jest.advanceTimersByTime(10)
    await expect(promise
      .then(value => value * 2)
      .then(value => value + 5)
      .catch(() => 0)
      .finally(noop)).resolves.toBe(25)
  })

  test('should handle abort signal in executor', async () => {
    const promise = new AbortablePromise<string>((resolve, reject, signal) => {
      signal.addEventListener('abort', () => {
        reject(new Error('Custom abort handler'))
      })

      setTimeout(() => {
        if (!signal.aborted) resolve('success')
      }, 100)
    })

    jest.advanceTimersByTime(50)
    promise.abort()

    await expect(promise).rejects.toThrow('Custom abort handler')
  })

  test('should work with async executor', async () => {
    const promise = new AbortablePromise<string>(async resolve => {
      await new Promise<void>(ok => setTimeout(ok, 10))
      resolve('async success')
    })

    jest.advanceTimersByTime(10)
    await expect(promise).resolves.toBe('async success')
  })

  test('should handle promise rejection in async executor', async () => {
    const promise = new AbortablePromise<string>(async (_resolve, reject) => {
      await new Promise<void>(ok => setTimeout(ok, 10))
      reject(new Error('async error'))
    })

    jest.advanceTimersByTime(10)
    await expect(promise).rejects.toThrow('async error')
  })

  test('should auto-timeout after default 1000ms', async () => {
    const promise = new AbortablePromise<string>(resolve => {
      setTimeout(() => resolve('success'), 2000)
    })

    jest.advanceTimersByTime(1000)
    await expect(promise).rejects.toThrow('TimeoutError')
  })

  test('should auto-timeout after custom timeout', async () => {
    const promise = new AbortablePromise<string>(resolve => {
      setTimeout(() => resolve('success'), 200)
    }, { timeout: 100 })

    jest.advanceTimersByTime(100)
    await expect(promise).rejects.toThrow('TimeoutError')
  })

  test('should not timeout if promise resolves before timeout', async () => {
    const promise = new AbortablePromise<string>(resolve => {
      setTimeout(() => resolve('success'), 100)
    }, { timeout: 500 })

    jest.advanceTimersByTime(100)
    await expect(promise).resolves.toBe('success')
  })

  test('should not timeout if promise rejects before timeout', async () => {
    const promise = new AbortablePromise<string>((_resolve, reject) => {
      setTimeout(() => reject(new Error('test error')), 100)
    }, { timeout: 500 })

    jest.advanceTimersByTime(100)
    await expect(promise).rejects.toThrow('test error')
  })

  test('should not timeout if promise is aborted before timeout', async () => {
    const promise = new AbortablePromise<string>((_resolve, reject, signal) => {
      signal.addEventListener('abort', () => {
        reject(new Error('AbortError'))
      })

      setTimeout(() => undefined, 200)
    }, { timeout: 500 })

    jest.advanceTimersByTime(100)
    promise.abort()

    await expect(promise).rejects.toThrow('AbortError')
  })
})
