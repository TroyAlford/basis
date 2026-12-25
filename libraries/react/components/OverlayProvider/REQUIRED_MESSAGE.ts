import type { OverlayProvider } from './OverlayProvider'

/**
 * Thrown by {@link Dialog.open}, {@link Dialog.confirm}, and {@link Notification.create} when no
 * {@link OverlayProvider} is mounted on `window.overlayProvider`.
 */
export const REQUIRED_MESSAGE = 'A mounted OverlayProvider is required.'

/**
 * Read the active overlay provider or fail with the documented message.
 * @returns The mounted provider.
 */
export function requireOverlayProvider(): OverlayProvider {
  if (typeof window === 'undefined' || !window.overlayProvider) throw new Error(REQUIRED_MESSAGE)
  return window.overlayProvider
}
