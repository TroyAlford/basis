import * as React from 'react'
import type { IPopup } from '../../mixins/Popup'
import { Popup } from '../../mixins/Popup'
import { AnchorPoint } from '../../types/AnchorPoint'
import { Keyboard } from '../../types/Keyboard'
import type { Mixin } from '../../types/Mixin'
import { focusBoundary } from '../../utilities/focusBoundary'
import { Component } from '../Component/Component'

import './Preview.styles.ts'

/** A destination summary. Actions can include application controls such as a walkthrough launcher. */
export interface LinkPreview {
  /** Optional controls after the summary. */
  actions?: React.ReactNode,
  /** Rich content, including images, links and formatted text. */
  content: React.ReactNode,
  /** Short heading for the preview. */
  title: string,
}

/** Resolve one destination when its preview opens. Return nothing for unavailable content. */
export type PreviewResolver = (
  href: string,
  signal: AbortSignal,
) => LinkPreview | undefined | Promise<LinkPreview | undefined>

/** Scope a resolver to an application subtree. A per-link resolver takes precedence. */
export const PreviewContext = React.createContext<PreviewResolver | undefined>(undefined)

interface PanelProps extends IPopup {
  /** Optional navigation to the full resource. */
  destination?: React.ReactNode,
  /** Destination including the requested section. */
  href: string,
  /** Local help or the destination resolver. */
  preview: LinkPreview | PreviewResolver,
}

interface PanelState {
  /** Undefined while loading, null when unavailable. */
  value?: LinkPreview | null,
}

/** A short-lived popup owns exactly one resolution and its cancellation. */
class PreviewPanel extends Component<PanelProps, HTMLDivElement, PanelState> {
  static displayName = 'PreviewPanel'

  static get mixins(): Set<Mixin> { return super.mixins.add(Popup) }

  readonly #controller = new AbortController()

  get attributes() {
    return { ...super.attributes, 'aria-label': 'Preview', 'role': 'group' }
  }

  componentDidMount(): void {
    super.componentDidMount()
    void this.resolve()
  }

  componentWillUnmount(): void {
    this.#controller.abort()
    super.componentWillUnmount()
  }

  /** Resolve only after opening. An abandoned request cannot update the panel. */
  private async resolve(): Promise<void> {
    const { href, preview } = this.props
    if (typeof preview !== 'function') return
    const { signal } = this.#controller
    try {
      const value = await preview(href, signal)
      if (!signal.aborted) void this.setState({ value: value ?? null })
    } catch {
      if (!signal.aborted) void this.setState({ value: null })
    }
  }

  content(): React.ReactNode {
    const { preview } = this.props
    const value = typeof preview === 'function' ? this.state.value : preview
    return (
      <>
        {value ? (
          <>
            <strong>{value.title}</strong>
            <div className="summary">{value.content}</div>
            {value.actions}
          </>
        ) : (
          <span role="status">{value === undefined ? 'Loading preview…' : 'Preview unavailable'}</span>
        )}
        {this.props.destination}
      </>
    )
  }
}

interface Props {
  /** Link or help affordance to anchor the panel. */
  children?: React.ReactNode,
  /** Full destination action. */
  destination?: React.ReactNode,
  /** A Help button opens on activation, while a link still navigates. */
  help?: boolean,
  /** Destination, including any fragment. */
  href: string,
  /** Local content or a lazy resolver. */
  preview: LinkPreview | PreviewResolver,
}

interface State {
  /** Whether this trigger currently owns a visible panel. */
  open: boolean,
}

/** Shared interaction boundary. The popup is a sibling of the trigger, outside its activation target. */
export class Preview extends Component<Props, HTMLSpanElement, State> {
  static displayName = 'Preview'

  #pointer = false
  #hover = false
  #toggleClosed = false
  #trigger: HTMLElement | null = null

  get tag(): 'span' { return 'span' }

  get defaultState(): State { return { open: false } }

  get attributes() {
    return {
      ...super.attributes,
      onBlur: focusBoundary(this.close),
      onFocus: this.focus,
      onKeyDown: this.keyDown,
      onPointerDown: this.pointerDown,
      onPointerEnter: this.enter,
      onPointerLeave: this.leave,
    }
  }

  componentDidUpdate(previous: Readonly<Props>, state: Readonly<State>): void {
    super.componentDidUpdate(previous, state)
    if (previous.href !== this.props.href || (
      previous.preview !== this.props.preview
      && (typeof previous.preview === 'function' || typeof this.props.preview === 'function')
    )) this.close()
  }

  componentWillUnmount(): void {
    this.listen(false)
    super.componentWillUnmount()
  }

  /**
   * Outside presses dismiss even when the target cannot receive focus.
   * @param event - Pointer press anywhere in the document.
   */
  private outside = (event: PointerEvent): void => {
    if (!this.rootNode?.contains(event.target as Node)) this.close()
  }

  /**
   * Subscribe only while open, on the trigger's own document.
   * @param open - Whether the preview is listening for dismissal.
   */
  private listen(open: boolean): void {
    const document = this.rootNode?.ownerDocument
    if (open) {
      document?.addEventListener('pointerdown', this.outside, true)
      document?.addEventListener('keydown', this.escape, true)
    } else {
      document?.removeEventListener('pointerdown', this.outside, true)
      document?.removeEventListener('keydown', this.escape, true)
    }
  }

  private open = (): void => {
    if (this.state.open) return
    this.listen(true)
    void this.setState({ open: true })
  }

  private close = (): void => {
    this.listen(false)
    this.#hover = false
    this.#pointer = false
    this.#trigger = null
    if (this.state.open) void this.setState({ open: false })
  }

  private enter = (event: React.PointerEvent): void => {
    if (event.pointerType === 'touch') return
    this.#hover = true
    this.open()
  }

  private leave = (): void => {
    this.#hover = false
    const root = this.rootNode
    if (!root?.contains(root.ownerDocument.activeElement)) this.close()
  }

  private pointerDown = (event: React.PointerEvent): void => {
    this.#pointer = true
    if (event.target instanceof HTMLButtonElement && event.target.parentElement === this.rootNode) {
      this.#toggleClosed = this.state.open && !this.#hover
      this.#trigger = event.target
    }
  }

  private focus = (): void => {
    if (!this.#pointer) this.open()
    this.#pointer = false
  }

  private keyDown = (event: React.KeyboardEvent): void => {
    this.#pointer = false
    if (event.key === Keyboard.Enter && event.target instanceof Element && event.target.closest('a, button')) {
      event.stopPropagation()
    }
  }

  private escape = (event: KeyboardEvent): void => {
    if (event.key !== Keyboard.Escape || event.defaultPrevented || !this.state.open) return
    event.preventDefault()
    event.stopPropagation()
    const root = this.rootNode
    const trigger = this.#trigger ?? root?.firstElementChild
    if (trigger instanceof HTMLElement && root?.contains(root.ownerDocument.activeElement)) trigger.focus()
    this.close()
  }

  /**
   * Activate Help or the explicit touch preview control.
   * @param event - Trigger click, including native keyboard activation.
   */
  private activate = (event: React.MouseEvent<HTMLElement>): void => {
    const { children } = this.props
    if (this.props.help && React.isValidElement<React.HTMLAttributes<HTMLElement>>(children)) {
      children.props.onClick?.(event)
    }
    if (event.defaultPrevented) return
    if (this.#toggleClosed) this.close()
    else this.open()
    this.#toggleClosed = false
    this.#pointer = false
  }

  content(): React.ReactNode {
    const { children, destination, help, href, preview } = this.props
    const anchor = this.rootNode?.firstElementChild
    const expanded = this.state.open
    const attributes = {
      'aria-expanded': expanded,
      ...(help ? { onClick: this.activate } : {}),
    }
    const trigger = React.isValidElement<React.HTMLAttributes<HTMLElement>>(children)
      ? React.cloneElement(children, attributes)
      : children
    return (
      <>
        {trigger}
        {!help && (
          <button
            aria-expanded={expanded}
            aria-label="Preview link"
            className="touch-preview"
            type="button"
            onClick={this.activate}
          >
            ?
          </button>
        )}
        {this.state.open && anchor instanceof HTMLElement && (
          <PreviewPanel
            constrainHeight
            anchorPoint={AnchorPoint.BottomStart}
            anchorTo={anchor}
            destination={destination}
            href={href}
            preview={preview}
          />
        )}
      </>
    )
  }
}
