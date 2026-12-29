import { Component } from '../Component/Component'

/** A DOM comment with a React-owned placeholder for server rendering and removal. */
export class HTMLComment extends Component<{ children?: string }, HTMLSpanElement> {
  static displayName = 'HTMLComment'

  #comment?: Comment

  get tag(): 'span' { return 'span' }

  get attributes() {
    return { ...super.attributes, hidden: true }
  }

  override content(): null { return null }

  componentDidMount(): void {
    super.componentDidMount()
    const span = this.rootNode
    if (!span) return
    this.#comment = span.ownerDocument.createComment(this.props.children ?? '')
    span.replaceWith(this.#comment)
  }

  componentDidUpdate(previous: Readonly<typeof this.props>, state: Readonly<typeof this.state>): void {
    super.componentDidUpdate(previous, state)
    if (this.#comment && previous.children !== this.props.children) {
      this.#comment.data = this.props.children ?? ''
    }
  }

  componentWillUnmount(): void {
    // React removes the original host node after this lifecycle returns.
    const span = this.rootNode
    if (span) this.#comment?.replaceWith(span)
    this.#comment = undefined
    super.componentWillUnmount()
  }
}
