import * as React from 'react'
import { matchScreenshot, test } from '../../../testing'
import { gallery, TOLERANCE } from '../../testing/screenshotGallery'
import { ToggleEditor } from './ToggleEditor'

test('renders its states', async () => {
  await matchScreenshot(gallery([
    ['off', <ToggleEditor initialValue={false}>Off</ToggleEditor>],
    ['on', <ToggleEditor initialValue={true}>On</ToggleEditor>],
    ['disabled', <ToggleEditor disabled initialValue={true}>Disabled</ToggleEditor>],
  ]), undefined, { maxDiffPixelRatio: TOLERANCE.maxDiffPixelRatio })
})
