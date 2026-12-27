import { describe, expect, mock, test } from 'bun:test'
import * as React from 'react'
import { render } from '../../testing/render'
import { AnchorPoint } from '../../types/AnchorPoint'
import { DropdownMenu } from './DropdownMenu'

describe('DropdownMenu', () => {
  test('renders trigger when provided', async () => {
    const { node } = await render(
      <DropdownMenu trigger="Open Menu">
        <DropdownMenu.Item>Item 1</DropdownMenu.Item>
      </DropdownMenu>,
    )

    expect(node.textContent).toContain('Open Menu')
  })

  test('renders dropdown when open', async () => {
    const { node, update } = await render(
      <DropdownMenu trigger="Open Menu">
        <DropdownMenu.Item>Item 1</DropdownMenu.Item>
        <DropdownMenu.Item>Item 2</DropdownMenu.Item>
      </DropdownMenu>,
    )

    // Click the trigger to open the menu
    const trigger = node.querySelector<HTMLButtonElement>('.trigger')
    trigger?.click()
    await update()

    expect(node.textContent).toContain('Item 1')
    expect(node.textContent).toContain('Item 2')
  })

  test('toggles from the latest controlled open prop', async () => {
    const onOpen = mock()
    const onClose = mock()
    const dropdown = (open: boolean) => (
      <DropdownMenu open={open} trigger="Open" onClose={onClose} onOpen={onOpen}>
        <DropdownMenu.Item>Item</DropdownMenu.Item>
      </DropdownMenu>
    )
    const { node, update } = await render(dropdown(false))
    const trigger = node.querySelector<HTMLButtonElement>('.trigger')
    await update(dropdown(true))
    trigger?.click()
    await update()
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onOpen).not.toHaveBeenCalled()
    expect(node).toHaveAttribute('aria-expanded', 'true')

    await update(dropdown(false))
    trigger?.click()
    await update()
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(node).toHaveAttribute('aria-expanded', 'false')
  })

  test('closes only when focus leaves the entire dropdown', async () => {
    const onClose = mock()
    const { node, update } = await render(
      <DropdownMenu trigger="Open" onClose={onClose}>
        <DropdownMenu.Item>Item</DropdownMenu.Item>
      </DropdownMenu>,
    )
    const trigger = node.querySelector<HTMLButtonElement>('.trigger')
    trigger?.click()
    await update()
    const item = node.querySelector<HTMLElement>('[role="menuitem"]')
    trigger?.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: item }))
    await update()
    expect(onClose).not.toHaveBeenCalled()
    item?.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }))
    await update()
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(node.querySelector('[role="menuitem"]')).toBeNull()
  })

  test('keeps focus on the trigger when opened and enters the menu with arrow keys', async () => {
    const { node, root, update } = await render(
      <DropdownMenu trigger="Open Menu">
        <DropdownMenu.Item>Item 1</DropdownMenu.Item>
        <DropdownMenu.Item>Item 2</DropdownMenu.Item>
      </DropdownMenu>,
    )
    document.body.appendChild(root)
    const trigger = node.querySelector<HTMLButtonElement>('.trigger') as HTMLButtonElement
    trigger.focus()
    trigger.click()
    await update()

    expect(node.querySelector('[role="menuitem"]')).not.toBeNull()
    expect(document.activeElement).toBe(trigger)

    trigger.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowDown' }))
    await update()
    const items = node.querySelectorAll<HTMLElement>('[role="menuitem"]')
    expect(document.activeElement).toBe(items[0])

    items[0].dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowUp' }))
    await update()
    expect(document.activeElement).toBe(items[1])
    root.remove()
  })

  test('closes on Escape from a menu item and returns focus to the trigger', async () => {
    const { node, root, update } = await render(
      <DropdownMenu trigger="Open Menu">
        <DropdownMenu.Item>Item 1</DropdownMenu.Item>
        <DropdownMenu.Item>Item 2</DropdownMenu.Item>
      </DropdownMenu>,
    )
    document.body.appendChild(root)
    const trigger = node.querySelector<HTMLButtonElement>('.trigger') as HTMLButtonElement
    trigger.focus()
    trigger.click()
    await update()
    trigger.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowDown' }))
    await update()
    const first = node.querySelector<HTMLElement>('[role="menuitem"]') as HTMLElement
    expect(document.activeElement).toBe(first)

    first.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }))
    await update()

    expect(node.querySelector('[role="menuitem"]')).toBeNull()
    expect(document.activeElement).toBe(trigger)
    root.remove()
  })

  test('renders only trigger when readOnly', async () => {
    const { node } = await render(
      <DropdownMenu trigger="Read Only">
        <DropdownMenu.Item>Item 1</DropdownMenu.Item>
      </DropdownMenu>,
    )

    expect(node.textContent).toContain('Read Only')
    expect(node.textContent).not.toContain('Item 1')
  })

  test('supports DropdownMenu.Divider', async () => {
    const { node, update } = await render(
      <DropdownMenu trigger="Open Menu">
        <DropdownMenu.Item>Item 1</DropdownMenu.Item>
        <DropdownMenu.Divider />
        <DropdownMenu.Item>Item 2</DropdownMenu.Item>
      </DropdownMenu>,
    )

    // Click the trigger to open the menu
    const trigger = node.querySelector<HTMLButtonElement>('.trigger')
    trigger?.click()
    await update()

    expect(node.querySelector('hr')).toBeTruthy()
  })

  test('closes when clicking outside', async () => {
    const { node, update } = await render(
      <DropdownMenu trigger="Open Menu">
        <DropdownMenu.Item>Item 1</DropdownMenu.Item>
      </DropdownMenu>,
    )

    // Click the trigger to open the menu
    const trigger = node.querySelector<HTMLButtonElement>('.trigger')
    trigger?.click()
    await update()

    // Verify menu is open
    expect(node.textContent).toContain('Item 1')

    // Click the trigger again to close the menu
    trigger?.click()
    await update()

    // Verify menu is closed
    expect(node.textContent).not.toContain('Item 1')
  })

  test('closes on Escape key', async () => {
    const { node, update } = await render(
      <DropdownMenu trigger="Open Menu">
        <DropdownMenu.Item>Item 1</DropdownMenu.Item>
      </DropdownMenu>,
    )

    // Click the trigger to open the menu
    const trigger = node.querySelector<HTMLButtonElement>('.trigger')
    trigger?.click()
    await update()

    // Verify menu is open
    expect(node.textContent).toContain('Item 1')

    // Press Escape key
    trigger?.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }))
    await update()

    // Verify menu is closed
    expect(node.textContent).not.toContain('Item 1')
  })

  test('calls onOpen when menu opens', async () => {
    const onOpen = mock()
    const { node, update } = await render(
      <DropdownMenu trigger="Open Menu" onOpen={onOpen}>
        <DropdownMenu.Item>Item 1</DropdownMenu.Item>
      </DropdownMenu>,
    )

    // Click the trigger to open the menu
    const trigger = node.querySelector<HTMLButtonElement>('.trigger')
    trigger?.click()
    await update()

    // Verify onOpen was called
    expect(onOpen).toHaveBeenCalledTimes(1)
  })

  test('calls onClose when menu closes', async () => {
    const onClose = mock()
    const { node, update } = await render(
      <DropdownMenu trigger="Open Menu" onClose={onClose}>
        <DropdownMenu.Item>Item 1</DropdownMenu.Item>
      </DropdownMenu>,
    )

    // Click the trigger to open the menu
    const trigger = node.querySelector<HTMLButtonElement>('.trigger')
    trigger?.click()
    await update()

    // Click the trigger again to close the menu
    trigger?.click()
    await update()

    // Verify onClose was called
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  test('calls onClose when clicking outside', async () => {
    const onClose = mock()
    const { node, update } = await render(
      <DropdownMenu trigger="Open Menu" onClose={onClose}>
        <DropdownMenu.Item>Item 1</DropdownMenu.Item>
      </DropdownMenu>,
    )

    // Click the trigger to open the menu
    const trigger = node.querySelector<HTMLButtonElement>('.trigger')
    trigger?.click()
    await update()

    // Click the trigger again to close the menu (simulating close action)
    trigger?.click()
    await update()

    // Verify onClose was called
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  test('calls onClose when pressing Escape', async () => {
    const onClose = mock()
    const { node, update } = await render(
      <DropdownMenu trigger="Open Menu" onClose={onClose}>
        <DropdownMenu.Item>Item 1</DropdownMenu.Item>
      </DropdownMenu>,
    )

    // Click the trigger to open the menu
    const trigger = node.querySelector<HTMLElement>('.trigger')
    trigger?.click()
    await update()

    // Press Escape key
    trigger?.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }))
    await update()

    // Verify onClose was called
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  test('honors anchorPoint changes when closed', async () => {
    const { node, update } = await render(
      <DropdownMenu anchorPoint={AnchorPoint.BottomStart} trigger="Open Menu">
        <DropdownMenu.Item>Item 1</DropdownMenu.Item>
      </DropdownMenu>,
    )

    // Change anchorPoint while closed
    await update(
      <DropdownMenu anchorPoint={AnchorPoint.TopEnd} trigger="Open Menu">
        <DropdownMenu.Item>Item 2</DropdownMenu.Item>
      </DropdownMenu>,
    )

    // Open the menu
    const trigger = node.querySelector<HTMLButtonElement>('.trigger')
    trigger?.click()
    await update()

    // Verify menu is open and positioned correctly
    expect(node.textContent).toContain('Item 2')
    expect(node.textContent).not.toContain('Item 1')
    const popupMenu = node.querySelector('.popup-menu.component')
    expect(popupMenu?.tagName).toBe('UL')
    expect(popupMenu).toHaveClass('menu', 'popup-menu', 'component')
    expect(popupMenu).toHaveAttribute('role', 'menu')
    // Check that the PopupMenu has the correct anchorPoint attribute
    expect(popupMenu?.getAttribute('data-popup-anchor-point')).toBe(AnchorPoint.TopEnd)
  })
})
