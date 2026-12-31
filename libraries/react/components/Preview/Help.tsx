import * as React from 'react'
import { Component } from '../Component/Component'
import { Link } from '../Router/Link'
import type { PreviewResolver } from './Preview'
import { Preview, PreviewContext } from './Preview'

interface Props {
  /** Local explanation instead of a resolved excerpt. */
  children?: React.ReactNode,
  /** A full article or a section. Opens in a separate tab. */
  href?: string,
  /** Accessible name for the help button and heading for local content. */
  label?: string,
  /** Override the nearest destination resolver. */
  resolve?: PreviewResolver,
}

/** Contextual assistance for a field, control or heading. */
export class Help extends Component<Props, HTMLButtonElement> {
  static displayName = 'Help'
  static contextType = PreviewContext
  declare context: React.ContextType<typeof PreviewContext>

  get tag(): 'button' { return 'button' }

  get attributes() {
    return { ...super.attributes, 'aria-label': this.props.label ?? 'Help', 'type': 'button' }
  }

  content(): React.ReactNode { return '?' }

  render(): React.ReactNode {
    const { children, href, label = 'Help', resolve } = this.props
    if (href && children == null && !resolve && !this.context) {
      return <Link rel="noopener noreferrer" target="_blank" to={href}>{label}</Link>
    }
    const preview = children == null
      ? resolve ?? this.context ?? (() => undefined)
      : { content: children, title: label }
    return (
      <Preview
        help
        destination={href && <Link rel="noopener noreferrer" target="_blank" to={href}>Read more (new tab)</Link>}
        href={href ?? ''}
        preview={preview}
      >
        {super.render()}
      </Preview>
    )
  }
}
