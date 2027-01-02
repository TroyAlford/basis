import type { ReactNode } from 'react'
import { Component } from '../Component/Component'

interface Props {
  children?: ReactNode,
}

/**
 * Live region for modal dialogs opened through the overlay host.
 */
export class Dialogs extends Component<Props, HTMLElement> {
  static displayName = 'Dialogs'

  #viewport: VisualViewport | null = null
  #frame?: number

  override componentDidMount(): void {
    super.componentDidMount()
    this.#viewport = window.visualViewport
    this.#viewport?.addEventListener('resize', this.handleViewportChange)
    this.#viewport?.addEventListener('scroll', this.handleViewportChange)
    this.measureViewport()
  }

  override componentWillUnmount(): void {
    this.#viewport?.removeEventListener('resize', this.handleViewportChange)
    this.#viewport?.removeEventListener('scroll', this.handleViewportChange)
    if (this.#frame !== undefined) cancelAnimationFrame(this.#frame)
    this.#viewport = null
    super.componentWillUnmount()
  }

  private handleViewportChange = (): void => {
    if (this.#frame !== undefined) return
    this.#frame = requestAnimationFrame(() => {
      this.#frame = undefined
      this.measureViewport()
    })
  }

  /** Publish one visual viewport for all managed native dialogs, without React layout renders. */
  private measureViewport(): void {
    const viewport = this.#viewport
    const root = this.rootNode
    if (!viewport || !(root instanceof HTMLElement) || viewport.width <= 0 || viewport.height <= 0) return

    root.style.setProperty('--basis-dialog-viewport-width', `${viewport.width}px`)
    root.style.setProperty('--basis-dialog-viewport-height', `${viewport.height}px`)
    root.style.setProperty('--basis-dialog-viewport-left', `${viewport.offsetLeft}px`)
    root.style.setProperty('--basis-dialog-viewport-top', `${viewport.offsetTop}px`)

    // A soft keyboard can shrink the visual viewport after focus has already settled.
    const focused = document.activeElement
    if (!(focused instanceof HTMLElement) || !root.contains(focused)) return
    const body = focused.closest<HTMLElement>('dialog > section')
    if (!body) return
    const bounds = focused.getBoundingClientRect()
    const visible = body.getBoundingClientRect()
    const margin = 8
    if (bounds.bottom > visible.bottom - margin) body.scrollTop += Math.ceil(bounds.bottom - visible.bottom + margin)
    else if (bounds.top < visible.top + margin) body.scrollTop -= Math.ceil(visible.top + margin - bounds.top)
  }

  get attributes() {
    return {
      ...super.attributes,
      'aria-live': 'assertive' as const,
    }
  }

  get tag() {
    return 'section' as const
  }
}
