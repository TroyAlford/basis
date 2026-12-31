import { describe, expect, spyOn, test } from 'bun:test'
import * as React from 'react'
import { NavigateEvent } from '../../events/NavigateEvent'
import { render } from '../../testing/render'
import { waitFor } from '../../testing/waitFor'
import { Link } from './Link'
import { Router } from './Router'

describe('Link', () => {

  test('renders an anchor tag with the correct href', async () => {
    const { node } = await render<Link>(
      <Link to="/some/path">Click me</Link>,
    )
    expect(node.tagName).toBe('A')
    expect(node.getAttribute('href')).toBe('/some/path')
    expect(node.textContent).toBe('Click me')
  })

  test('preserves native navigation for modified clicks and new tabs even on an active link', async () => {
    const { node, update } = await render(<Link active to="/current">Current</Link>)
    for (const options of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { button: 1 }]) {
      const event = new MouseEvent('click', { ...options, bubbles: true, cancelable: true })
      node.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(false)
    }
    await update(<Link active target="_blank" to="/current">Current</Link>)
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    node.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
  })

  test('updates active state when location changes', async () => {
    const { node } = await render<Link>(
      <Link to="/current">Current</Link>,
    )

    // Initially not active since we're at '/'
    expect(node.getAttribute('data-active')).toBe('false')

    // Change location to match link target
    window.location.pathname = '/current'
    const navigateEvent = new NavigateEvent('/current')
    window.dispatchEvent(navigateEvent)

    // Wait for the navigation event to be processed under scheduler load.
    await waitFor(() => node.getAttribute('data-active') === 'true')

    // Should now be active
    expect(node.getAttribute('data-active')).toBe('true')
  })

  test('prevents navigation when already active', async () => {
    window.location.pathname = '/current'

    const { instance } = await render<Link>(
      <Link to="/current">Current</Link>,
    )

    const event = new MouseEvent('click')
    await instance.handleClick(event as unknown as React.MouseEvent<HTMLAnchorElement, MouseEvent>)

    // Should still be at the same location since navigation was prevented
    expect(window.location.pathname).toBe('/current')
  })

  test('allows navigation when not active', async () => {
    const { instance } = await render<Link>(
      <Link to="/new/path">Navigate</Link>,
    )

    const event = new MouseEvent('click')
    instance.handleClick(event as unknown as React.MouseEvent<HTMLAnchorElement, MouseEvent>)
    await new Promise<void>(resolve => setImmediate(resolve))

    // Should now be at the new location
    expect(window.location.pathname).toBe('/new/path')
  })

  test('awaits Router.navigate when activating', async () => {
    const { instance } = await render<Link>(
      <Link to="/delayed">Go</Link>,
    )

    let navigateFinished = false
    let release!: () => void
    const navigateSpy = spyOn(Router, 'navigate').mockImplementation(async url => {
      await new Promise<void>(resolve => { release = resolve })
      navigateFinished = true
      window.history.pushState({}, '', url)
      window.dispatchEvent(new NavigateEvent(url))
      return true
    })

    try {
      const event = new MouseEvent('click')
      instance.handleClick(event as unknown as React.MouseEvent<HTMLAnchorElement, MouseEvent>)

      expect(navigateFinished).toBe(false)
      release()
      await Promise.resolve()
      await Promise.resolve()
      expect(navigateFinished).toBe(true)
      expect(navigateSpy).toHaveBeenCalledWith('/delayed')
    } finally {
      navigateSpy.mockRestore()
    }
  })
})
