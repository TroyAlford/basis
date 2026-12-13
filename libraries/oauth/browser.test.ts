import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test'
import type { SignInResult } from './browser'
import { embedded, signIn } from './browser'

/** One fake popup window accepted by the helper. */
class FakePopup {
  closed = false
  close = jest.fn((): void => {
    this.closed = true
  })
}

/** One fake same-origin completion channel. */
class FakeChannel {
  static readonly instances: FakeChannel[] = []
  onmessage: ((event: { data: unknown }) => void) | null = null
  readonly close = jest.fn()
  readonly postMessage = jest.fn()

  constructor(readonly name: string) {
    FakeChannel.instances.push(this)
  }
}

/**
 * Install a popup-returning `window.open` stub.
 * @param popup - The window it returns.
 * @returns The stub.
 */
function stubOpen(popup: Window | null): ReturnType<typeof jest.fn> {
  const open = jest.fn(() => popup)
  Object.defineProperty(window, 'open', { configurable: true, value: open })
  return open
}

/**
 * Build a completion message for one attempt.
 * @param attempt - Correlation identifier.
 * @param status - Reported status.
 * @returns The browser message payload.
 */
function completion(attempt: string, status: 'error' | 'success' = 'success'): object {
  return { attempt, channel: 'basis-oauth', status, type: 'complete' }
}

/**
 * Dispatch one `postMessage` completion with an explicit source.
 * @param data - Message payload.
 * @param source - Originating window.
 * @param origin - Message origin; defaults to the test origin.
 */
function dispatchMessage(data: unknown, source: Window | null, origin = window.location.origin): void {
  const event = new MessageEvent('message', { data, origin })
  Object.defineProperty(event, 'source', { configurable: true, value: source })
  window.dispatchEvent(event)
}

/**
 * Read the attempt from the URL handed to `window.open`.
 * @param open - The popup stub.
 * @returns The attempt, plus the parsed URL.
 */
function opened(open: ReturnType<typeof jest.fn>): { attempt: string, url: URL } {
  const target = String(open.mock.calls[0]?.[0] ?? '')
  const url = new URL(target)
  return { attempt: url.searchParams.get('popup') ?? '', url }
}

describe('OAuth browser sign-in', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    FakeChannel.instances.length = 0
    Object.defineProperty(globalThis, 'BroadcastChannel', {
      configurable: true,
      value: FakeChannel,
    })
  })

  afterEach(() => {
    jest.useRealTimers()
    Object.defineProperty(globalThis, 'BroadcastChannel', {
      configurable: true,
      value: undefined,
    })
  })

  test('navigates the top-level application without opening a popup', async () => {
    const assign = jest.fn()
    Object.defineProperty(window.location, 'assign', { configurable: true, value: assign })
    const open = stubOpen(null)

    await expect(signIn({ returnTo: '/decks/1' })).resolves.toEqual({ status: 'redirected' })

    const url = new URL(String(assign.mock.calls[0]?.[0] ?? ''))
    expect(url.pathname).toBe('/api/oauth/login')
    expect(url.searchParams.get('returnTo')).toBe('/decks/1')
    expect(url.searchParams.has('popup')).toBe(false)
    expect(open).not.toHaveBeenCalled()
  })

  test('uses popup authorization when the document is embedded', async () => {
    Object.defineProperty(window, 'top', { configurable: true, value: {} })
    const popup = new FakePopup()
    const open = stubOpen(popup as unknown as Window)
    expect(embedded()).toBe(true)

    const result = signIn({ returnTo: '/decks/1' })
    const { attempt, url } = opened(open)
    expect(attempt).toMatch(/^[A-Za-z0-9_-]{8,128}$/)
    expect(url.pathname).toBe('/api/oauth/login')
    expect(url.searchParams.get('returnTo')).toBe('/decks/1')

    const channel = FakeChannel.instances[0] as FakeChannel
    channel.onmessage?.({ data: completion(attempt) })

    await expect(result).resolves.toEqual({ status: 'complete' })
    expect(popup.close).toHaveBeenCalled()
    expect(channel.close).toHaveBeenCalled()
  })

  test('honours an explicit redirect even when embedded', async () => {
    Object.defineProperty(window, 'top', { configurable: true, value: {} })
    const assign = jest.fn()
    Object.defineProperty(window.location, 'assign', { configurable: true, value: assign })

    await expect(signIn({ mode: 'redirect' })).resolves.toEqual({ status: 'redirected' })
    expect(assign).toHaveBeenCalledTimes(1)
  })

  test('reports a blocked popup without navigating the application', async () => {
    Object.defineProperty(window, 'top', { configurable: true, value: {} })
    stubOpen(null)

    await expect(signIn()).resolves.toEqual({ status: 'blocked' })
  })

  test('rejects a completion from the wrong origin, window, or attempt', async () => {
    Object.defineProperty(window, 'top', { configurable: true, value: {} })
    const popup = new FakePopup()
    const open = stubOpen(popup as unknown as Window)

    const result = signIn()
    const { attempt } = opened(open)
    let settled: SignInResult | null = null
    void result.then(value => { settled = value })

    dispatchMessage(completion(attempt), popup as unknown as Window, 'https://evil.example')
    dispatchMessage(completion(attempt), new FakePopup() as unknown as Window)
    dispatchMessage(completion('other-attempt'), popup as unknown as Window)
    await Promise.resolve()
    expect(settled).toBeNull()

    dispatchMessage(completion(attempt), popup as unknown as Window)
    await expect(result).resolves.toEqual({ status: 'complete' })
  })

  test('reports a provider failure without a completion claim', async () => {
    Object.defineProperty(window, 'top', { configurable: true, value: {} })
    const popup = new FakePopup()
    const open = stubOpen(popup as unknown as Window)

    const result = signIn()
    const { attempt } = opened(open)
    const channel = FakeChannel.instances[0] as FakeChannel
    channel.onmessage?.({
      data: { ...completion(attempt, 'error'), reason: 'access_denied' },
    })

    await expect(result).resolves.toEqual({ reason: 'access_denied', status: 'failed' })
  })

  test('reports a closed popup as cancelled', async () => {
    Object.defineProperty(window, 'top', { configurable: true, value: {} })
    const popup = new FakePopup()
    stubOpen(popup as unknown as Window)

    const result = signIn()
    popup.closed = true
    window.dispatchEvent(new Event('focus'))

    await expect(result).resolves.toEqual({ status: 'cancelled' })
  })
})
