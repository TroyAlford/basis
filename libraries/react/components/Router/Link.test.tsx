import { describe, expect, mock, spyOn, test } from 'bun:test'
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

  test('leaves unowned same-origin resources and external destinations to the browser', async () => {
    const { node, unmount } = await render(
      <Router url="/">
        <Router.Route template="/">
          <div>
            <Link to="/api/schema.json">Schema</Link>
            <Link to="https://example.org/">External</Link>
          </div>
        </Router.Route>
      </Router>,
    )
    for (const link of node.querySelectorAll('a')) {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true })
      link.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(false)
    }
    unmount()
  })

  test('allows navigation when not active', async () => {
    const { root, unmount } = await render(
      <Router url="/">
        <Router.Route template="/"><Link to="/new/path">Navigate</Link></Router.Route>
        <Router.Route template="/new/path"><div>Destination</div></Router.Route>
      </Router>,
    )
    const link = root.querySelector('a')

    link.click()
    await waitFor(() => window.location.pathname === '/new/path')

    // Should now be at the new location
    expect(window.location.pathname).toBe('/new/path')
    unmount()
  })

  test('active styling does not suppress navigation or clearing the query and fragment', async () => {
    window.history.replaceState({}, '', '/current?draft=1#section')
    const { root, unmount } = await render(
      <Router url="/current?draft=1#section">
        <Router.Route template="/current">
          <div><Link active to="/current">Clear</Link><Link active to="/other">Other</Link></div>
        </Router.Route>
        <Router.Route template="/other"><div>Other route</div></Router.Route>
      </Router>,
    )
    root.querySelector<HTMLAnchorElement>('a[href="/current"]').click()
    await waitFor(() => window.location.search === '' && window.location.hash === '')
    root.querySelector<HTMLAnchorElement>('a[href="/other"]').click()
    await waitFor(() => window.location.pathname === '/other')
    unmount()
  })

  test('honors a consumer canceling link navigation', async () => {
    const onClick = mock((event: React.MouseEvent) => event.preventDefault())
    const { root, unmount } = await render(
      <Router url="/">
        <Router.Route template="/"><Link to="/other" onClick={onClick}>Other</Link></Router.Route>
        <Router.Route template="/other"><div>Other route</div></Router.Route>
      </Router>,
    )
    root.querySelector('a').click()
    expect(onClick).toHaveBeenCalledTimes(1)
    expect(window.location.pathname).toBe('/')
    unmount()
  })

  test('awaits Router.navigate when activating', async () => {
    const { root, unmount } = await render(
      <Router url="/">
        <Router.Route template="/"><Link to="/delayed">Go</Link></Router.Route>
        <Router.Route template="/delayed"><div>Destination</div></Router.Route>
      </Router>,
    )
    const link = root.querySelector('a')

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
      link.click()

      expect(navigateFinished).toBe(false)
      release()
      await Promise.resolve()
      await Promise.resolve()
      expect(navigateFinished).toBe(true)
      expect(navigateSpy).toHaveBeenCalledWith('/delayed')
    } finally {
      navigateSpy.mockRestore()
      unmount()
    }
  })
})
