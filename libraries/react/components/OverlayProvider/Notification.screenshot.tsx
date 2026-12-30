import * as React from 'react'
import { matchScreenshot, test } from '../../../testing'
import { Notification } from './Notification'

test('aligns the dismiss icon for a title-only notification', async () => {
  await matchScreenshot(
    <div style={{ width: 360 }}>
      <Notification id="copy" title="Copied Deck JSON" onDismiss={() => undefined} />
    </div>,
  )
})
