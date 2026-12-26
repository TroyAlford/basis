import * as React from 'react'
import { matchScreenshot, test } from '../../../testing'
import { gallery, IMAGE, SIZED_CAROUSEL, TOLERANCE } from '../../testing/screenshotGallery'
import { Carousel } from './Carousel'

test('renders its states', async () => {
  await matchScreenshot(gallery([
    ['images', (
      <span style={SIZED_CAROUSEL}>
        <Carousel images={[IMAGE, IMAGE]} />
      </span>
    )],
  ]), undefined, { maxDiffPixelRatio: TOLERANCE.maxDiffPixelRatio })
})
