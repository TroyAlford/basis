import { describe, expect, mock, test } from 'bun:test'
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

class Wiki extends ApplicationBase {
  protected get routes() {
    return { '/guide': { component: Guide } }
  }

  protected resolvePreview(to: string, signal: AbortSignal) {
    if (to === '/wiki/hero') return Promise.resolve({ content: 'Wiki entry', title: 'Hero' })
    return super.resolvePreview(to, signal)
  }

  protected layout(content: ReactNode) {
    return (
      <main>
        <Link to="/wiki/hero">Hero</Link>
        <Help to="/guide#saving" />
        <Link to="/guide#missing">Missing</Link>
        {content}
      </main>
    )
  }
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
    await waitFor(() => node.querySelector('.preview') !== null)
    expect(node.querySelectorAll('.preview')).toHaveLength(1)
    expect(node.querySelector('a[href="/guide#missing"]')?.parentElement).toBe(node)
    expect(node.querySelector('a[href="/other"]')?.parentElement).toBe(node)
  })

  test('a standalone Router discovers a routed page without mounting its component', async () => {
    const { node } = await render(
      <Router url="/">
        <Router.Route template="/"><Link to="/guide">Read</Link></Router.Route>
        <Router.Route template="/guide"><Guide /></Router.Route>
      </Router>,
    )
    const link = node.querySelector('a')
    link.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    await waitFor(() => node.textContent.includes('Introduction'))
    expect(node.querySelector('[data-popup] strong')?.textContent).toBe('Guide')
  })

  test('application overrides can delegate to the routed section and skip unknown anchors', async () => {
    const { node, update } = await render(<Wiki url="/" />)
    const [hero, missing] = node.querySelectorAll('a')
    hero.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    await waitFor(() => node.textContent.includes('Wiki entry'))
    hero.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    const help = node.querySelector<HTMLButtonElement>('button[aria-label=Help]')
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
    const { node, update } = await render(<Link preview={resolve} to="/old">Old</Link>)
    const link = node.querySelector('a')
    link.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    await waitFor(() => node.textContent.includes('Loading preview'))
    await update(<Link preview={resolve} to="/new">New</Link>)
    await waitFor(() => !node.querySelector('[data-popup]'))
    link.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    await update()
    await waitFor(() => !node.querySelector('[data-popup]'))
    pending.resolve({ content: 'Stale', title: 'Old' })
    await update()
    expect(node.textContent).not.toContain('Stale')
    expect(node.querySelector('[data-popup]')).toBeNull()
    expect(link.getAttribute('href')).toBe('/new')
  })

  test('a touch press opens local help and a second press closes it', async () => {
    const { node } = await render(<Help label="Editing"><em>Keep your draft</em></Help>)
    const button = node.querySelector('button')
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

  test('a touch preview leaves the link intact and dismisses on an outside press', async () => {
    const resolve = mock(() => ({ content: 'Details', title: 'Guide' }))
    const { node, root } = await render(<Link preview={resolve} to="/guide">Guide</Link>)
    document.body.append(root)
    try {
      const link = node.querySelector('a')
      const button = node.querySelector('button')
      expect(link.getAttribute('href')).toBe('/guide')
      expect(link.getAttribute('aria-expanded')).toBe('false')
      button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }))
      button.click()
      await waitFor(() => node.textContent.includes('Details'))
      expect(link.getAttribute('aria-expanded')).toBe('true')
      document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }))
      await waitFor(() => link.getAttribute('aria-expanded') === 'false')
      expect(node.querySelector('[data-popup]')).toBeNull()
      expect(resolve).toHaveBeenCalledTimes(1)
    } finally {
      root.remove()
    }
  })

  test('keyboard focus can enter a preview, activate its action and return on Escape', async () => {
    const action = mock()
    const { node, root } = await render(
      <Help
        resolve={() => ({ actions: <Button onActivate={action}>Try it</Button>, content: 'Example', title: 'Guide' })}
        to="/guide"
      />,
    )
    document.body.append(root)
    try {
      const trigger = node.querySelector('button')
      trigger.focus()
      await waitFor(() => node.querySelectorAll('button').length === 2)
      const control = node.querySelectorAll('button')[1]
      control.focus()
      await Simulate.pressKey(control, Keyboard.Enter)
      expect(action).toHaveBeenCalledTimes(1)
      expect(node.querySelector('a')?.target).toBe('_blank')
      await Simulate.pressKey(control, Keyboard.Escape)
      await waitFor(() => !node.querySelector('[data-popup]'))
      expect(document.activeElement).toBe(trigger)
    } finally {
      root.remove()
    }
  })
})
