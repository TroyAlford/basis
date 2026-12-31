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
  to: string,
  signal: AbortSignal,
) => LinkPreview | undefined | Promise<LinkPreview | undefined>

/** Discover static metadata or defer an application lookup until interaction. */
type PreviewSource = (to: string) => LinkPreview | PreviewResolver | undefined

/** Internal bridge between the router, application layout and dialogs. */
export const PreviewContext = React.createContext<PreviewSource | undefined>(undefined)

interface PanelProps extends IPopup {
  /** Optional navigation to the full resource. */
  destination?: React.ReactNode,
  /** Resolved content, or undefined during an asynchronous request. */
  value?: LinkPreview,
}

/** An interactive popup positioned by the existing Popup mixin. */
class PreviewPanel extends Component<PanelProps> {
  static displayName = 'PreviewPanel'

  static get mixins(): Set<Mixin> { return super.mixins.add(Popup) }

  get attributes() {
    return { ...super.attributes, 'aria-label': 'Preview', 'role': 'group' }
  }

  content(): React.ReactNode {
    const { value } = this.props
    return (
      <div className="preview-body">
        {value ? (
          <>
            <strong>{value.title}</strong>
            <PreviewContext.Provider value={undefined}>
              <div className="summary">{value.content}</div>
            </PreviewContext.Provider>
            {value.actions}
          </>
        ) : (
          <span role="status">Loading preview…</span>
        )}
        {this.props.destination}
      </div>
    )
  }
}

interface Props {
  /** Preferred position relative to the trigger. */
  anchorPoint?: AnchorPoint,
  /** Link or help affordance to anchor the panel. */
  children?: React.ReactNode,
  /** Full destination action. */
  destination?: React.ReactNode,
  /** A Help button opens on activation, while a link still navigates. */
  help?: boolean,
  /** Local content or a lazy resolver. */
  preview: LinkPreview | PreviewResolver,
  /** Destination, including any fragment. */
  to: string,
}

interface State {
  /** Null when closed, undefined while loading. */
  value?: LinkPreview | null,
}

/** Shared interaction boundary. The popup is a sibling of the trigger, outside its activation target. */
export class Preview extends Component<Props, HTMLSpanElement, State> {
  static displayName = 'Preview'

  #controller?: AbortController
  #pointer = false
  #hover = false
  #toggleClosed = false
  #trigger: HTMLElement | null = null

  get tag(): 'span' { return 'span' }

  get defaultState(): State { return { value: null } }

  private get isOpen(): boolean { return this.state.value !== null }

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
    if (previous.to !== this.props.to || (
      previous.preview !== this.props.preview
      && (typeof previous.preview === 'function' || typeof this.props.preview === 'function')
    )) this.close()
  }

  componentWillUnmount(): void {
    this.#controller?.abort()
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
    if (this.#controller) return
    const { preview, to } = this.props
    const controller = new AbortController()
    this.#controller = controller
    try {
      const result = typeof preview === 'function' ? preview(to, controller.signal) : preview
      if (!result) {
        this.#controller = undefined
        return
      }
      this.listen(true)
      if (result instanceof Promise) {
        void this.setState({ value: undefined })
        void result.then(value => {
          if (controller.signal.aborted) return
          if (value) void this.setState({ value })
          else this.close()
        }, () => {
          if (!controller.signal.aborted) this.close()
        })
      } else void this.setState({ value: result })
    } catch {
      this.close()
    }
  }

  private close = (): void => {
    if (!this.#controller) return
    this.#controller.abort()
    this.#controller = undefined
    this.listen(false)
    this.#hover = false
    this.#pointer = false
    this.#trigger = null
    void this.setState({ value: null })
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
      this.#toggleClosed = this.isOpen && !this.#hover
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
    if (event.key !== Keyboard.Escape || event.defaultPrevented || !this.isOpen) return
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
    const { anchorPoint, children, destination, help, preview } = this.props
    const anchor = this.rootNode?.firstElementChild
    const expanded = this.isOpen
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
        {this.isOpen && anchor instanceof HTMLElement && (
          <PreviewPanel
            constrainHeight
            anchorPoint={anchorPoint ?? (help ? AnchorPoint.BottomStart : AnchorPoint.TopStart)}
            anchorTo={anchor}
            arrow={!help}
            destination={destination}
            value={typeof preview === 'function' ? this.state.value : preview}
          />
        )}
      </>
    )
  }
}
