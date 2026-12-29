import { Hotkey, Keys } from 'basis/react'
import { describe, expect, mock, test } from 'bun:test'
import * as React from 'react'
import { render } from '../../testing/render'

/**
 * Send a native keydown through the same bubbling path as a focused control.
 * @param target - The focused control.
 * @param options - The key and modifiers.
 * @returns The dispatched event.
 */
function press(target: EventTarget, options: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...options })
  target.dispatchEvent(event)
  return event
}

describe('Hotkey', () => {
  test('renders the hint and listens only inside the nearest element', async () => {
    const save = mock()
    const app = await render(
      <div>
        <section>
          <Hotkey chord="Cmd+Shift+S" description="Save" onKeyPress={save} />
          <button>Inside</button>
        </section>
        <button>Outside</button>
      </div>,
    )
    const section = app.node.firstElementChild
    if (!section) throw new Error('Missing shortcut scope')
    expect(section.firstChild?.nodeType).toBe(Node.COMMENT_NODE)
    expect(section.innerHTML).toBe('<!-- ⌘⇧+s: Save --><button>Inside</button>')
    const inside = section.firstElementChild
    const outside = app.node.lastElementChild
    if (!inside || !outside) throw new Error('Missing shortcut controls')
    const shortcut = { key: 'S', metaKey: true, shiftKey: true }
    expect(press(outside, shortcut).defaultPrevented).toBe(false)
    expect(press(inside, { ...shortcut, shiftKey: false }).defaultPrevented).toBe(false)
    expect(press(inside, { ...shortcut, altKey: true }).defaultPrevented).toBe(false)
    expect(press(inside, { ...shortcut, isComposing: true }).defaultPrevented).toBe(false)
    expect(save).not.toHaveBeenCalled()
    const event = press(inside, shortcut)
    expect(event.defaultPrevented).toBe(true)
    expect(save).toHaveBeenCalledWith(event)
    press(inside, { ctrlKey: true, key: 's', shiftKey: true })
    expect(save).toHaveBeenCalledTimes(1)
    app.unmount()
  })

  test('resolves Mod on the owning platform and keeps explicit modifiers distinct', async () => {
    const browser = document.defaultView?.navigator
    if (!browser) throw new Error('Missing browser')
    const original = Object.getOwnPropertyDescriptor(browser, 'platform')
    try {
      for (const platform of ['MacIntel', 'Win32']) {
        Object.defineProperty(browser, 'platform', { configurable: true, value: platform })
        const save = mock()
        const app = await render(<div><Hotkey chord="Mod+Shift+S" description="Save" onKeyPress={save} /></div>)
        const mac = platform === 'MacIntel'
        expect(app.node.innerHTML).toBe(mac ? '<!-- ⌘⇧+s: Save -->' : '<!-- ⌃⇧+s: Save -->')
        press(app.node, { ctrlKey: mac, key: 's', metaKey: !mac, shiftKey: true })
        expect(save).not.toHaveBeenCalled()
        press(app.node, { ctrlKey: !mac, key: 's', metaKey: mac, shiftKey: true })
        expect(save).toHaveBeenCalledTimes(1)
        app.unmount()
      }
    } finally {
      if (original) Object.defineProperty(browser, 'platform', original)
      else Reflect.deleteProperty(browser, 'platform')
    }
  })

  test('matches named, ASCII and glyph modifiers with the same hint', async () => {
    const run = mock()
    for (const chord of ['Ctrl+Opt+Cmd+Shift+P', '^~@$P', '⌃⌥⌘⇧P']) {
      const app = await render(<div><Hotkey chord={chord} onKeyPress={run} /></div>)
      expect(app.node.innerHTML).toBe('<!-- ⌃⌥⌘⇧+p -->')
      press(app.node, { altKey: true, ctrlKey: true, key: 'P', metaKey: true, shiftKey: true })
      app.unmount()
    }
    expect(run).toHaveBeenCalledTimes(3)
  })

  test('rejects unknown modifiers rather than binding a bare key', async () => {
    const app = await render(<div><Hotkey chord="Crtl+S" onKeyPress={mock()} /></div>)
    expect(app.root.childNodes).toHaveLength(0)
    app.unmount()
  })

  test('matches named Plus and Space on successive steps', async () => {
    const run = mock()
    const app = await render(<div><Hotkey chord={['Ctrl+Plus', 'Space']} onKeyPress={run} /></div>)
    press(app.node, { ctrlKey: true, key: '+', shiftKey: true })
    press(app.node, { key: ' ' })
    expect(run).toHaveBeenCalledTimes(1)
    app.unmount()
  })

  test('updates the binding and hint in place, then unregisters on removal', async () => {
    const local = mock()
    const global = mock()
    const app = await render(<div><Hotkey chord={Keys.S} onKeyPress={local} /></div>)
    const marker = app.node.firstChild
    press(app.node, { key: 's' })
    expect(local).toHaveBeenCalledTimes(1)
    await app.update(<div><Hotkey global chord={[Keys.Enter, Keys.Space]} onKeyPress={global} /></div>)
    expect(app.node.firstChild).toBe(marker)
    expect(app.node.innerHTML).toBe('<!-- Enter → Space -->')
    press(app.node, { key: 's' })
    press(document, { key: 'Enter' })
    expect(global).not.toHaveBeenCalled()
    press(document, { key: ' ' })
    expect(local).toHaveBeenCalledTimes(1)
    expect(global).toHaveBeenCalledTimes(1)
    await app.update(<div />)
    press(document, { key: 'Enter' })
    expect(global).toHaveBeenCalledTimes(1)
    expect(app.node.childNodes).toHaveLength(0)
    app.unmount()
  })

  test('matches ordered steps with independent modifiers and cancels interrupted chords', async () => {
    const create = mock()
    const app = await render(<div><Hotkey chord={['⇧⌃P', 'N']} description="New" onKeyPress={create} /></div>)
    expect(app.node.innerHTML).toBe('<!-- ⌃⇧+p → n: New -->')
    const prefix = { ctrlKey: true, key: 'P', shiftKey: true }
    press(app.node, { key: 'n' })
    press(app.node, prefix)
    press(app.node, { key: 'Escape' })
    press(app.node, { key: 'n' })
    press(app.node, prefix)
    app.node.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    press(app.node, { key: 'n' })
    expect(create).not.toHaveBeenCalled()
    expect(press(app.node, prefix).defaultPrevented).toBe(true)
    press(app.node, { ...prefix, repeat: true })
    const last = press(app.node, { key: 'n' })
    expect(create).toHaveBeenCalledWith(last)
    expect(create).toHaveBeenCalledTimes(1)
    app.unmount()
  })

  test('leaves rejected keypresses available to the browser and other bindings', async () => {
    const search = mock()
    const app = await render(
      <div>
        <Hotkey chord="/" when={event => !(event.target instanceof HTMLInputElement)} onKeyPress={search} />
        <input />
      </div>,
    )
    const input = app.node.querySelector('input')
    if (!input) throw new Error('Missing input')
    expect(press(input, { key: '/' }).defaultPrevented).toBe(false)
    expect(search).not.toHaveBeenCalled()
    expect(press(app.node, { key: '/' }).defaultPrevented).toBe(true)
    expect(search).toHaveBeenCalledTimes(1)
    app.unmount()
  })

  test('the nearest matching shortcut takes priority over a document binding', async () => {
    const local = mock()
    const global = mock()
    const app = await render(
      <div>
        <Hotkey global chord={Keys.S} onKeyPress={global} />
        <section><Hotkey chord={Keys.S} onKeyPress={local} /><button>Inside</button></section>
      </div>,
      document.body.appendChild(document.createElement('div')),
    )
    const button = app.node.querySelector('button')
    if (!button) throw new Error('Missing nested control')
    press(button, { key: 's' })
    expect(local).toHaveBeenCalledTimes(1)
    expect(global).not.toHaveBeenCalled()
    press(document.body, { key: 's' })
    expect(global).toHaveBeenCalledTimes(1)
    await app.update(<div />)
    app.unmount()
    app.root.remove()
  })
})
