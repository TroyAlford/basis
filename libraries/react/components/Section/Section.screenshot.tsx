import * as React from 'react'
import { matchScreenshot, test } from '../../../testing'
import { gallery, TOLERANCE } from '../../testing/screenshotGallery'
import { Section } from './Section'

test('renders its states', async () => {
  await matchScreenshot(gallery([
    ['titled', <Section title="Section title"><p>Section content.</p></Section>],
    ['untitled', <Section><p>Section content.</p></Section>],
  ]), undefined, { maxDiffPixelRatio: TOLERANCE.maxDiffPixelRatio })
})
