import { describe, expect, mock, test } from 'bun:test'
import { render } from '../../testing/render'
import { Simulate } from '../../testing/Simulate'
import { waitFor } from '../../testing/waitFor'
import { Keyboard } from '../../types/Keyboard'
import { Button } from '../Button/Button'
import { Link } from '../Router/Link'
import { Help } from './Help'
import type { LinkPreview, PreviewResolver } from './Preview'
import { PreviewContext } from './Preview'

describe('Link previews', () => {
  test('only resolves the hovered link and cancels abandoned work on exit and unmount', async () => {
    const pending = Promise.withResolvers<LinkPreview>()
    const resolve = mock<PreviewResolver>(() => pending.promise)
    const { node, root, unmount } = await render(
      <PreviewContext.Provider value={resolve}>
        <div>
          <Link preview to="/first">First</Link>
          <Link preview to="/second">Second</Link>
        </div>
      </PreviewContext.Provider>,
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
    const resolve: PreviewResolver = href => (href === '/old' ? pending.promise : Promise.reject(new Error('Offline')))
    const { node, update } = await render(<Link preview={resolve} to="/old">Old</Link>)
    const link = node.querySelector('a')
    link.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    await waitFor(() => node.textContent.includes('Loading preview'))
    await update(<Link preview={resolve} to="/new">New</Link>)
    await waitFor(() => !node.querySelector('[data-popup]'))
    link.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    await waitFor(() => node.textContent.includes('Preview unavailable'))
    pending.resolve({ content: 'Stale', title: 'Old' })
    await update()
    expect(node.textContent).not.toContain('Stale')
    expect(node.querySelector('[data-popup] a')?.getAttribute('href')).toBe('/new')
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
        href="/guide"
        resolve={() => ({ actions: <Button onActivate={action}>Try it</Button>, content: 'Example', title: 'Guide' })}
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
