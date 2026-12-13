import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test'
import type { SignInHandle, SignInOptions, SignInResult } from './browser'
import { embedded, signIn } from './browser'

/** One fake popup window accepted by the helper. */
class FakePopup {
  closed = false
  close = jest.fn((): void => {
    this.closed = true
  })
  postMessage = jest.fn()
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
 * @returns The stub and the popups it creates.
 */
function stubOpen(): { open: ReturnType<typeof jest.fn>, popups: FakePopup[] } {
  const popups: FakePopup[] = []
  const open = jest.fn(() => {
    const popup = new FakePopup()
    popups.push(popup)
    return popup
  })
  Object.defineProperty(window, 'open', { configurable: true, value: open })
  return { open, popups }
}

/**
 * Block the popup window.
 * @returns The stub.
 */
function stubBlocked(): ReturnType<typeof jest.fn> {
  const open = jest.fn(() => null)
  Object.defineProperty(window, 'open', { configurable: true, value: open })
  return open
}

/**
 * Build a completion message for one attempt.
 * @param attempt - Correlation identifier.
 * @param status - Reported status.
 * @param reason - Optional failure reason.
 * @returns The browser message payload.
 */
function completion(attempt: string, status: 'error' | 'success' = 'success', reason?: unknown): object {
  return {
    attempt,
    channel: 'basis-oauth',
    ...(reason === undefined ? {} : { reason }),
    status,
    type: 'complete',
  }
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

/**
 * Observe one result without awaiting it.
 * @param result - The handle's result.
 * @returns A mutable observation record.
 */
function observe(result: Promise<SignInResult>): { value: SignInResult | null } {
  const observation: { value: SignInResult | null } = { value: null }
  void result.then(value => { observation.value = value })
  return observation
}

/** The handle created by the current test, cancelled during cleanup. */
let active: SignInHandle | null = null

/**
 * Start one sign-in and retain it for test cleanup.
 * @param options - Sign-in options.
 * @returns The handle.
 */
function start(options: SignInOptions = {}): SignInHandle {
  active = signIn(options)
  return active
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
    active?.cancel()
    active = null
    jest.useRealTimers()
    Object.defineProperty(globalThis, 'BroadcastChannel', {
      configurable: true,
      value: undefined,
    })
  })

  test('navigates the top-level application without opening a popup', async () => {
    const assign = jest.fn()
    Object.defineProperty(window.location, 'assign', { configurable: true, value: assign })
    const open = stubBlocked()

    const handle = start({ returnTo: '/decks/1' })
    await expect(handle.result).resolves.toEqual({ status: 'redirected' })

    const url = new URL(String(assign.mock.calls[0]?.[0] ?? ''))
    expect(url.pathname).toBe('/api/oauth/login')
    expect(url.searchParams.get('returnTo')).toBe('/decks/1')
    expect(url.searchParams.has('popup')).toBe(false)
    expect(open).not.toHaveBeenCalled()
  })

  test('reuses one outstanding popup attempt for repeated gestures', async () => {
    Object.defineProperty(window, 'top', { configurable: true, value: {} })
    const { open, popups } = stubOpen()
    expect(embedded()).toBe(true)

    const first = start()
    const second = start({ mode: 'popup' })
    expect(second).toBe(first)
    expect(open).toHaveBeenCalledTimes(1)

    const { attempt } = opened(open)
    const channel = FakeChannel.instances[0] as FakeChannel
    channel.onmessage?.({ data: completion(attempt) })
    await expect(first.result).resolves.toEqual({ status: 'complete' })
    expect(popups[0]?.close).not.toHaveBeenCalled()

    first.acknowledge()
    expect(popups[0]?.postMessage).toHaveBeenCalledWith(
      { attempt, channel: 'basis-oauth', type: 'ack' },
      window.location.origin,
    )
    expect(popups[0]?.close).toHaveBeenCalled()

    start()
    expect(open).toHaveBeenCalledTimes(2)
  })

  test('keeps a severed popup attempt until the correlated completion arrives', async () => {
    Object.defineProperty(window, 'top', { configurable: true, value: {} })
    const { open, popups } = stubOpen()
    const handle = start()
    const { attempt } = opened(open)
    const popup = popups[0] as FakePopup
    const channel = FakeChannel.instances[0] as FakeChannel

    popup.closed = true
    window.dispatchEvent(new Event('focus'))
    jest.advanceTimersByTime(2_000)
    const observation = observe(handle.result)
    await Promise.resolve()
    expect(observation.value).toBeNull()

    channel.onmessage?.({ data: completion(attempt) })

    await expect(handle.result).resolves.toEqual({ status: 'complete' })
    handle.acknowledge()
    expect(popup.postMessage).toHaveBeenCalledWith(
      { attempt, channel: 'basis-oauth', type: 'ack' },
      window.location.origin,
    )
    expect(popup.close).toHaveBeenCalled()
  })

  test('releases a complete attempt whose session is unavailable, then retries', async () => {
    Object.defineProperty(window, 'top', { configurable: true, value: {} })
    const { open, popups } = stubOpen()
    const handle = start()
    const { attempt } = opened(open)
    const channel = FakeChannel.instances[0] as FakeChannel

    channel.onmessage?.({ data: completion(attempt) })
    await expect(handle.result).resolves.toEqual({ status: 'complete' })
    expect(popups[0]?.close).not.toHaveBeenCalled()

    handle.release()
    expect(channel.close).toHaveBeenCalled()
    expect(popups[0]?.close).not.toHaveBeenCalled()
    expect(popups[0]?.closed).toBe(false)

    start()
    expect(open).toHaveBeenCalledTimes(2)
  })

  test('an explicit redirect cancels an outstanding popup before navigating', async () => {
    Object.defineProperty(window, 'top', { configurable: true, value: {} })
    const assign = jest.fn()
    Object.defineProperty(window.location, 'assign', { configurable: true, value: assign })
    const { open, popups } = stubOpen()
    const first = start()
    expect(open).toHaveBeenCalledTimes(1)

    const redirect = start({ mode: 'redirect' })

    expect(assign).toHaveBeenCalledTimes(1)
    expect(popups[0]?.close).toHaveBeenCalled()
    await expect(redirect.result).resolves.toEqual({ status: 'redirected' })
    await expect(first.result).resolves.toEqual({ status: 'cancelled' })
  })

  test('reports explicit cancellation and closes the popup', async () => {
    Object.defineProperty(window, 'top', { configurable: true, value: {} })
    const { popups } = stubOpen()
    const handle = start()

    handle.cancel()

    await expect(handle.result).resolves.toEqual({ status: 'cancelled' })
    expect(popups[0]?.close).toHaveBeenCalled()
  })

  test('expires the outstanding attempt at the deadline', async () => {
    Object.defineProperty(window, 'top', { configurable: true, value: {} })
    const { popups } = stubOpen()
    const handle = start()
    const observation = observe(handle.result)

    jest.advanceTimersByTime(10 * 60 * 1000)
    await Promise.resolve()

    expect(observation.value).toEqual({ status: 'expired' })
    expect(popups[0]?.close).toHaveBeenCalled()
  })

  test('reports a blocked popup without navigating the application', async () => {
    Object.defineProperty(window, 'top', { configurable: true, value: {} })
    const open = stubBlocked()

    await expect(start().result).resolves.toEqual({ status: 'blocked' })
    expect(open).toHaveBeenCalledTimes(1)
  })

  test('rejects a completion from the wrong origin, window, attempt, or reason type', async () => {
    Object.defineProperty(window, 'top', { configurable: true, value: {} })
    const { open, popups } = stubOpen()
    const handle = start()
    const { attempt } = opened(open)
    const popup = popups[0] as FakePopup
    const observation = observe(handle.result)

    dispatchMessage(completion(attempt), popup as unknown as Window, 'https://evil.example')
    dispatchMessage(completion(attempt), new FakePopup() as unknown as Window)
    dispatchMessage(completion('other-attempt'), popup as unknown as Window)
    dispatchMessage(completion(attempt, 'error', 42), popup as unknown as Window)
    await Promise.resolve()
    expect(observation.value).toBeNull()

    dispatchMessage(completion(attempt, 'error', 'access_denied'), popup as unknown as Window)
    await expect(handle.result).resolves.toEqual({ reason: 'access_denied', status: 'failed' })
  })

  test('a failed attempt releases immediately and permits a fresh gesture', async () => {
    Object.defineProperty(window, 'top', { configurable: true, value: {} })
    const { open, popups } = stubOpen()
    const handle = start()
    const { attempt } = opened(open)
    const channel = FakeChannel.instances[0] as FakeChannel

    channel.onmessage?.({ data: completion(attempt, 'error', 'access_denied') })

    await expect(handle.result).resolves.toEqual({ reason: 'access_denied', status: 'failed' })
    expect(popups[0]?.close).not.toHaveBeenCalled()
    expect(channel.close).toHaveBeenCalled()

    start()
    expect(open).toHaveBeenCalledTimes(2)
  })

  test('continues through postMessage when the completion channel is unavailable', async () => {
    Object.defineProperty(window, 'top', { configurable: true, value: {} })
    Object.defineProperty(globalThis, 'BroadcastChannel', {
      configurable: true,
      value: class {
        constructor() {
          throw new Error('storage partitioned')
        }

        postMessage(): void {
          // Unreachable: construction always fails.
        }
      },
    })
    const { open, popups } = stubOpen()
    const handle = start()
    const { attempt } = opened(open)

    dispatchMessage(completion(attempt), popups[0] as unknown as Window)

    await expect(handle.result).resolves.toEqual({ status: 'complete' })
  })
})
