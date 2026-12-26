import * as React from 'react'
import { matchScreenshot, test } from '../../../testing'
import { gallery, TOLERANCE } from '../../testing/screenshotGallery'
import { EnumEditor } from './EnumEditor'

const enumOptions = { Alpha: 'a', Beta: 'b', Gamma: 'c' }

test('renders its states', async () => {
  await matchScreenshot(gallery([
    ['closed', <EnumEditor enum={enumOptions} initialValue="a" />],
    ['open', <EnumEditor open enum={enumOptions} initialValue="a" />],
  ]), undefined, { maxDiffPixelRatio: TOLERANCE.maxDiffPixelRatio })
})
