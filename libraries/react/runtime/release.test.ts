import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test'
import type { ReleaseHealth } from './release'
import { startReleaseMonitor } from './release'

describe('startReleaseMonitor', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  test('keeps polling unchanged versions without reloading', async () => {
    let reloads = 0
    const monitor = startReleaseMonitor({
      health: async () => ({ status: 'ok', version: 'A' }),
      loadedVersion: 'A',
      pollMs: 1_000,
      reload: () => { reloads += 1 },
    })

    jest.advanceTimersByTime(1_000)
    await Promise.resolve()
    await Promise.resolve()
    expect(reloads).toBe(0)

    jest.advanceTimersByTime(1_000)
    await Promise.resolve()
    await Promise.resolve()
    expect(reloads).toBe(0)
    monitor()
  })

  test('retries failed and non-ready checks with bounded backoff', async () => {
    let reloads = 0
    let calls = 0
    const monitor = startReleaseMonitor({
      health: async (): Promise<ReleaseHealth> => {
        calls += 1
        if (calls === 1) throw new Error('offline')
        if (calls === 2) return { status: 'starting' }
        return { status: 'ok', version: 'A' }
      },
      loadedVersion: 'A',
      maxRetryMs: 5_000,
      pollMs: 1_000,
      reload: () => { reloads += 1 },
      retryBaseMs: 250,
    })

    jest.advanceTimersByTime(1_000)
    await Promise.resolve()
    await Promise.resolve()
    expect(reloads).toBe(0)

    jest.advanceTimersByTime(250)
    await Promise.resolve()
    await Promise.resolve()
    expect(reloads).toBe(0)

    jest.advanceTimersByTime(500)
    await Promise.resolve()
    await Promise.resolve()
    expect(reloads).toBe(0)
    monitor()
  })

  test('reloads exactly once when a ready server reports a new version', async () => {
    let reloads = 0
    const monitor = startReleaseMonitor({
      health: async () => ({ status: 'ok', version: 'B' }),
      loadedVersion: 'A',
      pollMs: 1_000,
      reload: () => { reloads += 1 },
    })

    jest.advanceTimersByTime(1_000)
    await Promise.resolve()
    await Promise.resolve()
    expect(reloads).toBe(1)
    expect(jest.getTimerCount()).toBe(0)
    monitor()
  })

  test('stops scheduling after disposal', async () => {
    let reloads = 0
    const monitor = startReleaseMonitor({
      health: async () => ({ status: 'ok', version: 'A' }),
      loadedVersion: 'A',
      pollMs: 1_000,
      reload: () => { reloads += 1 },
    })

    monitor()
    jest.advanceTimersByTime(1_000)
    await Promise.resolve()
    await Promise.resolve()
    expect(reloads).toBe(0)
    expect(jest.getTimerCount()).toBe(0)
  })
})
