import * as React from 'react'
import { matchScreenshot, test } from '../../../testing'
import { gallery, TOLERANCE } from '../../testing/screenshotGallery'
import { Button } from './Button'

test('renders its states', async () => {
  await matchScreenshot(gallery([
    ['default', <Button>Default</Button>],
    ['submit', <Button type={Button.Type.Submit}>Submit</Button>],
    ['reset', <Button type={Button.Type.Reset}>Reset</Button>],
    ['disabled', <Button disabled>Disabled</Button>],
  ]), undefined, { maxDiffPixelRatio: TOLERANCE.maxDiffPixelRatio })
})
