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

  static readonly #active = new WeakMap<Document, Preview>()

  #activated = false
  #document?: Document
  #dwell?: ReturnType<typeof setTimeout>
  #controller?: AbortController

  readonly #panel = React.createRef<HTMLDivElement>()

  get defaultState(): State { return { value: null } }

  private get isOpen(): boolean { return this.state.value !== null }

  /**
   * The trigger and panel remain siblings.
   * @returns Shared pointer and keyboard handlers.
   */
  private get interactions() {
    return {
      onBlur: this.blur,
      onKeyDown: this.keyDown,
      onPointerDown: this.pointerDown,
      onPointerEnter: this.enter,
      onPointerLeave: this.leave,
    }
  }

  shouldComponentUpdate(nextProps: Readonly<typeof this.props>, nextState: Readonly<State>): boolean {
    // Static preview metadata may contain a lazy content getter.
    return nextProps.preview !== this.props.preview || super.shouldComponentUpdate(nextProps, nextState)
  }

  componentDidUpdate(previous: Readonly<Props>, state: Readonly<State>): void {
    super.componentDidUpdate(previous, state)
    if (previous.to !== this.props.to || (
      previous.preview !== this.props.preview
      && (!this.props.preview || typeof previous.preview === 'function' || typeof this.props.preview === 'function')
    )) this.close()
  }

  componentWillUnmount(): void {
    this.release()
    super.componentWillUnmount()
  }

  /**
   * Treat the trigger and its interactive siblings as one focus boundary.
   * @param target - Pointer or focus destination.
   * @returns Whether the destination belongs to this preview.
   */
  private contains(target: EventTarget | null | undefined): boolean {
    return target instanceof Node && Boolean(
      this.rootNode?.contains(target) || this.#panel.current?.contains(target),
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

  /** Claim the document during dwell as well as while the panel is open. */
  private claim(): void {
    const document = this.rootNode?.ownerDocument
    if (!document || this.#document) return
    Preview.#active.get(document)?.close()
    Preview.#active.set(document, this)
    this.#document = document
    document.addEventListener('pointerdown', this.outside, true)
    document.addEventListener('keydown', this.dismiss, true)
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
    this.claim()
    clearTimeout(this.#dwell)
    this.#dwell = undefined
    if (activated) this.#activated = true
    if (this.#controller) return
    const { preview, to } = this.props
    const controller = new AbortController()
    this.#controller = controller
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

  private release(): void {
    const document = this.#document
    if (document) {
      document.removeEventListener('pointerdown', this.outside, true)
      document.removeEventListener('keydown', this.dismiss, true)
      if (Preview.#active.get(document) === this) Preview.#active.delete(document)
      this.#document = undefined
    }
    clearTimeout(this.#dwell)
    this.#dwell = undefined
    this.#controller?.abort()
    this.#controller = undefined
    this.#activated = false
  }

  private close = (): void => {
    // A loading or open state may still be queued in React's update batch.
    const pending = this.#controller || this.isOpen
    this.release()
    if (pending) void this.setState({ value: null })
  }

  private toggleHelp(): void {
    if (this.#activated) this.close()
    else this.open(true)
  }

  private enter = (event: React.PointerEvent): void => {
    if (event.pointerType === 'touch') return
    if (this.#controller || this.#dwell !== undefined) return
    this.claim()
    this.#dwell = setTimeout(() => this.open(), 450)
  }

  private leave = (event: React.PointerEvent): void => {
    if (this.contains(event.relatedTarget)) return
    const focused = this.#document?.activeElement
    if (this.#panel.current?.contains(focused) || (this.#activated && this.contains(focused))) return
    this.close()
  }

  private pointerDown = (event: React.PointerEvent): void => {
    if (event.currentTarget !== this.rootNode) return
    if (!this.props.help) this.close()
  }

  private keyDown = (event: React.KeyboardEvent): void => {
    if (event.defaultPrevented) return
    const activate = this.props.help
      ? event.key === Keyboard.Enter || event.key === Keyboard.Space
      : event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.key === Keyboard.ArrowDown
    if (event.currentTarget === this.rootNode && activate) {
      event.preventDefault()
      event.stopPropagation()
      if (this.props.help) this.toggleHelp()
      else this.open(true)
      return
    }
    if (event.key === Keyboard.Enter && event.target instanceof Element && event.target.closest('a, button')) {
      event.stopPropagation()
    }
  }

  private dismiss = (event: KeyboardEvent): void => {
    if (event.defaultPrevented) return
    const insidePanel = this.#panel.current?.contains(this.#document?.activeElement)
    if (event.key === Keyboard.Tab && !this.#activated && !insidePanel) {
      this.close()
      return
    }
    if (event.key !== Keyboard.Escape) return
    if (!this.isOpen) {
      this.close()
      return
    }
    event.preventDefault()
    event.stopPropagation()
    const root = this.rootNode
    if (root instanceof HTMLElement && this.contains(root.ownerDocument.activeElement)) root.focus()
    this.close()
  }

  /**
   * Activate Help or follow an ordinary link.
   * @param event - Trigger click, including native keyboard activation.
   */
  private activate = (event: React.MouseEvent<HTMLElement>): void => {
    const { children } = this.props
    if (!this.props.help) this.close()
    if (React.isValidElement<React.HTMLAttributes<HTMLElement>>(children)) {
      children.props.onClick?.(event)
    }
    if (!this.props.help || event.defaultPrevented) return
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    this.toggleHelp()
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
        'aria-keyshortcuts': help ? undefined : 'Alt+ArrowDown',
        'onBlur': withInteraction(children.props.onBlur, this.blur),
        'onClick': this.activate,
        'onKeyDown': withInteraction(children.props.onKeyDown, this.keyDown),
        'onPointerDown': withInteraction(children.props.onPointerDown, this.pointerDown),
        'onPointerEnter': withInteraction(children.props.onPointerEnter, this.enter),
        'onPointerLeave': withInteraction(children.props.onPointerLeave, this.leave),
      })
    }
    return (
      <>
        {trigger}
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
