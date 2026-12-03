import { afterAll, beforeAll, expect, setDefaultTimeout } from 'bun:test'

setDefaultTimeout(60_000)
import { cp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ApplicationHandle, StartApplicationOptions } from './application'
import { useApplication } from './application'
import { matchScreenshot } from './matchScreenshot'
import { tempDirectory } from './tempDirectory'
import { describe, test } from './test'

const root = join(import.meta.dir, '..', '..')

describe('testing/application', () => {
  let app: ApplicationHandle
  let fixture: string
  let options: StartApplicationOptions

  beforeAll(async () => {
    fixture = tempDirectory('basis-application-e2e-')
    await cp(join(root, 'testing', 'e2e', 'Application.tsx'), join(fixture, 'Application.tsx'))
    await writeFile(join(fixture, 'serve.ts'), `
import { Server } from 'basis/server'

new Server().root(import.meta.dir).main('./Application.tsx').start()
    `.trim())
    options = {
      cwd: root,
      entry: join(fixture, 'serve.ts'),
      timeoutMs: 60_000,
    }
    app = await useApplication(options)
  })

  afterAll(async () => {
    await app?.stop()
    await rm(fixture, { force: true, recursive: true })
  })

  test('serves the application under test', async () => {
    await app.visit('/', async page => {
      expect(await page.locator('h1').textContent()).toBe('Application')
    })
  })

  test('shares one application across concurrent callers', async () => {
    const [first, second] = await Promise.all([
      useApplication(options),
      useApplication(options),
    ])

    expect(first).toBe(second)
    expect(first).toBe(app)
  })

  test('seeds state before navigation', async () => {
    await app.visit('/', {
      init: page => page.addInitScript(() => localStorage.setItem('basis:probe', 'seeded')),
    }, async page => {
      expect(await page.evaluate(() => localStorage.getItem('basis:probe'))).toBe('seeded')
    })
  })

  test('captures a deterministic element from the page', async () => {
    await app.visit('/', async page => {
      await matchScreenshot(page.locator('[data-testid="swatch"]'))
    })
  })
})
