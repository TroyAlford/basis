import * as React from 'react'
import { matchScreenshot, test } from '../../../testing'
import { gallery, IMAGE, SIZED_IMAGE, TOLERANCE } from '../../testing/screenshotGallery'
import { Image } from './Image'

test('renders its states', async () => {
  await matchScreenshot(gallery([
    ['natural', (
      <span style={SIZED_IMAGE}>
        <Image alt="Example" src={IMAGE} />
      </span>
    )],
  ]), undefined, { maxDiffPixelRatio: TOLERANCE.maxDiffPixelRatio })
})
