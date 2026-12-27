import { afterEach, describe, expect, mock, test } from 'bun:test'
import * as React from 'react'
import { render } from '../../testing/render'
import { Simulate } from '../../testing/Simulate'
import { Button } from '../Button/Button'
import { DropdownMenu } from '../DropdownMenu/DropdownMenu'
import { TextEditor } from '../TextEditor/TextEditor'
import { Toolbar } from './Toolbar'

const flush = (): Promise<void> => new Promise(resolve => setImmediate(resolve))

const originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect

/**
 * Install deterministic layout rectangles for Toolbar measurements.
 * @param widths - Width lookup by element.
 */
function mockLayout(widths: (element: HTMLElement) => number): void {
  HTMLElement.prototype.getBoundingClientRect = function getBoundingClientRect() {
    const width = widths(this)
    return {
      bottom: 0,
      height: 24,
      left: 0,
      right: width,
      toJSON: () => ({}),
      top: 0,
      width,
      x: 0,
      y: 0,
    } as DOMRect
  }
}

afterEach(() => {
  HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect
})

describe('Toolbar', () => {
  describe('composition', () => {
    test('renders a toolbar role with grouped constructs and dividers', async () => {
      const { node } = await render(
        <Toolbar aria-label="Formatting">
          <Toolbar.Group aria-label="History">
            <Button>Undo</Button>
            <Button>Redo</Button>
          </Toolbar.Group>
          <Toolbar.Divider />
          <DropdownMenu trigger="More">
            <DropdownMenu.Item>Clear</DropdownMenu.Item>
          </DropdownMenu>
        </Toolbar>,
      )

      expect(node).toHaveClass('toolbar', 'component')
      expect(node).toHaveAttribute('role', 'toolbar')
      expect(node).toHaveAttribute('aria-label', 'Formatting')
      expect(node).toHaveAttribute('aria-orientation', 'horizontal')
      expect(node).toHaveAttribute('data-overflow', 'truncate')

      const group = node.querySelector('.group')
      expect(group).toHaveAttribute('role', 'group')
      expect(group).toHaveAttribute('aria-label', 'History')
      expect(group?.querySelectorAll('button')).toHaveLength(2)

      const divider = node.querySelector('[role="separator"]')
      expect(divider?.tagName).toBe('HR')
      expect(divider).toHaveAttribute('role', 'separator')
      expect(divider).toHaveAttribute('aria-orientation', 'vertical')

      expect(node.querySelector('.dropdown-menu')).not.toBeNull()
    })

    test('renders all constructs without an overflow trigger when they fit', async () => {
      mockLayout(element => (
        element.classList.contains('toolbar') ? 400
          : element.classList.contains('item') ? 40
            : 0
      ))

      const { node } = await render(
        <Toolbar>
          <Button>One</Button>
          <Button>Two</Button>
        </Toolbar>,
      )
      await flush()

      expect(node.querySelector('.overflow')).toBeNull()
      expect(node.querySelectorAll('.track > .item')).toHaveLength(2)
    })

    test('flattens fragments so mapped buttons overflow individually', async () => {
      const { node } = await render(
        <Toolbar>
          <>
            <Button>One</Button>
            <Button>Two</Button>
          </>
        </Toolbar>,
      )

      expect(node.querySelectorAll('.track > .item')).toHaveLength(2)
    })
  })

  describe('overflow', () => {
    test('moves constructs that do not fit into the overflow flyout', async () => {
      mockLayout(element => {
        if (element.classList.contains('toolbar')) return 100
        if (element.classList.contains('item')) return 40
        if (element.getAttribute('aria-haspopup') === 'menu') return 32
        return 0
      })

      const onActivate = mock()
      const { node, update } = await render(
        <Toolbar>
          <Button>One</Button>
          <Button>Two</Button>
          <Button onActivate={onActivate}>Three</Button>
        </Toolbar>,
      )
      await flush()
      await update(
        <Toolbar>
          <Button>One</Button>
          <Button>Two</Button>
          <Button onActivate={onActivate}>Three</Button>
        </Toolbar>,
      )
      await flush()

      const visible = Array.from(node.querySelectorAll('.track > .item'))
      expect(visible).toHaveLength(1)
      expect(visible[0].textContent).toContain('One')

      const trigger = node.querySelector<HTMLButtonElement>('.overflow > .button.component')
      expect(trigger).not.toBeNull()
      expect(trigger).toHaveAttribute('aria-label', 'More actions')
      expect(trigger).toHaveAttribute('aria-haspopup', 'menu')
      expect(trigger).toHaveAttribute('aria-expanded', 'false')

      trigger?.click()
      await flush()

      expect(trigger).toHaveAttribute('aria-expanded', 'true')
      const flyout = node.querySelector('.overflow > [role="menu"]')
      expect(flyout).not.toBeNull()
      expect(flyout).toHaveAttribute('role', 'menu')
      expect(flyout?.querySelectorAll(':scope > .item')).toHaveLength(2)
      expect(flyout?.textContent).toContain('Two')
      expect(flyout?.textContent).toContain('Three')

      const overflowButton = Array.from(flyout?.querySelectorAll('button') ?? [])
        .find(button => button.textContent?.includes('Three'))
      overflowButton?.click()
      await flush()

      expect(onActivate).toHaveBeenCalledTimes(1)
      expect(node.querySelector('.overflow > [role="menu"]')).toBeNull()
    })

    test('preserves an uncontrolled editor when it moves into overflow', async () => {
      let width = 160
      mockLayout(element => {
        if (element.classList.contains('toolbar')) return width
        if (element.classList.contains('item')) return 40
        if (element.getAttribute('aria-haspopup') === 'menu') return 32
        return 0
      })
      const children = <><Button>One</Button><TextEditor initialValue="Original" /></>
      const { node, root, update } = await render(<Toolbar>{children}</Toolbar>)
      document.body.appendChild(root)
      await flush()
      const input = node.querySelector('input') as HTMLInputElement
      input.focus()
      await update(<Toolbar className="wide">{children}</Toolbar>)
      await flush()
      expect(document.activeElement).toBe(input)
      await Simulate.change(input, 'Edited')
      await flush()
      expect(input.value).toBe('Edited')
      width = 76
      await update(<Toolbar className="narrow">{children}</Toolbar>)
      await flush()
      node.querySelector<HTMLButtonElement>('.overflow > .button.component')?.click()
      await flush()
      const moved = node.querySelector<HTMLInputElement>('.overflow input')
      expect(moved?.value).toBe('Edited')
      expect(moved).toBe(input)
      await Simulate.change(input, 'Edited again')
      await flush()
      width = 160
      await update(<Toolbar>{children}</Toolbar>)
      await flush()
      expect(node.querySelector<HTMLInputElement>('.track input')).toBe(input)
      expect(input.value).toBe('Edited again')
      root.remove()
    })

    test('trims dividers at the overflow boundary', async () => {
      mockLayout(element => {
        if (element.classList.contains('toolbar')) return 85
        if (element.classList.contains('item')) {
          return element.querySelector('hr[role="separator"]') ? 1 : 40
        }
        if (element.getAttribute('aria-haspopup') === 'menu') return 32
        return 0
      })

      const { node } = await render(
        <Toolbar>
          <Button>One</Button>
          <Toolbar.Divider />
          <Button>Two</Button>
        </Toolbar>,
      )
      await flush()

      const visibleItems = node.querySelectorAll('.track > .item')
      expect(visibleItems).toHaveLength(1)
      expect(visibleItems[0].textContent).toContain('One')
      expect(node.querySelector('.track hr[role="separator"]')).toBeNull()

      node.querySelector<HTMLButtonElement>('.overflow > .button.component')?.click()
      await flush()

      const flyout = node.querySelector('.overflow > [role="menu"]')
      expect(flyout?.querySelector('hr[role="separator"]')).toBeNull()
      expect(flyout?.textContent).toContain('Two')
    })

    test('closes the overflow flyout on Escape and restores trigger focus', async () => {
      mockLayout(element => {
        if (element.classList.contains('toolbar')) return 76
        if (element.classList.contains('item')) return 40
        if (element.getAttribute('aria-haspopup') === 'menu') return 32
        return 0
      })

      const { node, root } = await render(
        <Toolbar>
          <Button>One</Button>
          <Button>Two</Button>
        </Toolbar>,
      )
      document.body.appendChild(root)
      await flush()

      const trigger = node.querySelector<HTMLButtonElement>('.overflow > .button.component')
      trigger?.click()
      await flush()
      expect(node.querySelector('.overflow > [role="menu"]')).not.toBeNull()

      const flyout = node.querySelector('.overflow > [role="menu"]')
      flyout?.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }))
      await flush()

      expect(node.querySelector('.overflow > [role="menu"]')).toBeNull()
      expect(document.activeElement).toBe(trigger)
      root.remove()
    })

    test('supports custom overflow label and aria label', async () => {
      mockLayout(element => {
        if (element.classList.contains('toolbar')) return 76
        if (element.classList.contains('item')) return 40
        if (element.getAttribute('aria-haspopup') === 'menu') return 32
        return 0
      })

      const { node } = await render(
        <Toolbar overflowAriaLabel="More formatting" overflowLabel="•••">
          <Button>One</Button>
          <Button>Two</Button>
        </Toolbar>,
      )
      await flush()

      const trigger = node.querySelector('.overflow > .button.component')
      expect(trigger).toHaveAttribute('aria-label', 'More formatting')
      expect(trigger?.textContent).toBe('•••')
    })
  })

  describe('wrap mode', () => {
    test('wraps instead of rendering an overflow flyout', async () => {
      mockLayout(element => {
        if (element.classList.contains('toolbar')) return 100
        if (element.classList.contains('item')) return 40
        return 0
      })

      const { node } = await render(
        <Toolbar wrap>
          <Button>One</Button>
          <Button>Two</Button>
          <Button>Three</Button>
        </Toolbar>,
      )
      await flush()

      expect(node).toHaveAttribute('data-overflow', 'wrap')
      expect(node.querySelector('.overflow')).toBeNull()
      expect(node.querySelectorAll('.track > .item')).toHaveLength(3)
    })

    test('accepts the overflow enum value', async () => {
      const { node } = await render(
        <Toolbar overflow={Toolbar.Overflow.Wrap}>
          <Button>One</Button>
        </Toolbar>,
      )

      expect(node).toHaveAttribute('data-overflow', 'wrap')
    })
  })
})
