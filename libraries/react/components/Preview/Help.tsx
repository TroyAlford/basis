import * as React from 'react'
import { Question } from '../../icons/Question'
import { Component } from '../Component/Component'
import { Link } from '../Router/Link'
import type { PreviewResolver } from './Preview'
import { Preview, PreviewContext } from './Preview'

interface Props {
  /** Local explanation instead of a resolved excerpt. */
  children?: React.ReactNode,
  /** Accessible name for the help icon and heading for local content. */
  label?: string,
  /** Override the nearest destination resolver. */
  resolve?: PreviewResolver,
  /** A full article or a section. Opens in a separate tab. */
  to?: string,
}

/** Contextual assistance for a field, control or heading. */
export class Help extends Component<Props, HTMLElement> {
  static displayName = 'Help'
  static contextType = PreviewContext
  declare context: React.ContextType<typeof PreviewContext>

  #mounted = false

  componentDidMount(): void {
    super.componentDidMount()
    this.#mounted = true
    if (this.props.to) this.forceUpdate()
  }

  get tag(): 'a' | 'span' { return this.props.to ? 'a' : 'span' }

  content(): React.ReactNode { return <Question aria-hidden /> }

  render(): React.ReactNode {
    const { children, label, resolve, to } = this.props
    const preview = children == null
      ? resolve ?? (this.#mounted && to ? this.context?.(to) : undefined)
      : { content: children, title: label ?? 'Help' }
    const title = typeof preview === 'object' ? preview.title : undefined
    const name = label ?? (title ? 'Help: ' + title : 'Help')
    const trigger = super.render()
    if (!React.isValidElement(trigger)) return trigger
    const destination = to && (
      <Link preview={false} rel="noopener noreferrer" target="_blank" to={to}>Read more (new tab)</Link>
    )
    return (
      <Preview
        help
        destination={destination}
        nodeRef={this.nodeRef}
        preview={preview}
        to={to ?? ''}
      >
        {React.cloneElement(trigger, {
          'aria-label': name,
          'href': to,
          'rel': to ? 'noopener noreferrer' : undefined,
          'role': preview ? 'button' : undefined,
          'tabIndex': preview ? 0 : undefined,
          'target': to ? '_blank' : undefined,
        } as React.AnchorHTMLAttributes<HTMLAnchorElement>)}
      </Preview>
    )
  }
}
