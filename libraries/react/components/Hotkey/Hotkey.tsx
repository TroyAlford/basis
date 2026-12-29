import { deepEquals } from '../../../utilities'
import { HTMLComment } from '../HTMLComment/HTMLComment'

/** A keyboard shortcut scoped to its containing element or the document. */
export interface HotkeyProps {
  /** Require Alt or Option. */
  alt?: boolean,
  /** A single shortcut or successive keypresses, each with its own modifier symbols. */
  chord: string | readonly [string, ...string[]],
  /** Require Command or the platform's Meta key. */
  command?: boolean,
  /** Require Control. */
  control?: boolean,
  /** Accept either Control or Command. */
  controlOrCommand?: boolean,
  /** Action shown in the comment. */
  description?: string,
  /** Listen on the owning document instead of the nearest containing element. */
  global?: boolean,
  /** Receive the matching native keydown event. */
  onKeyPress: (event: KeyboardEvent) => void,
  /** Require Shift. */
  shift?: boolean,
}

/** A nonvisual keyboard binding at the position of its HTML comment. */
export class Hotkey extends HTMLComment<HotkeyProps> {
  static displayName = 'Hotkey'

  #step = 0
  #steps = this.steps
  #lastPress = 0
  #target?: Document | HTMLElement

  get attributes() {
    const attributes = super.attributes
    delete attributes.onKeyPress
    return attributes
  }

  /** @returns The normalized steps shared by the hint and keyboard matching. */
  private get steps() {
    const { alt, chord, command, control, controlOrCommand, shift } = this.props
    const sequence = typeof chord === 'string' ? [chord] : chord
    return sequence.map((step, index) => {
      const prefix = step.match(/^[⌃⌥⌘⇧]+/)?.[0] ?? ''
      const first = index === 0
      const either = first && Boolean(controlOrCommand)
      const ctrl = prefix.includes('⌃') || (first && Boolean(control))
      const meta = prefix.includes('⌘') || (first && Boolean(command))
      const option = prefix.includes('⌥') || (first && Boolean(alt))
      const shifted = prefix.includes('⇧') || (first && Boolean(shift))
      const key = step.slice(prefix.length)
      const modifiers = [
        ctrl ? '⌃' : '',
        option ? '⌥' : '',
        meta || either ? '⌘' : '',
        shifted ? '⇧' : '',
      ].join('')
      const label = key === ' ' ? 'Space' : key.length === 1 ? key.toLowerCase() : key
      const hint = (modifiers ? modifiers + '+' : '') + label
      return { ctrl, either, hint, key: key.toLowerCase(), meta, option, shifted }
    })
  }

  protected get commentText(): string {
    const hint = this.#steps.map(step => step.hint).join(' → ')
    const { description } = this.props
    return ' ' + hint + (description ? ': ' + description : '') + ' '
  }

  componentDidMount(): void {
    super.componentDidMount()
    this.bind(this.target)
  }

  componentDidUpdate(previous: Readonly<typeof this.props>, state: Readonly<typeof this.state>): void {
    const steps = this.steps
    if (!deepEquals(steps, this.#steps)) {
      this.#step = 0
      this.#steps = steps
    }
    super.componentDidUpdate(previous, state)
    this.bind(this.target)
  }

  componentWillUnmount(): void {
    this.bind(undefined)
    super.componentWillUnmount()
  }

  /** @returns The event boundary containing the mounted comment. */
  private get target() {
    return this.props.global ? this.comment?.ownerDocument : this.comment?.parentElement ?? undefined
  }

  /**
   * Move the listeners only when the scope changes.
   * @param target - The new scope, or undefined on unmount.
   */
  private bind(target?: Document | HTMLElement): void {
    if (this.#target === target) return
    this.#target?.removeEventListener('keydown', this.onKeyDown)
    this.#target?.removeEventListener('focusout', this.onFocusOut)
    this.#step = 0
    this.#target = target
    target?.addEventListener('keydown', this.onKeyDown)
    target?.addEventListener('focusout', this.onFocusOut)
  }

  /**
   * Cancel an unfinished chord when focus leaves its scope.
   * @param event - The focus transition.
   */
  private onFocusOut = (event: FocusEvent): void => {
    if (!(event.relatedTarget instanceof Node) || !this.#target?.contains(event.relatedTarget)) this.#step = 0
  }

  /**
   * Consume a matching shortcut before it reaches outer bindings or browser defaults.
   * @param event - The native event bubbling through this scope.
   */
  private onKeyDown = (event: KeyboardEvent): void => {
    const steps = this.#steps
    if (event.defaultPrevented || event.isComposing) {
      this.#step = 0
      return
    }
    if (steps.length > 1 && event.repeat) return
    if (event.timeStamp - this.#lastPress > 1000) this.#step = 0
    const step = steps[this.#step]
    if (!step) return
    if (event.key.toLowerCase() !== step.key && ['Control', 'Shift', 'Alt', 'Meta'].includes(event.key)) return
    const matches = step.key === event.key.toLowerCase()
      && step.shifted === event.shiftKey && step.option === event.altKey
      && (step.either ? event.ctrlKey || event.metaKey : step.ctrl === event.ctrlKey && step.meta === event.metaKey)
    if (!matches) {
      this.#step = 0
      return
    }
    event.preventDefault()
    event.stopPropagation()
    this.#lastPress = event.timeStamp
    this.#step++
    if (this.#step !== steps.length) return
    this.#step = 0
    this.props.onKeyPress(event)
  }
}
