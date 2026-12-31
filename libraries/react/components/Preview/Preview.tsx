import * as React from 'react'
import type { IPopup } from '../../mixins/Popup'
import { Popup } from '../../mixins/Popup'
import { AnchorPoint } from '../../types/AnchorPoint'
import { Keyboard } from '../../types/Keyboard'
import type { Mixin } from '../../types/Mixin'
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
export type PreviewSource = (to: string) => LinkPreview | PreviewResolver | undefined

/** Internal bridge between the router, application layout and dialogs. */
export const PreviewContext = React.createContext<PreviewSource | undefined>(undefined)

interface PanelProps extends IPopup {
  /** Optional navigation to the full resource. */
  destination?: React.ReactNode,
  /** False shows only the destination, undefined indicates loading. */
  value?: LinkPreview | false,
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
        ) : value === undefined && <span role="status">Loading preview…</span>}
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
  preview?: LinkPreview | PreviewResolver,
  /** Destination, including any fragment. */
  to: string,
}

interface State {
  /** Null when closed, false for destination only, undefined while loading. */
  value?: LinkPreview | false | null,
}

/**
 * Preserve native trigger callbacks when adding preview behavior.
 * @param original - The consumer's event handler.
 * @param interaction - The preview's handler for the same event.
 * @returns Both handlers in dispatch order.
 */
function withInteraction<E extends React.SyntheticEvent>(
  original: ((event: E) => void) | undefined,
  interaction: (event: E) => void,
): (event: E) => void {
  if (!original) return interaction
  return event => {
    original(event)
    interaction(event)
  }
}

/** Shared interaction boundary. The popup is a sibling of the trigger, outside its activation target. */
export class Preview extends Component<Props, HTMLElement, State> {
  static displayName = 'Preview'

  #activated = false
  #controller?: AbortController
  #pointer = false
  #hover = false
  #toggleClosed = false
  #trigger: HTMLElement | null = null

  readonly #panel = React.createRef<HTMLDivElement>()
  readonly #touch = React.createRef<HTMLButtonElement>()

  get defaultState(): State { return { value: null } }

  private get isOpen(): boolean { return this.state.value !== null }

  /**
   * The trigger, optional touch control and panel remain siblings.
   * @returns Shared pointer and keyboard handlers.
   */
  private get interactions() {
    return {
      onBlur: this.blur,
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
   * Treat the trigger and its interactive siblings as one focus boundary.
   * @param target - Pointer or focus destination.
   * @returns Whether the destination belongs to this preview.
   */
  private contains(target: EventTarget | null | undefined): boolean {
    return target instanceof Node && Boolean(
      this.rootNode?.contains(target) || this.#panel.current?.contains(target) || this.#touch.current?.contains(target),
    )
  }

  private blur = (event: React.FocusEvent): void => {
    if (!this.contains(event.relatedTarget)) this.close()
  }

  /**
   * Outside presses dismiss even when the target cannot receive focus.
   * @param event - Pointer press anywhere in the document.
   */
  private outside = (event: PointerEvent): void => {
    if (!this.contains(event.target)) this.close()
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

  private unavailable = (): void => {
    if (this.#activated && this.props.help && this.props.destination) {
      void this.setState({ value: false })
    } else this.close()
  }

  /**
   * Explicit activation can promote a pending hover request to linked Help.
   * @param activated - Whether the user clicked or pressed an activation key.
   */
  private open = (activated = false): void => {
    if (activated) this.#activated = true
    if (this.#controller) return
    const { preview, to } = this.props
    const controller = new AbortController()
    this.#controller = controller
    this.listen(true)
    try {
      const result = typeof preview === 'function' ? preview(to, controller.signal) : preview
      if (!result) {
        this.unavailable()
        return
      }
      if (result instanceof Promise) {
        void this.setState({ value: undefined })
        void result.then(value => {
          if (controller.signal.aborted) return
          if (value) void this.setState({ value })
          else this.unavailable()
        }, () => {
          if (!controller.signal.aborted) this.unavailable()
        })
      } else void this.setState({ value: result })
    } catch {
      this.unavailable()
    }
  }

  private close = (): void => {
    if (!this.#controller) return
    this.#controller.abort()
    this.#controller = undefined
    this.#activated = false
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

  private leave = (event: React.PointerEvent): void => {
    if (this.contains(event.relatedTarget)) return
    this.#hover = false
    if (!this.contains(this.rootNode?.ownerDocument.activeElement)) this.close()
  }

  private pointerDown = (event: React.PointerEvent): void => {
    this.#pointer = true
    if (event.currentTarget === this.#touch.current || (this.props.help && event.currentTarget === this.rootNode)) {
      this.#toggleClosed = this.isOpen && !this.#hover
      this.#trigger = event.currentTarget as HTMLElement
    }
  }

  private focus = (): void => {
    if (!this.#pointer) this.open()
    this.#pointer = false
  }

  private keyDown = (event: React.KeyboardEvent): void => {
    this.#pointer = false
    if (event.defaultPrevented) return
    const help = this.props.help && event.currentTarget === this.rootNode
    if (help && (event.key === Keyboard.Enter || event.key === Keyboard.Space)) {
      event.preventDefault()
      event.stopPropagation()
      this.open(true)
      return
    }
    if (event.key === Keyboard.Enter && event.target instanceof Element && event.target.closest('a, button')) {
      event.stopPropagation()
    }
  }

  private escape = (event: KeyboardEvent): void => {
    if (event.key !== Keyboard.Escape || event.defaultPrevented || !this.isOpen) return
    event.preventDefault()
    event.stopPropagation()
    const root = this.rootNode
    const trigger = this.#trigger ?? root
    if (trigger instanceof HTMLElement && this.contains(root?.ownerDocument.activeElement)) trigger.focus()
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
    if (this.props.help && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) return
    event.preventDefault()
    if (this.#toggleClosed) this.close()
    else this.open(true)
    this.#toggleClosed = false
    this.#pointer = false
  }

  render(): React.ReactNode {
    const { anchorPoint, children, destination, help, preview } = this.props
    if (!preview) return children
    const anchor = this.rootNode
    const expanded = this.isOpen
    let trigger = children
    if (React.isValidElement<React.HTMLAttributes<HTMLElement>>(children)) {
      trigger = React.cloneElement(children, {
        'aria-expanded': expanded,
        'onBlur': withInteraction(children.props.onBlur, this.blur),
        'onFocus': withInteraction(children.props.onFocus, this.focus),
        'onKeyDown': withInteraction(children.props.onKeyDown, this.keyDown),
        'onPointerDown': withInteraction(children.props.onPointerDown, this.pointerDown),
        'onPointerEnter': withInteraction(children.props.onPointerEnter, this.enter),
        'onPointerLeave': withInteraction(children.props.onPointerLeave, this.leave),
        ...(help ? { onClick: this.activate } : {}),
      })
    }
    return (
      <>
        {trigger}
        {!help && (
          <button
            ref={this.#touch}
            {...this.interactions}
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
            {...this.interactions}
            anchorPoint={anchorPoint ?? (help ? AnchorPoint.BottomStart : AnchorPoint.TopStart)}
            anchorTo={anchor}
            arrow={!help}
            destination={destination}
            nodeRef={this.#panel}
            value={typeof preview === 'function' ? this.state.value : preview}
          />
        )}
      </>
    )
  }
}
