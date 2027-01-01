import { afterEach, describe, expect, mock, test } from 'bun:test'
import { observeResize } from './resizeObserver'

interface ObserverInstance {
  callback: ResizeObserverCallback,
  disconnected: boolean,
  observed: Map<Element, ResizeObserverOptions>,
}

const instances: ObserverInstance[] = []
const originalResizeObserver = globalThis.ResizeObserver

class MockResizeObserver {
  readonly instance: ObserverInstance

  constructor(callback: ResizeObserverCallback) {
    this.instance = {
      callback,
      disconnected: false,
      observed: new Map<Element, ResizeObserverOptions>(),
    }
    instances.push(this.instance)
  }

  disconnect(): void {
    this.instance.disconnected = true
    this.instance.observed.clear()
  }

  observe(target: Element, options: ResizeObserverOptions): void {
    this.instance.observed.set(target, options)
  }

  unobserve(target: Element): void {
    this.instance.observed.delete(target)
  }
}

/**
 * Deliver a resize notification for one observed element.
 * @param observer - The mocked observer instance.
 * @param target - The resized element.
 */
function resize(observer: ObserverInstance, target: Element): void {
  observer.callback(
    [{ target } as ResizeObserverEntry],
    {} as ResizeObserver,
  )
}

afterEach(() => {
  globalThis.ResizeObserver = originalResizeObserver
  instances.length = 0
})

describe('observeResize', () => {
  test('shares one ResizeObserver across every subscriber and disconnects after the last one', () => {
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver

    const first = document.createElement('div')
    const second = document.createElement('div')
    const firstCallback = mock()
    const secondCallback = mock()

    const unsubscribeFirst = observeResize(first, firstCallback)
    const unsubscribeSecond = observeResize(second, secondCallback)

    expect(instances).toHaveLength(1)
    const observer = instances[0]
    expect(observer.observed).toEqual(new Map([
      [first, { box: 'border-box' }],
      [second, { box: 'border-box' }],
    ]))

    resize(observer, first)
    expect(firstCallback).toHaveBeenCalledTimes(1)
    expect(secondCallback).not.toHaveBeenCalled()

    unsubscribeFirst()
    expect(observer.observed.has(first)).toBe(false)
    expect(observer.disconnected).toBe(false)

    unsubscribeSecond()
    expect(observer.observed.size).toBe(0)
    expect(observer.disconnected).toBe(true)

    const unsubscribeAgain = observeResize(first, firstCallback)
    expect(instances).toHaveLength(2)
    unsubscribeAgain()
  })
})
