import { describe, expect, jest, mock, test } from 'bun:test'
import type { ReactNode } from 'react'
import { renderToString } from 'react-dom/server'
import { render } from '../../testing/render'
import { Simulate } from '../../testing/Simulate'
import { waitFor } from '../../testing/waitFor'
import { Keyboard } from '../../types/Keyboard'
import { ApplicationBase } from '../ApplicationBase/ApplicationBase'
import { Button } from '../Button/Button'
import { Component } from '../Component/Component'
import { Link } from '../Router/Link'
import { Router } from '../Router/Router'
import { Help } from './Help'
import type { LinkPreview, PreviewResolver } from './Preview'

class Guide extends Component {
  static previews = {
    '': { content: 'Introduction', title: 'Guide' },
    'saving': { content: 'Save a draft', title: 'Saving' },
  }

  content(): never { throw new Error('The destination must not mount') }
}

class ComponentPage extends Component {}

class Wiki extends ApplicationBase {
  protected get routes() {
    return { '/guide': { component: Guide }, '/ordinary': { component: ComponentPage } }
  }

  private hero = async () => ({ content: 'Wiki entry', title: 'Hero' })

  protected resolvePreview(to: string) {
    if (to === '/wiki/hero') return this.hero
    return super.resolvePreview(to)
  }

  protected layout(content: ReactNode) {
    return (
      <main>
        <Link to="/wiki/hero">Hero</Link>
        <Help to="/guide#saving" />
        <Link to="/guide#missing">Missing</Link>
        <Link to="/ordinary">Ordinary</Link>
        <Link to="https://example.org">External</Link>
        {content}
      </main>
    )
  }
}

/**
 * Open a link preview without following the destination.
 * @param target - The focused link.
 */
function previewKey(target: HTMLElement): void {
  target.dispatchEvent(new KeyboardEvent('keydown', {
    altKey: true,
    bubbles: true,
    cancelable: true,
    key: Keyboard.ArrowDown,
  }))
}

describe('Link previews', () => {
  test('automatic discovery starts with ordinary anchors and leaves unknown destinations plain', async () => {
    const routes = (
      <Router url="/">
        <Router.Route template="/">
          <div>
            <Link to="/guide">Guide</Link>
            <Link to="/guide#missing">Missing</Link>
            <Link to="/other">Other</Link>
          </div>
        </Router.Route>
        <Router.Route template="/guide"><Guide /></Router.Route>
      </Router>
    )
    expect(renderToString(routes)).not.toContain('preview component')
    const { node } = await render(routes)
    await waitFor(() => node.querySelector('[aria-expanded]') !== null)
    expect(node.querySelectorAll('a[aria-expanded]')).toHaveLength(1)
    const anchor = node.querySelector<HTMLAnchorElement>('a[href="/guide"]')
    expect(anchor.parentElement).toBe(node)
    previewKey(anchor)
    await waitFor(() => node.querySelector('[data-popup]') !== null)
    expect(node.querySelector<HTMLAnchorElement>('a[href="/guide"]')).toBe(anchor)
    anchor.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    await waitFor(() => !node.querySelector('[data-popup]'))
    expect(node.querySelector<HTMLAnchorElement>('a[href="/guide"]')).toBe(anchor)
    expect(node.querySelector('a[href="/guide#missing"]')?.parentElement).toBe(node)
    expect(node.querySelector('a[href="/other"]')?.parentElement).toBe(node)
  })

  test('preview triggers preserve consumer callbacks and respect canceled keyboard activation', async () => {
    const onFocus = mock(() => undefined)
    const onBlur = mock(() => undefined)
    const onKeyDown = mock((event: React.KeyboardEvent) => event.preventDefault())
    const { root } = await render(
      <Help label="Draft" onBlur={onBlur} onFocus={onFocus} onKeyDown={onKeyDown}>Save a draft</Help>,
    )
    const trigger = root.querySelector<HTMLElement>('[role="button"]')
    await Simulate.pressKey(trigger, Keyboard.Enter)
    expect(onKeyDown).toHaveBeenCalledTimes(1)
    expect(root.querySelector('[data-popup]')).toBeNull()
    trigger.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    expect(root.querySelector('[data-popup]')).toBeNull()
    trigger.click()
    await waitFor(() => root.querySelector('[data-popup]') !== null)
    expect(onFocus).toHaveBeenCalledTimes(1)
    trigger.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    await waitFor(() => !root.querySelector('[data-popup]'))
    expect(onBlur).toHaveBeenCalledTimes(1)
  })

  test('a standalone Router discovers a routed page without mounting its component', async () => {
    const { root: node } = await render(
      <Router url="/">
        <Router.Route template="/"><Link to="/guide">Read</Link></Router.Route>
        <Router.Route template="/guide"><Guide /></Router.Route>
      </Router>,
    )
    const link = node.querySelector('a')
    previewKey(link)
    await waitFor(() => node.textContent.includes('Introduction'))
    expect(node.querySelector('[data-popup] strong')?.textContent).toBe('Guide')
  })

  test('application overrides can delegate to the routed section and skip unknown anchors', async () => {
    const { node, update } = await render(<Wiki url="/" />)
    const hero = node.querySelector<HTMLAnchorElement>('a[href="/wiki/hero"]')
    const missing = node.querySelector('a[href="/guide#missing"]')
    for (const href of ['/guide#missing', '/ordinary', 'https://example.org']) {
      const anchor = node.querySelector('a[href="' + href + '"]')
      expect(anchor.parentElement).toBe(node.querySelector('main'))
      expect(anchor.hasAttribute('aria-expanded')).toBe(false)
    }
    expect(node.querySelectorAll('button')).toHaveLength(0)
    previewKey(hero)
    await waitFor(() => node.textContent.includes('Wiki entry'))
    hero.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    const help = node.querySelector<HTMLElement>('[aria-label="Help: Saving"]')
    help.click()
    await waitFor(() => node.textContent.includes('Save a draft'))
    expect(node.querySelector('[data-popup] strong')?.textContent).toBe('Saving')
    help.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    await waitFor(() => !node.querySelector('[data-popup]'))
    missing.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    await update()
    expect(node.querySelector('[data-popup]')).toBeNull()
    expect(missing.getAttribute('href')).toBe('/guide#missing')
  })

  test('only resolves the hovered link and cancels abandoned work on exit and unmount', async () => {
    const pending = Promise.withResolvers<LinkPreview>()
    const resolve = mock<PreviewResolver>(() => pending.promise)
    const { node, root, unmount } = await render(
      <div>
        <Link preview={resolve} to="/first">First</Link>
        <Link preview={resolve} to="/second">Second</Link>
      </div>,
    )
    document.body.append(root)
    const [first, second] = node.querySelectorAll('a')
    jest.useFakeTimers()
    try {
      first.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
      jest.advanceTimersByTime(200)
      first.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: second }))
      second.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, relatedTarget: first }))
      jest.advanceTimersByTime(200)
      second.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse' }))
      jest.advanceTimersByTime(450)
      expect(resolve).not.toHaveBeenCalled()
      expect(node.querySelector('[data-popup]')).toBeNull()
    } finally {
      jest.useRealTimers()
    }
    expect(resolve).not.toHaveBeenCalled()
    first.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
    await waitFor(() => node.textContent.includes('Loading preview'))
    expect(resolve).toHaveBeenCalledTimes(1)
    const [, signal] = resolve.mock.calls[0]
    expect(resolve.mock.calls[0][0]).toBe('/first')
    first.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse', relatedTarget: second }))
    await waitFor(() => signal.aborted)
    second.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse', relatedTarget: first }))
    await waitFor(() => resolve.mock.calls.length === 2)
    expect(resolve.mock.calls[1][0]).toBe('/second')
    unmount()
    await waitFor(() => resolve.mock.calls[1][1].aborted)
    root.remove()
  })

  test('a late response cannot replace another target and failure leaves navigation available', async () => {
    const pending = Promise.withResolvers<LinkPreview>()
    const resolve: PreviewResolver = to => (to === '/old' ? pending.promise : Promise.reject(new Error('Offline')))
    const { root: node, update } = await render(<Link preview={resolve} to="/old">Old</Link>)
    const link = node.querySelector('a')
    previewKey(link)
    await waitFor(() => node.textContent.includes('Loading preview'))
    await update(<Link preview={resolve} to="/new">New</Link>)
    await waitFor(() => !node.querySelector('[data-popup]'))
    previewKey(link)
    await update()
    await waitFor(() => !node.querySelector('[data-popup]'))
    pending.resolve({ content: 'Stale', title: 'Old' })
    await update()
    expect(node.textContent).not.toContain('Stale')
    expect(node.querySelector('[data-popup]')).toBeNull()
    expect(link.getAttribute('href')).toBe('/new')
  })

  test('activated linked Help keeps its new-tab action when the preview is missing or fails', async () => {
    const pending = Promise.withResolvers<LinkPreview>()
    const missing = async () => undefined
    for (const resolve of [missing, () => pending.promise]) {
      const { root, unmount } = await render(
        <div>
          <input defaultValue="original" />
          <Help resolve={resolve} to="/guide#saving" />
        </div>,
      )
      const draft = root.querySelector('input')
      draft.value = 'unsaved'
      const trigger = root.querySelector<HTMLElement>('[role=button]')
      if (resolve === missing) await Simulate.pressKey(trigger, Keyboard.Enter)
      else {
        trigger.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
        await waitFor(() => root.querySelector('[role=status]') !== null)
        trigger.click()
        pending.reject(new Error('Offline'))
      }
      await waitFor(() => root.querySelector('[data-popup] a') !== null && !root.querySelector('[role=status]'))
      const action = root.querySelector('[data-popup] a')
      expect(action.getAttribute('href')).toBe('/guide#saving')
      expect(action.getAttribute('target')).toBe('_blank')
      expect(draft.value).toBe('unsaved')
      unmount()
    }
  })

  test('a touch press opens local help and a second press closes it', async () => {
    const { root: node } = await render(<Help label="Editing"><em>Keep your draft</em></Help>)
    const button = node.querySelector<HTMLElement>('[role=button]')
    button.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'touch' }))
    expect(node.querySelector('[data-popup]')).toBeNull()
    button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }))
    button.click()
    await waitFor(() => button.getAttribute('aria-expanded') === 'true')
    expect(node.querySelector('em')?.textContent).toBe('Keep your draft')
    button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }))
    button.click()
    await waitFor(() => button.getAttribute('aria-expanded') === 'false')
  })

  test('toggles activated Help using keyboard and repeated mouse clicks after hover', async () => {
    const { root } = await render(<Help label="Editing">Keep your draft</Help>)
    const trigger = root.querySelector<HTMLElement>('[role=button]')
    trigger.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
    await waitFor(() => trigger.getAttribute('aria-expanded') === 'true')
    trigger.click()
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    trigger.click()
    await waitFor(() => trigger.getAttribute('aria-expanded') === 'false')
    await Simulate.pressKey(trigger, Keyboard.Enter)
    await waitFor(() => trigger.getAttribute('aria-expanded') === 'true')
    await Simulate.pressKey(trigger, Keyboard.Space)
    await waitFor(() => trigger.getAttribute('aria-expanded') === 'false')
  })

  test('dismisses a preview opened and closed in the same event batch', async () => {
    const { root } = await render(<Help label="Editing">Keep your draft</Help>)
    const trigger = root.querySelector<HTMLElement>('[role=button]')
    trigger.click()
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    await new Promise(resolve => setImmediate(resolve))
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(root.querySelector('[data-popup]')).toBeNull()
  })

  test('disabling a pending preview cancels its request and does not restore an orphaned panel', async () => {
    const pending = Promise.withResolvers<LinkPreview>()
    const resolve = mock<PreviewResolver>(() => pending.promise)
    const { node, update } = await render(<Link preview={resolve} to="/guide">Guide</Link>)
    previewKey(node)
    await waitFor(() => node.getAttribute('aria-expanded') === 'true')
    const signal = resolve.mock.calls[0][1]
    await update(<Link preview={false} to="/guide">Guide</Link>)
    expect(signal.aborted).toBe(true)
    pending.resolve({ content: 'Late', title: 'Guide' })
    await update(<Link preview={resolve} to="/guide">Guide</Link>)
    expect(node.getAttribute('aria-expanded')).toBe('false')
  })

  test('touch links keep the original prose and navigate without extra controls', async () => {
    const resolve = mock(() => ({ content: 'Details', title: 'Guide' }))
    const { node, update } = await render(
      <p>Read <Link preview={resolve} to="/guide">Guide</Link> or <Link preview={resolve} to="/faq">FAQ</Link>.</p>,
    )
    const link = node.querySelector('a')
    link.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'touch' }))
    link.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }))
    await update()
    expect(node.textContent).toBe('Read Guide or FAQ.')
    expect(node.children).toHaveLength(2)
    expect(link.getAttribute('href')).toBe('/guide')
    expect(resolve).not.toHaveBeenCalled()
  })

  test('a deliberate preview replaces a focused preview and cancels its request', async () => {
    const pending = Promise.withResolvers<LinkPreview>()
    const resolve = mock<PreviewResolver>(() => pending.promise)
    const { node, root } = await render(
      <div>
        <Link preview={resolve} to="/first">First</Link>
        <Help label="Second">Details</Help>
      </div>,
    )
    document.body.append(root)
    try {
      const first = node.querySelector('a')
      first.focus()
      previewKey(first)
      await waitFor(() => node.textContent.includes('Loading preview'))
      const help = node.querySelector('[role=button]')
      help.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
      await waitFor(() => node.textContent.includes('Details'))
      expect(resolve.mock.calls[0][1].aborted).toBe(true)
      expect(node.querySelectorAll('[data-popup]')).toHaveLength(1)
      document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
      await waitFor(() => !node.querySelector('[data-popup]'))
    } finally {
      root.remove()
    }
  })

  test('keyboard focus can enter a preview, activate its action and return on Escape', async () => {
    const action = mock()
    const { root } = await render(
      <Help
        resolve={() => ({ actions: <Button onActivate={action}>Try it</Button>, content: 'Example', title: 'Guide' })}
        to="/guide"
      />,
    )
    document.body.append(root)
    try {
      const trigger = root.querySelector<HTMLElement>('[role=button]')
      trigger.focus()
      await Simulate.pressKey(trigger, Keyboard.Space)
      await waitFor(() => root.querySelector('button') !== null)
      const control = root.querySelector('button')
      control.focus()
      await Simulate.pressKey(control, Keyboard.Enter)
      expect(action).toHaveBeenCalledTimes(1)
      expect(root.querySelector('[data-popup] a')?.getAttribute('target')).toBe('_blank')
      await Simulate.pressKey(control, Keyboard.Escape)
      await waitFor(() => !root.querySelector('[data-popup]'))
      expect(document.activeElement).toBe(trigger)
    } finally {
      root.remove()
    }
  })
})
