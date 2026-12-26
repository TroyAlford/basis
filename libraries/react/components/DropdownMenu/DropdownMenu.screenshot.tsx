import * as React from 'react'
import { matchScreenshot, test } from '../../../testing'
import { gallery, TOLERANCE } from '../../testing/screenshotGallery'
import { DropdownMenu } from './DropdownMenu'

const dropdownItems = (
  <>
    <DropdownMenu.Item>View Profile</DropdownMenu.Item>
    <DropdownMenu.Item>Settings</DropdownMenu.Item>
    <DropdownMenu.Divider />
    <DropdownMenu.Item>Logout</DropdownMenu.Item>
  </>
)

test('renders its states', async () => {
  await matchScreenshot(gallery([
    ['closed', (
      <DropdownMenu trigger="Options">{dropdownItems}</DropdownMenu>
    )],
    ['open', (
      <DropdownMenu open trigger="Options">{dropdownItems}</DropdownMenu>
    )],
  ]), undefined, { maxDiffPixelRatio: TOLERANCE.maxDiffPixelRatio })
})
