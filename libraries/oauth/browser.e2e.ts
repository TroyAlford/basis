import { afterAll, expect, test } from 'bun:test'
import { join } from 'node:path'
import type { ServerHandle } from '../testing/server'
import { withServer } from '../testing/server'

const fixture = join(import.meta.dir, '..', '..', 'testing', 'oauth')
let running: ServerHandle | null = null

/**
 * Start the shared OAuth fixture once for the file.
 * @returns The running application.
 */
async function application(): Promise<ServerHandle> {
  running ??= await withServer({
    cwd: fixture,
    development: false,
    entry: './serve.ts',
    timeoutMs: 20_000,
  })
  return running
}

afterAll(async () => {
  await running?.stop()
  running = null
})

test('a top-level application signs in with full-page navigation', async () => {
  const app = await application()
  await app.visit('/', async page => {
    await page.click('[data-testid="sign-in"]')
    const session = page.locator('[data-testid="session"]')
    await session.filter({ hasText: 'e2e-user' }).waitFor()
    expect(await session.textContent()).toBe('e2e-user')
    expect(page.context().pages()).toHaveLength(1)
  })
})

test('a framed application signs in with a real popup round trip', async () => {
  const app = await application()
  await app.visit('/api/e2e/frame', async page => {
    const frame = page.frameLocator('[data-testid="frame"]')
    const session = frame.locator('[data-testid="session"]')
    await session.waitFor()

    const opened = page.waitForEvent('popup')
    await frame.locator('[data-testid="sign-in"]').click()
    const popup = await opened
    const closed = popup.waitForEvent('close')

    await session.filter({ hasText: 'e2e-user' }).waitFor()
    expect(await session.textContent()).toBe('e2e-user')
    await closed
  })
})
