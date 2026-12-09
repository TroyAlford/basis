import { Button } from 'basis/react'
import { matchScreenshot, test } from 'basis/testing'
import { expect } from 'bun:test'
import { withBrowser } from './browser'

test('prepares the browser before test callbacks', async () => {
  expect((await withBrowser()).isConnected()).toBe(true)
})

test('renders a button', async () => {
  await matchScreenshot(<Button>Save</Button>)
})
