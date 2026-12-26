import * as React from 'react'
import { matchScreenshot, test } from '../../../testing'
import { gallery, TOLERANCE } from '../../testing/screenshotGallery'
import { Link } from './Link'

test('renders its states', async () => {
  await matchScreenshot(gallery([
    ['default', <Link to="/other">Link</Link>],
    ['active', <Link active to="/current">Active</Link>],
  ]), undefined, { maxDiffPixelRatio: TOLERANCE.maxDiffPixelRatio })
})
