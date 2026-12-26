import type * as React from 'react'

/**
 * Notify a widget when focus leaves its root and descendants.
 * @param close - Action to perform when focus leaves.
 * @returns A root blur handler.
 */
export function focusBoundary(close: () => void): React.FocusEventHandler<HTMLElement> {
  return event => {
    if (!event.currentTarget.contains(event.relatedTarget)) close()
  }
}
