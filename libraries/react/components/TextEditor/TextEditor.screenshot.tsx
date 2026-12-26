import * as React from 'react'
import { matchScreenshot, test } from '../../../testing'
import { gallery, TOLERANCE } from '../../testing/screenshotGallery'
import { TextEditor } from './TextEditor'

test('renders its states', async () => {
  await matchScreenshot(gallery([
    ['placeholder', <TextEditor placeholder="Placeholder" />],
    ['value', <TextEditor initialValue="Some text" />],
  ]), undefined, { maxDiffPixelRatio: TOLERANCE.maxDiffPixelRatio })
})
