import * as React from 'react'
import { matchScreenshot, test } from '../../../testing'
import { gallery, SIZED_EDITOR, TOLERANCE } from '../../testing/screenshotGallery'
import { NumberEditor } from './NumberEditor'

test('renders its states', async () => {
  await matchScreenshot(gallery([
    ['value', <span style={SIZED_EDITOR}><NumberEditor initialValue={42} /></span>],
    ['disabled', <span style={SIZED_EDITOR}><NumberEditor disabled initialValue={7} /></span>],
  ]), undefined, { maxDiffPixelRatio: TOLERANCE.maxDiffPixelRatio })
})
