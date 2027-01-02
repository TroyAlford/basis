import * as React from 'react'
import { createPortal } from 'react-dom'
import { deepEquals } from '../../../utilities/functions/deepEquals'
import { noop } from '../../../utilities/functions/noop'
import { AnchorPoint } from '../../types/AnchorPoint'
import { HTMLComment } from '../HTMLComment/HTMLComment'
import { Tooltip } from '../Tooltip/Tooltip'
import { HotkeyManager } from './HotkeyManager'

import './Hotkey.styles.ts'

/** A keyboard shortcut scoped to its containing element or the document. */
export interface HotkeyProps {
  /** A shortcut or ordered sequence, with modifiers on each step. */
  chord: string | readonly [string, ...string[]],
  /** Action shown in the comment. */
  description?: string,
  /** Listen on the owning document instead of the nearest containing element. */
  global?: boolean,
  /** Optional section heading in the question-mark shortcut guide. */
  group?: string,
  /** Receive the matching native keydown event. */
  onKeyPress: (event: KeyboardEvent) => void,
  /** Allow the shortcut only for events that pass this check. */
  when?: (event: KeyboardEvent) => boolean,
}

/** A nonvisual keyboard binding at the position of its HTML comment. */
export class Hotkey extends HTMLComment<HotkeyProps> {
  static displayName = 'Hotkey'

  #manager?: HotkeyManager
  #steps: ReturnType<Hotkey['parseChord']> = []
  #release: () => void = noop
  #target?: Document | HTMLElement

  /** @returns The normalized steps registered with the document manager. */
  get steps() { return this.#steps }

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
    return hint + (description ? ': ' + description : '')
  }

  componentDidMount(): void {
    this.#steps = this.parseChord()
    super.componentDidMount()
    this.bind()
  }

  componentDidUpdate(previous: Readonly<typeof this.props>, state: Readonly<typeof this.state>): void {
    const steps = this.parseChord()
    if (!deepEquals(steps, this.#steps)) {
      this.unbind()
      this.#steps = steps
    }
    super.componentDidUpdate(previous, state)
    this.bind()
  }

  componentWillUnmount(): void {
    this.unbind()
    super.componentWillUnmount()
  }

  /** Register at the actual comment location, including after a scope change. */
  private bind(): void {
    const target = this.props.global ? this.comment?.ownerDocument : this.comment?.parentElement ?? undefined
    if (target === this.#target || !this.comment) return
    this.unbind()
    if (!target) return
    this.#manager = HotkeyManager.forDocument(this.comment.ownerDocument)
    this.#release = this.#manager.register(target, this)
    this.#target = target
  }

  /** Release the scope before React restores and removes the placeholder. */
  private unbind(): void {
    this.#release()
    this.#release = noop
    this.#manager = undefined
    this.#target = undefined
  }

  override render(): React.ReactNode {
    const hint = this.#manager?.hintFor(this)
    if (!hint) return <>{super.render()}</>
    return (
      <>
        {super.render()}
        {createPortal(
          <Tooltip
            visible
            anchorPoint={AnchorPoint.Bottom}
            anchorTo={hint.anchor}
            arrow={false}
            className="hotkey-hint"
            data-centered={String(hint.anchor === hint.anchor.ownerDocument.body)}
          >
            <div aria-live="polite" role="status">
              {hint.options.map(({ description, group, key }, index) => (
                <React.Fragment key={key}>
                  {group && hint.options[index - 1]?.group !== group && <strong>{group}</strong>}
                  <div><kbd>{key}</kbd>{description}</div>
                </React.Fragment>
              ))}
            </div>
          </Tooltip>,
          hint.anchor.ownerDocument.body,
        )}
      </>
    )
  }
}
