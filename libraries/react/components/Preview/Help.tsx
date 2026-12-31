import * as React from 'react'
import { Component } from '../Component/Component'
import { Link } from '../Router/Link'
import type { PreviewResolver } from './Preview'
import { Preview, PreviewContext } from './Preview'

interface Props {
  /** Local explanation instead of a resolved excerpt. */
  children?: React.ReactNode,
  /** Accessible name for the help button and heading for local content. */
  label?: string,
  /** Override the nearest destination resolver. */
  resolve?: PreviewResolver,
  /** A full article or a section. Opens in a separate tab. */
  to?: string,
}

/** Contextual assistance for a field, control or heading. */
export class Help extends Component<Props, HTMLButtonElement> {
  static displayName = 'Help'
  static contextType = PreviewContext
  declare context: React.ContextType<typeof PreviewContext>

  #mounted = false

  componentDidMount(): void {
    super.componentDidMount()
    this.#mounted = true
    if (this.props.to) this.forceUpdate()
  }

  get tag(): 'button' { return 'button' }

  get attributes() {
    return { ...super.attributes, 'aria-label': this.props.label ?? 'Help', 'type': 'button' }
  }

  content(): React.ReactNode { return '?' }

  render(): React.ReactNode {
    const { children, label = 'Help', resolve, to } = this.props
    const preview = children == null
      ? resolve ?? (this.#mounted && to ? this.context?.(to) : undefined)
      : { content: children, title: label }
    if (!preview) {
      return to && <Link preview={false} rel="noopener noreferrer" target="_blank" to={to}>{label}</Link>
    }
    const destination = to && (
      <Link preview={false} rel="noopener noreferrer" target="_blank" to={to}>Read more (new tab)</Link>
    )
    return (
      <Preview
        help
        destination={destination}
        preview={preview}
        to={to ?? ''}
      >
        {super.render()}
      </Preview>
    )
  }
}
