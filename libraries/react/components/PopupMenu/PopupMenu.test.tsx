import { describe, expect, test } from 'bun:test'
import * as React from 'react'
import { render } from '../../testing/render'
import { AnchorPoint } from '../../types/AnchorPoint'
import { Menu } from '../Menu/Menu'
import { PopupMenu } from './PopupMenu'

describe('PopupMenu', () => {
  test('inherits Menu semantics and applies Popup attributes', async () => {
    const { instance, node } = await render<PopupMenu>(
      <PopupMenu anchorPoint={AnchorPoint.BottomEnd} offset={8} visible={true}>
        <Menu.Item>Profile</Menu.Item>
        <Menu.Divider />
        <Menu.Item>Settings</Menu.Item>
      </PopupMenu>,
    )

    expect(instance).toBeInstanceOf(Menu)
    expect(node.tagName).toBe('UL')
    expect(node).toHaveClass('popup-menu', 'menu', 'component')
    expect(node).toHaveAttribute('role', 'menu')
    expect(node).toHaveAttribute('data-visible', 'true')
    expect(node).toHaveAttribute('data-popup-anchor-point', AnchorPoint.BottomEnd)
    expect(node.querySelectorAll('.menu-item.component')).toHaveLength(2)
    expect(node.querySelector('.menu-divider.component')).not.toBeNull()
  })
})
