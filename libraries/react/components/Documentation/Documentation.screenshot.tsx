import * as React from 'react'
import { matchScreenshot, test } from '../../../testing'
import { TOLERANCE } from '../../testing/screenshotGallery'
import { Documentation } from './Documentation'

test('renders its states', async () => {
  await matchScreenshot(
    <Documentation
      active="/"
      navigation={[{ href: '/', title: 'Home' }, { href: '/guide', title: 'Guide' }]}
      title="Docs"
    >
      <h1>Home</h1>
      <p>Documentation content.</p>
    </Documentation>,
    undefined,
    { maxDiffPixelRatio: TOLERANCE.maxDiffPixelRatio },
  )
})
