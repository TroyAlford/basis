import { expect, setDefaultTimeout } from 'bun:test'
import { join } from 'node:path'
import type { StartApplicationOptions } from './application'
import { acquireApplication, withApplication } from './application'

setDefaultTimeout(60_000)
import { matchScreenshot } from './matchScreenshot'
import { describe, test } from './test'

const root = join(import.meta.dir, '..', '..')

const options = {
  cwd: root,
  entry: './testing/e2e/serve.ts',
  timeoutMs: 60_000,
} satisfies StartApplicationOptions

describe('testing/application', () => {
  test('serves the application under test', async () => {
    await withApplication(options, async ({ visit }) => await visit('/', async page => {
      expect(await page.locator('h1').textContent()).toBe('Application')
    }))
  })

  test('shares one application across concurrent callers', async () => {
    const [first, second] = await Promise.all([
      acquireApplication(options),
      acquireApplication(options),
    ])

    expect(first).toBe(second)
  })

  test('seeds state before navigation', async () => {
    await withApplication(options, async ({ visit }) => await visit('/', {
      init: page => page.addInitScript(() => localStorage.setItem('basis:probe', 'seeded')),
    }, async page => {
      expect(await page.evaluate(() => localStorage.getItem('basis:probe'))).toBe('seeded')
    }))
  })

  test('captures a deterministic element from the page', async () => {
    await withApplication(options, async ({ visit }) => await visit('/', async page => {
      await matchScreenshot(page.locator('[data-testid="swatch"]'))
    }))
  })
})
