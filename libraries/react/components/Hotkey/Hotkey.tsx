import { deepEquals } from '../../../utilities'
import { HTMLComment } from '../HTMLComment/HTMLComment'

/** A keyboard shortcut scoped to its containing element or the document. */
export interface HotkeyProps {
  /** A shortcut or ordered sequence, with modifiers on each step. */
  chord: string | readonly [string, ...string[]],
  /** Action shown in the comment. */
  description?: string,
  /** Listen on the owning document instead of the nearest containing element. */
  global?: boolean,
  /** Receive the matching native keydown event. */
  onKeyPress: (event: KeyboardEvent) => void,
  /** Allow the shortcut only for events that pass this check. */
  when?: (event: KeyboardEvent) => boolean,
}

/** A nonvisual keyboard binding at the position of its HTML comment. */
export class Hotkey extends HTMLComment<HotkeyProps> {
  static displayName = 'Hotkey'

  #step = 0
  #steps: ReturnType<Hotkey['parseChord']> = []
  #lastPress = 0
  #target?: Document | HTMLElement

  get attributes() {
    const attributes = super.attributes
    delete attributes.onKeyPress
    return attributes
  }

  /**
   * Resolve each step once for both the DOM hint and event matching.
   * @returns The ordered keypresses for the owning browser.
   */
  private parseChord() {
    const { chord } = this.props
    const sequence = typeof chord === 'string' ? [chord] : chord
    const platform = this.rootNode?.ownerDocument.defaultView?.navigator.platform ?? ''
    const apple = /Mac|iPhone|iPad|iPod/i.test(platform)
    return sequence.map(step => {
      const prefix = step.match(/^[⌃⌥⌘⇧^~@$]+(?=.)/)?.[0] ?? ''
      const parts = step.slice(prefix.length).split('+')
      const raw = parts.pop() ?? ''
      let ctrl = /[⌃^]/.test(prefix)
      let meta = /[⌘@]/.test(prefix)
      let option = /[⌥~]/.test(prefix)
      let shifted = /[⇧$]/.test(prefix)
      for (const part of parts) {
        switch (part.toLowerCase()) {
          case 'mod':
            if (apple) meta = true
            else ctrl = true
            break
          case 'ctrl':
          case 'control':
            ctrl = true
            break
          case 'cmd':
          case 'command':
          case 'meta':
            meta = true
            break
          case 'alt':
          case 'opt':
          case 'option':
            option = true
            break
          case 'shift':
            shifted = true
            break
          default:
            throw new Error('Unknown Hotkey modifier: ' + part)
        }
      }
      if (!raw) throw new Error('Missing Hotkey key in ' + step)
      const name = raw.toLowerCase()
      const key = name === 'space' ? ' ' : name === 'plus' ? '+' : name
      const symbols = [ctrl ? '⌃' : '', option ? '⌥' : '', meta ? '⌘' : '', shifted ? '⇧' : ''].join('')
      const label = key === ' ' ? 'Space' : key === '+' ? 'Plus' : key.length === 1 ? key : raw
      const hint = (symbols ? symbols + '+' : '') + label
      return { ctrl, hint, key, meta, option, shifted }
    })
  }

  protected get commentText(): string {
    const hint = this.#steps.map(step => step.hint).join(' → ')
    const { description } = this.props
    return ' ' + hint + (description ? ': ' + description : '') + ' '
  }

  componentDidMount(): void {
    this.#steps = this.parseChord()
    super.componentDidMount()
    this.bind(this.target)
  }

  componentDidUpdate(previous: Readonly<typeof this.props>, state: Readonly<typeof this.state>): void {
    const steps = this.parseChord()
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
      && (step.shifted === event.shiftKey || (step.key === '+' && !step.shifted))
      && step.option === event.altKey
      && step.ctrl === event.ctrlKey && step.meta === event.metaKey
    if (!matches || this.props.when?.(event) === false) {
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
