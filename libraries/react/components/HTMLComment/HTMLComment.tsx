import { Component } from '../Component/Component'

/** A DOM comment with a React-owned placeholder for server rendering and removal. */
export class HTMLComment<Props = object> extends Component<Props & { children?: string }, HTMLSpanElement> {
  static displayName = 'HTMLComment'

  /** The mounted comment, available to subclasses after the swap. */
  protected comment?: Comment

  /** @returns The text of the marker. */
  protected get commentText(): string { return this.props.children ?? '' }

  get tag(): 'span' { return 'span' }

  get attributes(): Record<string, unknown> {
    return { ...super.attributes, hidden: true }
  }

  override content(): null { return null }

  componentDidMount(): void {
    super.componentDidMount()
    const span = this.rootNode
    if (!span) return
    this.comment ??= span.ownerDocument.createComment('')
    this.updateComment()
    span.replaceWith(this.comment)
  }

  componentDidUpdate(previous: Readonly<typeof this.props>, state: Readonly<typeof this.state>): void {
    super.componentDidUpdate(previous, state)
    this.updateComment()
  }

  private updateComment(): void {
    const body = this.commentText
    const text = body ? ' ' + body + ' ' : ''
    if (this.comment && this.comment.data !== text) this.comment.data = text
  }

  componentWillUnmount(): void {
    // React removes the original host node after this lifecycle returns.
    const span = this.rootNode
    if (span) this.comment?.replaceWith(span)
    this.comment = undefined
    super.componentWillUnmount()
  }
}
