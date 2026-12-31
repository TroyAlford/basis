/** Dispatched to request client-side navigation (handled by {@link Router}). */
export class NavigateRequestEvent extends CustomEvent<{ url: string }> {
  static name = 'basis:router:navigate-request'

  constructor(url: string) {
    super(NavigateRequestEvent.name, { cancelable: true, detail: { url } })
  }
}

type NavigateHandler = (url: string) => Promise<boolean>

let navigateHandler: NavigateHandler | null = null
let ownsDestination: (to: string) => boolean

/**
 * Registers the handler that performs client-side navigation.
 * @param handler Function invoked when a {@link NavigateRequestEvent} is dispatched
 * @param owns Whether the mounted router owns this destination.
 */
export function registerNavigateHandler(handler: NavigateHandler, owns: (to: string) => boolean): void {
  navigateHandler = handler
  ownsDestination = owns
}

/**
 * Whether a handler is registered to perform client-side navigation.
 *
 * A {@link Link} only intercepts a click when a Router is present; with no
 * handler (for example a statically built page), the browser navigates normally.
 * @param to - Requested destination.
 * @returns True when a mounted router owns the destination.
 */
export function hasNavigateHandler(to: string): boolean {
  return navigateHandler !== null && ownsDestination(to)
}

/**
 * Routes a navigate-request event to the registered handler.
 * @param event The navigate request event
 */
function handleNavigateRequest(event: Event): void {
  if (event instanceof NavigateRequestEvent && navigateHandler !== null) {
    void navigateHandler(event.detail.url)
  }
}

/**
 * Ensures the current `window` listens for {@link NavigateRequestEvent}.
 * Re-run after test environments replace `global.window`.
 */
export function ensureNavigateRequestListener(): void {
  if (typeof window === 'undefined') return

  const flaggedWindow = window as Window & { __basisNavigateRequestListener?: boolean }
  if (flaggedWindow.__basisNavigateRequestListener) return

  window.addEventListener(NavigateRequestEvent.name, handleNavigateRequest)
  flaggedWindow.__basisNavigateRequestListener = true
}
