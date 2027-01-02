import { describe, expect, test } from 'bun:test'
import { render } from '../../testing/render'
import { Dialogs } from './Dialogs'

describe('Dialogs viewport', () => {
  test('publishes visual viewport geometry without remounting and unsubscribes on unmount', async () => {
    const previous = Object.getOwnPropertyDescriptor(window, 'visualViewport')
    const viewport = Object.assign(new EventTarget(), { height: 740, offsetLeft: 0, offsetTop: 0, width: 390 })
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport })
    try {
      const rendered = await render(<Dialogs />)
      const { node } = rendered
      expect(node.style.getPropertyValue('--basis-dialog-viewport-width')).toBe('390px')
      expect(node.style.getPropertyValue('--basis-dialog-viewport-height')).toBe('740px')
      viewport.height = 330
      viewport.offsetTop = 120
      viewport.dispatchEvent(new Event('resize'))
      viewport.dispatchEvent(new Event('scroll'))
      await new Promise(resolve => requestAnimationFrame(resolve))
      expect(node.style.getPropertyValue('--basis-dialog-viewport-height')).toBe('330px')
      expect(node.style.getPropertyValue('--basis-dialog-viewport-top')).toBe('120px')
      rendered.unmount()
      await new Promise(resolve => setImmediate(resolve))
      viewport.height = 740
      viewport.dispatchEvent(new Event('resize'))
      await new Promise(resolve => requestAnimationFrame(resolve))
      expect(node.style.getPropertyValue('--basis-dialog-viewport-height')).toBe('330px')
    } finally {
      if (previous) Object.defineProperty(window, 'visualViewport', previous)
      else Reflect.deleteProperty(window, 'visualViewport')
    }
  })
})
