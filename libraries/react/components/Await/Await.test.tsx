import { describe, expect, spyOn, test } from 'bun:test'
import * as React from 'react'
import { render } from '../../testing/render'
import { waitFor } from '../../testing/waitFor'
import { Await } from './Await'

describe('Await', () => {
  describe('rendering', () => {
    test('renders fallback initially', async () => {
      const { promise } = Promise.withResolvers<React.ReactNode>()
      const { node } = await render(
        <Await fallback={<div>Loading...</div>}>
          {promise}
        </Await>,
      )
      expect(node.textContent).toBe('Loading...')
    })

    test('renders resolved content after promise resolves', async () => {
      const promise = Promise.resolve(<div>Content loaded!</div>)
      const { root } = await render(
        <Await fallback={<div>Loading...</div>}>
          {promise}
        </Await>,
      )

      await promise
      await waitFor(() => root.textContent === 'Content loaded!')
      expect(root.textContent).toBe('Content loaded!')
    })

    test('renders fallback with complex content', async () => {
      const { promise } = Promise.withResolvers<React.ReactNode>()
      const { node } = await render(
        <Await fallback={<div><span>Loading</span> <strong>content</strong></div>}>
          {promise}
        </Await>,
      )

      expect(node.querySelector('span')).toBeTruthy()
      expect(node.querySelector('strong')).toBeTruthy()
      expect(node.textContent).toBe('Loading content')
    })
  })

  describe('promise handling', () => {
    test('handles immediate promise resolution', async () => {
      const promise = Promise.resolve(<div>Immediate</div>)
      const { root } = await render(
        <Await fallback={<div>Loading...</div>}>
          {promise}
        </Await>,
      )

      await promise
      await waitFor(() => root.textContent === 'Immediate')
      expect(root.textContent).toBe('Immediate')
    })

    test('handles delayed promise resolution', async () => {
      let resolveDelayed!: (value: React.ReactNode) => void
      const promise = new Promise<React.ReactNode>(resolve => {
        resolveDelayed = resolve
      })

      const { root } = await render(
        <Await fallback={<div>Loading...</div>}>
          {promise}
        </Await>,
      )

      expect(root.textContent).toBe('Loading...')

      resolveDelayed(<div>Delayed</div>)
      await promise
      await waitFor(() => root.textContent === 'Delayed')
      expect(root.textContent).toBe('Delayed')
    })
  })

  describe('fallback behavior', () => {
    test('renders fallback while promise is pending', async () => {
      const promise = new Promise<React.ReactNode>(() => {
        // Never resolve
      })

      const { node } = await render(
        <Await fallback={<div>Custom fallback</div>}>
          {promise}
        </Await>,
      )

      expect(node.textContent).toBe('Custom fallback')
    })

    test('renders fallback with custom component', async () => {
      const CustomFallback = () => <div>Custom component fallback</div>
      const { promise } = Promise.withResolvers<React.ReactNode>()

      const { node } = await render(
        <Await fallback={<CustomFallback />}>
          {promise}
        </Await>,
      )

      expect(node.textContent).toBe('Custom component fallback')
    })

    test('renders fallback with props', async () => {
      const CustomFallback = ({ message }: { message: string }) => (
        <div>Fallback: {message}</div>
      )

      const { promise } = Promise.withResolvers<React.ReactNode>()
      const { node } = await render(
        <Await fallback={<CustomFallback message="Loading data" />}>
          {promise}
        </Await>,
      )

      expect(node.textContent).toBe('Fallback: Loading data')
    })
  })

  describe('promise identity updates', () => {
    test('re-resolves when children promise reference changes', async () => {
      const first = Promise.resolve(<div>First</div>)
      const second = Promise.resolve(<div>Second</div>)
      const { root, update } = await render(
        <Await fallback={<div>Loading</div>}>
          {first}
        </Await>,
      )

      await first
      await waitFor(() => root.textContent === 'First')
      expect(root.textContent).toBe('First')

      await update(
        <Await fallback={<div>Loading</div>}>
          {second}
        </Await>,
      )
      await second
      await waitFor(() => root.textContent === 'Second')
      expect(root.textContent).toBe('Second')
    })

    test('does not apply stale resolution after children switches to a new promise', async () => {
      let finishFirst!: (value: React.ReactNode) => void
      const first = new Promise<React.ReactNode>(resolve => {
        finishFirst = resolve
      })
      const second = Promise.resolve(<div>Second</div>)

      const { instance, root, update } = await render<Await>(
        <Await fallback={<div>Loading</div>}>
          {first}
        </Await>,
      )
      expect(root.textContent).toBe('Loading')

      await update(
        <Await fallback={<div>Loading</div>}>
          {second}
        </Await>,
      )
      await second
      await waitFor(() => root.textContent === 'Second')
      expect(root.textContent).toBe('Second')

      // A stale continuation must not enqueue an update, even before React commits it.
      const setState = spyOn(instance, 'setState')
      try {
        finishFirst(<div>Stale</div>)
        await first
        expect(setState).not.toHaveBeenCalled()
        expect(root.textContent).toBe('Second')
      } finally {
        setState.mockRestore()
      }
    })
  })

  describe('debugging', () => {
    test('debug: check if component updates after promise resolves', async () => {
      const { promise, resolve } = Promise.withResolvers<React.ReactNode>()
      const { instance, root } = await render<Await>(
        <Await fallback={<div>Loading...</div>}>
          {promise}
        </Await>,
      )

      // Check initial state
      expect(instance.state.loaded).toBe(false)
      expect(root.textContent).toBe('Loading...')

      // Wait for promise to resolve
      resolve(<div>Debug content</div>)
      await promise
      await waitFor(() => root.textContent === 'Debug content')

      // Check if state was updated
      expect(instance.state.loaded).toBe(true)
      expect(instance.state.children).toBeTruthy()

      // Check if DOM was updated
      expect(root.textContent).toBe('Debug content')
    })
  })
})
