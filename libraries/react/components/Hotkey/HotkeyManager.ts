import { deepEquals } from '../../../utilities/functions/deepEquals'
import type { Hotkey } from './Hotkey'

type Scope = Document | HTMLElement
type Step = Hotkey['steps'][number]

interface Sequence {
  anchor: HTMLElement,
  candidates: Hotkey[],
  index: number,
}

const managers = new WeakMap<Document, HotkeyManager>()

/**
 * Compare a normalized step to the native keypress.
 * @param step - The expected key and modifiers.
 * @param event - The current keypress.
 * @returns Whether the step matches.
 */
function matches(step: Step, event: KeyboardEvent): boolean {
  return step.key === event.key.toLowerCase()
    && (step.shifted === event.shiftKey || (step.key === '+' && !step.shifted))
    && step.option === event.altKey
    && step.ctrl === event.ctrlKey && step.meta === event.metaKey
}

/** One chord and one hint across all the scopes in a document. */
export class HotkeyManager {
  #applications = 0
  #scopes = new Map<Scope, Set<Hotkey>>()
  #sequence?: Sequence

  /**
   * Share a manager without retaining a closed document.
   * @param document - The owning browser document.
   * @returns The manager for that document.
   */
  static forDocument(document: Document): HotkeyManager {
    const existing = managers.get(document)
    if (existing) return existing
    const manager = new HotkeyManager(document)
    managers.set(document, manager)
    return manager
  }

  private constructor(private readonly document: Document) {}

  /**
   * Enable the application-level shortcut overview, even before routes mount.
   * @returns The application cleanup.
   */
  enableHelp(): () => void {
    this.#applications++
    this.listen(this.document)
    return () => {
      this.#applications--
      this.cancel()
      this.release(this.document)
    }
  }

  /**
   * Listen once per scope, including detached editors.
   * @param scope - The event boundary.
   * @returns The bindings on that boundary.
   */
  private listen(scope: Scope): Set<Hotkey> {
    const existing = this.#scopes.get(scope)
    if (existing) return existing
    const bindings = new Set<Hotkey>()
    this.#scopes.set(scope, bindings)
    scope.addEventListener('keydown', this.onKeyDown)
    scope.addEventListener('focusout', this.cancel)
    this.document.defaultView?.addEventListener('blur', this.cancel)
    this.document.addEventListener('pointerdown', this.cancel, true)
    return bindings
  }

  /**
   * Remove empty listeners when the last binding or application leaves.
   * @param scope - The boundary being released.
   */
  private release(scope: Scope): void {
    if (this.#scopes.get(scope)?.size || (scope === this.document && this.#applications)) return
    scope.removeEventListener('keydown', this.onKeyDown)
    scope.removeEventListener('focusout', this.cancel)
    this.#scopes.delete(scope)
    if (!this.#scopes.size) {
      this.document.defaultView?.removeEventListener('blur', this.cancel)
      this.document.removeEventListener('pointerdown', this.cancel, true)
    }
  }

  /**
   * Register a chord in its event scope.
   * @param scope - The containing element or document.
   * @param binding - The mounted Hotkey.
   * @returns The registration's cleanup.
   */
  register(scope: Scope, binding: Hotkey): () => void {
    const bindings = this.listen(scope)
    for (const other of bindings) {
      const shorter = other.steps.length < binding.steps.length ? other.steps : binding.steps
      const longer = shorter === other.steps ? binding.steps : other.steps
      if (shorter.length !== longer.length && deepEquals(shorter, longer.slice(0, shorter.length))) {
        throw new Error('A Hotkey cannot also be a prefix of another chord in the same scope.')
      }
    }
    bindings.add(binding)
    return () => {
      bindings.delete(binding)
      if (this.#sequence?.candidates.includes(binding)) {
        const { anchor, candidates, index } = this.#sequence
        const remaining = candidates.filter(candidate => candidate !== binding)
        this.#sequence = remaining.length ? { anchor, candidates: remaining, index } : undefined
        this.#sequence?.candidates[0]?.forceUpdate()
      }
      this.release(scope)
    }
  }

  /**
   * Only the nearest candidate renders the shared panel.
   * @param binding - The rendering Hotkey.
   * @returns The distinct next keys and their descriptions.
   */
  hintFor(binding: Hotkey) {
    const sequence = this.#sequence
    if (!sequence || sequence.candidates[0] !== binding) return undefined
    const options = new Map<string, { description: string, group: string, key: string }>()
    for (const candidate of sequence.candidates) {
      const key = sequence.index === 0
        ? candidate.steps.map(step => step.hint).join(' → ')
        : candidate.steps[sequence.index]?.hint
      if (!key || options.has(key)) continue
      const { description = '', group = '' } = candidate.props
      options.set(key, { description, group: sequence.index === 0 ? group : '', key })
    }
    return {
      anchor: sequence.anchor,
      options: [...options.values()].sort((a, b) => a.group.localeCompare(b.group)
        || a.description.localeCompare(b.description) || a.key.localeCompare(b.key)),
    }
  }

  /** Close the panel without intercepting the event that ended the sequence. */
  private cancel = (): void => {
    const owner = this.#sequence?.candidates[0]
    this.#sequence = undefined
    owner?.forceUpdate()
  }

  /**
   * Match the nearest scope first and combine viable continuations along the bubble path.
   * @param event - The native keydown.
   */
  private onKeyDown = (event: KeyboardEvent): void => {
    const scopes = event.composedPath().filter((node): node is Scope => this.#scopes.has(node as Scope))
    if (scopes[0] !== event.currentTarget) return
    const bare = !event.ctrlKey && !event.metaKey && !event.altKey
    const editing = event.target instanceof Element
      && event.target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')
    if (event.defaultPrevented || event.isComposing || (bare && editing && event.key.length === 1)) {
      this.cancel()
      return
    }
    const active = this.#sequence
    if (active && (event.repeat || ['Control', 'Shift', 'Alt', 'Meta'].includes(event.key))) return
    const help = this.#applications > 0 && bare && event.key === '?'
    if (active && (event.key === 'Escape' || (help && active.index === 0))) {
      this.cancel()
      event.preventDefault()
      event.stopPropagation()
      return
    }
    const bindings = scopes.flatMap(scope => [...this.#scopes.get(scope) ?? []])
    let index = help ? 0 : active?.index ?? 0
    let candidates = bindings.filter(binding => {
      if (!help && active && !active.candidates.includes(binding)) return false
      const step = binding.steps[index]
      return step && (help || matches(step, event)) && binding.props.when?.(event) !== false
    })
    // A modified shortcut can interrupt a chord without swallowing the command.
    if (!candidates.length && active && !bare) {
      index = 0
      candidates = bindings.filter(binding => matches(binding.steps[0], event) && binding.props.when?.(event) !== false)
    }
    const first = candidates[0]
    if (!first || (event.repeat && first.steps.length > 1)) {
      this.cancel()
      return
    }
    event.preventDefault()
    event.stopPropagation()
    this.cancel()
    if (!help && first.steps.length === index + 1) {
      first.props.onKeyPress(event)
      return
    }
    const anchor = event.target instanceof HTMLElement ? event.target : this.document.body
    this.#sequence = {
      anchor,
      candidates: help ? candidates : candidates.filter(binding => binding.steps.length > index + 1),
      index: help ? 0 : index + 1,
    }
    first.forceUpdate()
  }
}
