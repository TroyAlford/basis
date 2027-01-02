import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Content } from '../components/Component/Component'
import { Component } from '../components/Component/Component'
import { ResponsiveContainer } from '../components/ResponsiveContainer/ResponsiveContainer'
import { render } from '../testing/render'
import { waitFor } from '../testing/waitFor'
import type { Mixin } from '../types/Mixin'
import { observeResize } from '../utilities/resizeObserver'
import type { IResponsive, ResponsiveContent, ResponsiveSize } from './Responsive'
import { Breakpoint, Responsive } from './Responsive'

const originalResizeObserver = globalThis.ResizeObserver
const instances: MockResizeObserver[] = []

class MockResizeObserver {
  observed = new Set<Element>()
  disconnected = false

  constructor(readonly callback: ResizeObserverCallback) {
    instances.push(this)
  }

  observe(element: Element): void { this.observed.add(element) }
  unobserve(element: Element): void { this.observed.delete(element) }
  disconnect(): void {
    this.observed.clear()
    this.disconnected = true
  }

  /**
   * Deliver a native resize notification for the supplied target.
   * @param element - Observed target.
   * @param width - New client width.
   * @param height - New client height.
   */
  resize(element: Element, width: number, height = 100): void {
    Object.defineProperties(element, {
      offsetHeight: { configurable: true, value: height },
      offsetWidth: { configurable: true, value: width },
    })
    this.callback([{ target: element } as ResizeObserverEntry], this as unknown as ResizeObserver)
  }
}

beforeEach(() => {
  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver
})

afterEach(() => {
  globalThis.ResizeObserver = originalResizeObserver
  instances.length = 0
})

describe('Responsive', () => {
  test('shared observer subscriptions dispose independently and idempotently', () => {
    const element = document.createElement('div')
    const callback = mock()
    const one = observeResize(element, callback)
    const two = observeResize(element, callback)
    const observer = instances[0]
    observer.resize(element, 500)
    expect(callback).toHaveBeenCalledTimes(2)
    one()
    one()
    observer.resize(element, 600)
    expect(callback).toHaveBeenCalledTimes(3)
    two()
    expect(observer.disconnected).toBe(true)
    const three = observeResize(element, callback)
    one()
    two()
    instances[1].resize(element, 700)
    expect(callback).toHaveBeenCalledTimes(4)
    three()
    expect(instances[1].disconnected).toBe(true)
  })

  test('renders Wide on the server and measures an existing root before any resize event', async () => {
    const onResize = mock<(size: ResponsiveSize) => void>()
    const content = ({ breakpoint }: ResponsiveContent) => <p>{breakpoint}</p>
    expect(renderToStaticMarkup(<ResponsiveContainer onResize={onResize}>{content}</ResponsiveContainer>))
      .toContain('<p>wide</p>')
    expect(onResize).not.toHaveBeenCalled()
    expect(instances).toHaveLength(0)

    class Measured extends ResponsiveContainer {
      componentDidMount(): void {
        Object.defineProperties(this.rootNode, {
          offsetHeight: { configurable: true, value: 200 },
          offsetWidth: { configurable: true, value: 650 },
        })
        super.componentDidMount()
      }
    }

    const { node, unmount } = await render(<Measured onResize={onResize}>{content}</Measured>)
    try {
      expect(node.getAttribute('data-breakpoint')).toBe(Breakpoint.Narrow)
      await waitFor(() => node.textContent === 'narrow')
      expect(onResize.mock.calls).toEqual([[{ breakpoint: Breakpoint.Narrow, height: 200, width: 650 }]])
    } finally {
      unmount()
      await waitFor(() => instances[0].disconnected)
    }
  })

  test('defers resize-driven layout mutation outside the observer delivery', async () => {
    const { node, unmount } = await render(<ResponsiveContainer>Content</ResponsiveContainer>)
    try {
      instances[0].resize(node, 900)
      expect(node.getAttribute('data-breakpoint')).toBe(Breakpoint.Mobile)
      await waitFor(() => node.getAttribute('data-breakpoint') === Breakpoint.Wide)
    } finally {
      unmount()
      await waitFor(() => instances[0].disconnected)
    }
  })

  test('measures initially and updates CSS without rerendering static children', async () => {
    const renders = mock()
    const resized = mock<(size: ResponsiveSize) => void>()
    class Panel extends Component<IResponsive> {
      static get mixins() { return super.mixins.add(Responsive) }
      content(children: React.ReactNode): React.ReactNode {
        renders()
        return children
      }
    }

    const { node, unmount } = await render(<Panel onResize={resized}><p>Stable content</p></Panel>)
    try {
      const root = node as HTMLElement
      const initial = { breakpoint: Breakpoint.Mobile, height: root.offsetHeight, width: root.offsetWidth }
      expect(resized.mock.calls).toEqual([[initial]])
      expect(node.getAttribute('data-breakpoint')).toBe(Breakpoint.Mobile)
      const content = node.querySelector('p')
      const observer = instances[0]
      observer.resize(node, 575)
      await waitFor(() => resized.mock.calls.at(-1)?.[0].width === 575)
      expect(node.getAttribute('data-breakpoint')).toBe(Breakpoint.Mobile)
      observer.resize(node, 576)
      await waitFor(() => resized.mock.calls.at(-1)?.[0].width === 576)
      expect(node.getAttribute('data-breakpoint')).toBe(Breakpoint.Narrow)
      observer.resize(node, 816)
      await waitFor(() => resized.mock.calls.at(-1)?.[0].width === 816)
      expect(node.getAttribute('data-breakpoint')).toBe(Breakpoint.Narrow)
      observer.resize(node, 817)
      await waitFor(() => resized.mock.calls.at(-1)?.[0].width === 817)
      expect(node.getAttribute('data-breakpoint')).toBe(Breakpoint.Wide)
      observer.resize(node, 817, 150)
      await waitFor(() => resized.mock.calls.at(-1)?.[0].height === 150)
      observer.resize(node, 817, 150)
      expect(resized.mock.calls).toEqual([
        [initial],
        [{ breakpoint: Breakpoint.Mobile, height: 100, width: 575 }],
        [{ breakpoint: Breakpoint.Narrow, height: 100, width: 576 }],
        [{ breakpoint: Breakpoint.Narrow, height: 100, width: 816 }],
        [{ breakpoint: Breakpoint.Wide, height: 100, width: 817 }],
        [{ breakpoint: Breakpoint.Wide, height: 150, width: 817 }],
      ])
      expect(node.querySelector('p')).toBe(content)
      expect(renders).toHaveBeenCalledTimes(1)
    } finally {
      unmount()
      await waitFor(() => instances[0].disconnected)
    }
    expect(node.hasAttribute('data-breakpoint')).toBe(false)
  })

  test('rerenders functional children only on breakpoint transitions and merges mixin context', async () => {
    interface Context extends ResponsiveContent {
      density: string,
    }
    const Density: Mixin = {
      contentContext: () => ({ density: 'compact' }),
      defaultProps: {},
    }
    class Panel extends Component<IResponsive<Context>> {
      static get mixins() { return super.mixins.add(Responsive).add(Density) }
    }
    const content = mock(({ breakpoint, density }: Context) => <p>{breakpoint}:{density}</p>)
    const { node, unmount } = await render(<Panel>{content}</Panel>)
    try {
      await waitFor(() => node.textContent === 'mobile:compact')
      expect(content.mock.calls.at(-1)).toEqual([{ breakpoint: Breakpoint.Mobile, density: 'compact' }])
      const observer = instances[0]
      const count = content.mock.calls.length
      observer.resize(node, 320)
      observer.resize(node, 500)
      expect(content).toHaveBeenCalledTimes(count)
      observer.resize(node, 600)
      await waitFor(() => node.textContent === 'narrow:compact')
      expect(content).toHaveBeenCalledTimes(count + 1)
      observer.resize(node, 700)
      expect(content).toHaveBeenCalledTimes(count + 1)
      observer.resize(node, 900)
      await waitFor(() => node.textContent === 'wide:compact')
      expect(content).toHaveBeenCalledTimes(count + 2)
    } finally {
      unmount()
      await waitFor(() => instances[0].disconnected)
    }
  })

  test('uses a single observer for independent nested containers and releases both', async () => {
    const { node, unmount } = await render(
      <ResponsiveContainer>
        <ResponsiveContainer className="inner">
          <span>Inside</span>
        </ResponsiveContainer>
      </ResponsiveContainer>,
    )
    const inner = node.querySelector('.inner')
    try {
      expect(instances).toHaveLength(1)
      const observer = instances[0]
      expect(observer.observed).toEqual(new Set([node, inner]))
      observer.resize(node, 1000)
      observer.resize(inner, 400)
      await waitFor(() => node.getAttribute('data-breakpoint') === Breakpoint.Wide)
      expect(node.getAttribute('data-breakpoint')).toBe(Breakpoint.Wide)
      expect(inner.getAttribute('data-breakpoint')).toBe(Breakpoint.Mobile)
      observer.resize(inner, 700)
      await waitFor(() => inner.getAttribute('data-breakpoint') === Breakpoint.Narrow)
      expect(node.getAttribute('data-breakpoint')).toBe(Breakpoint.Wide)
      expect(inner.getAttribute('data-breakpoint')).toBe(Breakpoint.Narrow)
    } finally {
      unmount()
      await waitFor(() => instances[0].disconnected)
    }
    expect(instances[0].observed.size).toBe(0)
    expect(inner.hasAttribute('data-breakpoint')).toBe(false)
  })

  test('reclassifies with new limits without needing a resize event', async () => {
    const content = ({ breakpoint }: ResponsiveContent): React.ReactNode => breakpoint
    const resized = mock()
    const { node, unmount, update } = await render(
      <ResponsiveContainer onResize={resized}>{content}</ResponsiveContainer>,
    )
    try {
      instances[0].resize(node, 500)
      await waitFor(() => resized.mock.calls.at(-1)?.[0].width === 500)
      await update(
        <ResponsiveContainer breakpoints={{ mobile: 400, narrow: 450 }} onResize={resized}>
          {content}
        </ResponsiveContainer>,
      )
      await waitFor(() => node.textContent === 'wide')
      expect(node.getAttribute('data-breakpoint')).toBe(Breakpoint.Wide)
      expect(resized.mock.calls.at(-1)).toEqual([{ breakpoint: Breakpoint.Wide, height: 100, width: 500 }])
      expect(instances).toHaveLength(1)
    } finally {
      unmount()
      await waitFor(() => instances[0].disconnected)
    }
  })

  test('rebinds when a component root changes and cleans up the previous element', async () => {
    interface Props extends IResponsive {
      as?: 'div' | 'section',
    }
    class Panel extends Component<Props> {
      static get mixins() { return super.mixins.add(Responsive) }
      get tag() { return this.props.as ?? 'div' }
    }
    const { node, root, unmount, update } = await render(<Panel>content</Panel>)
    try {
      instances[0].resize(node, 900)
      await waitFor(() => node.getAttribute('data-breakpoint') === Breakpoint.Wide)
      expect(node.getAttribute('data-breakpoint')).toBe(Breakpoint.Wide)
      await update(<Panel as="section">content</Panel>)
      const replacement = root.querySelector('section')
      expect(replacement.getAttribute('data-breakpoint')).toBe(Breakpoint.Mobile)
      expect(node.hasAttribute('data-breakpoint')).toBe(false)
      expect(instances.at(-1).observed).toEqual(new Set([replacement]))
      expect(instances[0].disconnected).toBe(true)
      instances[0].resize(node, 400)
      expect(node.hasAttribute('data-breakpoint')).toBe(false)
    } finally {
      unmount()
      await waitFor(() => instances.at(-1).disconnected)
    }
  })
})

describe('Component render props', () => {
  test('ordinary JSX and render functions preserve existing content transformations', async () => {
    interface Props {
      children?: Content<{ color: string }>,
    }
    const Color: Mixin = {
      contentContext: () => ({ color: 'blue' }),
      defaultProps: {},
    }
    class Panel extends Component<Props> {
      static get mixins() { return super.mixins.add(Color) }
      content(children: React.ReactNode) {
        return <main>{super.content(children)}</main>
      }
    }
    const { node, unmount, update } = await render(<Panel><p>Static</p></Panel>)
    try {
      expect(node.querySelector('main p')?.textContent).toBe('Static')
      await update(<Panel>{({ color }) => <p>{color}</p>}</Panel>)
      expect(node.querySelector('main p')?.textContent).toBe('blue')
    } finally {
      unmount()
    }
  })
})
