type ResizeCallback = () => void

const callbacks = new Map<Element, Set<ResizeCallback>>()
let observer: ResizeObserver | undefined

/**
 * Subscribe to border-box size changes using one shared ResizeObserver.
 *
 * A single observer instance is created lazily and reused by every subscriber.
 * It disconnects when the last subscriber unsubscribes.
 * @param element - The element to observe.
 * @param callback - Called when the element's size changes.
 * @returns A function that unsubscribes the callback.
 */
export function observeResize(element: Element, callback: ResizeCallback): () => void {
  if (typeof ResizeObserver === 'undefined') return () => undefined

  let subscribers = callbacks.get(element)
  if (!subscribers) {
    subscribers = new Set()
    callbacks.set(element, subscribers)
    if (!observer) {
      observer = new ResizeObserver(entries => {
        for (const entry of entries) {
          callbacks.get(entry.target)?.forEach(subscriber => subscriber())
        }
      })
    }
    observer.observe(element, { box: 'border-box' })
  }
  subscribers.add(callback)

  return () => {
    const current = callbacks.get(element)
    if (!current) return
    current.delete(callback)
    if (current.size > 0) return

    callbacks.delete(element)
    observer?.unobserve(element)
    if (callbacks.size === 0) {
      observer?.disconnect()
      observer = undefined
    }
  }
}
