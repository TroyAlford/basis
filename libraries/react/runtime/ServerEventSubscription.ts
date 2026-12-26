import type { ServerEvent, ServerEventsStatus } from './ServerEvent'
import { parseServerEvent } from './ServerEvent'

/** Shared subscriber lifecycle for one server event endpoint. */
export abstract class ServerEventSubscription {
  #handlers = new Set<(event: ServerEvent) => void>()
  protected connectionStatus: ServerEventsStatus = 'closed'

  constructor(private readonly url: string) {}

  get endpoint(): string { return this.url }
  get status(): ServerEventsStatus { return this.connectionStatus }
  protected get subscribed(): boolean { return this.#handlers.size > 0 }

  /**
   * Register a subscriber and open the connection if needed.
   * @param handler - Called for each published event.
   * @returns The subscriber's disposer.
   */
  subscribe(handler: (event: ServerEvent) => void): () => void {
    this.#handlers.add(handler)
    this.connect()
    return () => { this.#handlers.delete(handler) }
  }

  /** Release all subscribers after transport teardown. */
  close(): void {
    this.#handlers.clear()
    this.connectionStatus = 'closed'
  }

  protected abstract connect(): void

  /**
   * Dispatch a frame to a snapshot of the subscribers.
   * @param raw - Raw frame text.
   */
  protected dispatch(raw: string): void {
    const event = parseServerEvent(raw)
    if (event === null) return
    for (const handler of Array.from(this.#handlers)) {
      try {
        handler(event)
      } catch {
        // A failing subscriber must not tear down the transport.
      }
    }
  }
}
