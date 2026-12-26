import { ServerEventSubscription } from './ServerEventSubscription'

/**
 * A reusable Server-Sent Events subscription to one endpoint.
 *
 * The transport owns connection lifecycle and reconnection (the platform
 * `EventSource` reconnects automatically), so application code never
 * constructs an `EventSource`. The connection opens on first `subscribe` and
 * closes with {@link ServerEvents.close}.
 */
export class ServerEvents extends ServerEventSubscription {
  #source: EventSource | null = null

  /** Close the connection and release the handlers. */
  override close(): void {
    this.#source?.close()
    this.#source = null
    super.close()
  }

  /** Open the underlying `EventSource`. */
  protected connect(): void {
    if (this.#source !== null) return
    if (typeof EventSource === 'undefined') {
      this.connectionStatus = 'closed'
      return
    }
    const source = new EventSource(this.endpoint)
    this.#source = source
    this.connectionStatus = 'connecting'
    source.onopen = () => {
      if (this.#source !== source) return
      this.connectionStatus = 'open'
    }
    source.onerror = () => {
      if (this.#source !== source) return
      // `EventSource` reconnects on its own; reflect the transient state.
      this.connectionStatus = 'connecting'
    }
    source.onmessage = event => {
      if (this.#source === source) this.dispatch(String(event.data))
    }
  }
}
