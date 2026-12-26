import { ServerEventSubscription } from './ServerEventSubscription'

/** Delay before reconnecting a dropped WebSocket. */
const RECONNECT_MS = 1_000

/**
 * A reusable WebSocket subscription to one endpoint.
 *
 * The transport owns connection lifecycle and reconnection, so application code
 * never constructs a `WebSocket`. Frames use the shared `{ event, data }`
 * envelope emitted by `Socket.publish` on the server.
 */
export class ServerSocket extends ServerEventSubscription {
  #closed = false
  #retry: ReturnType<typeof setTimeout> | null = null
  #socket: WebSocket | null = null

  /** Close the connection and stop reconnecting. */
  override close(): void {
    this.#closed = true
    if (this.#retry !== null) {
      clearTimeout(this.#retry)
      this.#retry = null
    }
    this.#socket?.close()
    this.#socket = null
    super.close()
  }

  /** Open the underlying `WebSocket`. */
  protected connect(): void {
    if (this.#closed || this.#socket !== null) return
    if (typeof WebSocket === 'undefined') {
      this.connectionStatus = 'closed'
      return
    }
    const socket = new WebSocket(this.endpoint)
    this.#socket = socket
    this.connectionStatus = 'connecting'
    socket.onopen = () => {
      if (this.#closed) {
        socket.close()
        return
      }
      this.connectionStatus = 'open'
    }
    socket.onmessage = event => {
      if (this.#socket === socket) this.dispatch(String(event.data))
    }
    socket.onclose = () => {
      if (this.#socket !== socket) return
      this.#socket = null
      this.connectionStatus = 'closed'
      this.#scheduleReconnect()
    }
    socket.onerror = () => {
      // `onclose` follows and owns reconnection.
    }
  }

  /** Schedule a reconnect while the subscription is still wanted. */
  #scheduleReconnect(): void {
    if (this.#closed || this.#retry !== null || !this.subscribed) return
    this.#retry = setTimeout(() => {
      this.#retry = null
      if (this.subscribed) this.connect()
    }, RECONNECT_MS)
  }
}
