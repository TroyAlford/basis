import * as React from 'react'
import { matchScreenshot, test } from '../../../testing'
import { gallery } from '../../testing/screenshotGallery'
import { TagsEditor } from './TagsEditor'

test('renders its states', async () => {
  await matchScreenshot(gallery([
    ['values', <TagsEditor initialValue={['alpha', 'beta']} />],
    ['empty', <TagsEditor />],
  ]), undefined, { maxDiffPixelRatio: 0.05 })
})
