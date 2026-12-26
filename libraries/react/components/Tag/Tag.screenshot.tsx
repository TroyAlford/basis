import * as React from 'react'
import { matchScreenshot, test } from '../../../testing'
import { gallery, TOLERANCE } from '../../testing/screenshotGallery'
import { Tag } from './Tag'

test('renders its states', async () => {
  await matchScreenshot(gallery([
    ['default', <Tag>Label</Tag>],
    ['removable', <Tag removable>Removable</Tag>],
  ]), undefined, { maxDiffPixelRatio: TOLERANCE.maxDiffPixelRatio })
})
