import * as React from 'react'
import { matchScreenshot, test } from '../../../testing'
import { gallery, TOLERANCE } from '../../testing/screenshotGallery'
import { Orientation } from '../../types/Orientation'
import { Button } from '../Button/Button'
import { DropdownMenu } from '../DropdownMenu/DropdownMenu'
import { OptionGroup } from '../OptionGroup/OptionGroup'
import { ToggleEditor } from '../ToggleEditor/ToggleEditor'
import { Toolbar } from './Toolbar'

/**
 * Build a representative toolbar composition.
 * @param wrap - Whether to use wrap overflow.
 * @returns The toolbar element.
 */
function exampleToolbar(wrap = false): React.ReactElement {
  return (
    <Toolbar aria-label="Formatting" wrap={wrap}>
      <Toolbar.Group>
        <Button>Undo</Button>
        <Button>Redo</Button>
      </Toolbar.Group>
      <Toolbar.Divider />
      <OptionGroup multiple aria-label="Text formatting" initialValue={['bold']} orientation={Orientation.Horizontal}>
        <ToggleEditor data="bold" off="Bold" on="Bold" />
        <ToggleEditor data="italic" off="Italic" on="Italic" />
      </OptionGroup>
      <Toolbar.Divider />
      <DropdownMenu trigger="Paragraph">
        <DropdownMenu.Item>Paragraph</DropdownMenu.Item>
        <DropdownMenu.Item>Heading 1</DropdownMenu.Item>
      </DropdownMenu>
    </Toolbar>
  )
}

test('renders its states', async () => {
  await matchScreenshot(gallery([
    ['truncate', <div style={{ width: 420 }}>{exampleToolbar()}</div>],
    ['wrap', <div style={{ width: 220 }}>{exampleToolbar(true)}</div>],
  ]), undefined, { maxDiffPixelRatio: TOLERANCE.maxDiffPixelRatio })
})
