import * as React from 'react'
import { matchScreenshot, test } from '../../../testing'
import { gallery, TOLERANCE } from '../../testing/screenshotGallery'
import { CheckboxEditor } from './CheckboxEditor'

test('renders its states', async () => {
  await matchScreenshot(gallery([
    ['unchecked', <CheckboxEditor initialValue={false}>Unchecked</CheckboxEditor>],
    ['checked', <CheckboxEditor initialValue={true}>Checked</CheckboxEditor>],
    ['indeterminate', <CheckboxEditor allowIndeterminate initialValue={null}>Indeterminate</CheckboxEditor>],
    ['disabled', <CheckboxEditor disabled initialValue={true}>Disabled</CheckboxEditor>],
  ]), undefined, { maxDiffPixelRatio: TOLERANCE.maxDiffPixelRatio })
})
