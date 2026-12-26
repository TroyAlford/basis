import * as React from 'react'
import { matchScreenshot, test } from '../../../testing'
import { gallery, TOLERANCE } from '../../testing/screenshotGallery'
import { Menu } from './Menu'

const menuItems = (
  <>
    <Menu.Item>Profile</Menu.Item>
    <Menu.Item>Settings</Menu.Item>
    <Menu.Divider />
    <Menu.Item disabled>Help</Menu.Item>
  </>
)

test('renders its states', async () => {
  await matchScreenshot(gallery([
    ['horizontal', (
      <Menu orientation={Menu.Orientation.Horizontal}>{menuItems}</Menu>
    )],
    ['vertical', (
      <Menu orientation={Menu.Orientation.Vertical}>{menuItems}</Menu>
    )],
  ]), undefined, { maxDiffPixelRatio: TOLERANCE.maxDiffPixelRatio })
})
