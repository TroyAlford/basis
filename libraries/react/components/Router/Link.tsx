import * as React from 'react'
import { NavigateEvent } from '../../events/NavigateEvent'
import { ensureNavigateRequestListener, hasNavigateHandler, NavigateRequestEvent } from '../../events/NavigateRequestEvent'
import type { AnchorPoint } from '../../types/AnchorPoint'
import { Component } from '../Component/Component'
import type { PreviewResolver } from '../Preview/Preview'
import { Preview, PreviewContext } from '../Preview/Preview'

import './Link.styles.ts'

/** Props for the Link component */
interface Props {
  /** Force the active state; when omitted, it is derived from the current location. */
  active?: boolean,
  /** The content to render inside the link */
  children: React.ReactNode,
  /** Override automatic discovery or opt out for this link. */
  preview?: false | PreviewResolver,
  /** Preferred preview placement before viewport adjustment. */
  previewAnchorPoint?: AnchorPoint,
  /** Native link relationship. */
  rel?: string,
  /** Native browsing context, such as _blank. */
  target?: string,
  /** The URL to navigate to */
  to: string,
}

/** A component for client-side navigation between routes */
export class Link extends Component<Props, HTMLAnchorElement> {
  static displayName = 'Link'
  static contextType = PreviewContext
  declare context: React.ContextType<typeof PreviewContext>

  /** Whether the client has mounted and may derive navigation state. */
  #mounted = false

  get attributes() {
    return {
      ...super.attributes,
      'data-active': this.isActive,
      'href': this.props.to,
      'onClick': this.handleClick,
      'rel': this.props.rel,
      'target': this.props.target,
    }
  }

  get tag(): keyof React.JSX.IntrinsicElements { return 'a' }

  componentDidMount(): void {
    this.#mounted = true
    window.addEventListener(NavigateEvent.name, this.#handleUpdate)
    window.addEventListener('popstate', this.#handleUpdate)
    this.forceUpdate()
  }

  componentWillUnmount(): void {
    this.#mounted = false
    window.removeEventListener(NavigateEvent.name, this.#handleUpdate)
    window.removeEventListener('popstate', this.#handleUpdate)
  }

  #handleUpdate = (): void => this.forceUpdate()

  get isActive(): boolean {
    if (this.props.active !== undefined) return this.props.active
    if (!this.#mounted || typeof window === 'undefined') return false
    return window.location.pathname === this.props.to
  }

  handleClick: React.MouseEventHandler<HTMLAnchorElement> = event => {
    this.props.onClick?.(event)
    if (event.defaultPrevented || event.button !== 0) return
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    if (this.props.target && this.props.target !== '_self') return
    // With no Router (for example a statically built page), let the anchor navigate natively.
    if (!hasNavigateHandler(this.props.to)) return

    event.preventDefault()
    if (new URL(this.props.to, window.location.href).href === window.location.href) return
    ensureNavigateRequestListener()
    window.dispatchEvent(new NavigateRequestEvent(this.props.to))
  }

  render(): React.ReactNode {
    const link = super.render()
    const { preview, rel, target, to } = this.props
    const resolver = preview ?? (this.#mounted && this.context?.(to))
    return (
      <Preview
        anchorPoint={this.props.previewAnchorPoint}
        destination={<Link preview={false} rel={rel} target={target} to={to}>Open link</Link>}
        nodeRef={this.nodeRef}
        preview={resolver || undefined}
        to={to}
      >
        {link}
      </Preview>
    )
  }

  content(): React.ReactNode {
    return this.props.children
  }
}
