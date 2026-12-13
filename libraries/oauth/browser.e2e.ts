import { afterAll, expect, test } from 'bun:test'
import { join } from 'node:path'
import type { FrameLocator, Page } from 'playwright'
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

/**
 * Wait for one rendered server session value.
 * @param scope - Page or frame containing the application.
 * @param value - Expected server identity.
 */
async function session(scope: Page | FrameLocator, value: string): Promise<void> {
  const output = scope.locator('[data-testid="session"]')
  await output.filter({ hasText: value }).waitFor()
  expect(await output.textContent()).toBe(value)
}

afterAll(async () => {
  await running?.stop()
  running = null
})

test('a top-level application signs in with full-page navigation', async () => {
  const app = await application()
  await app.visit('/', async page => {
    await session(page, 'anonymous')
    await page.click('[data-testid="sign-in"]')
    await page.waitForURL(/\/api\/e2e\/provider\?/)
    await page.click('[data-testid="consent"]')
    await page.waitForURL(url => url.origin === new URL(app.url).origin && url.pathname === '/')
    await session(page, 'e2e-user')
    expect(page.context().pages()).toHaveLength(1)
  })
})

test('a framed application signs in with a severed-opener popup round trip', async () => {
  const app = await application()
  await app.visit('/api/e2e/frame', async page => {
    const frame = page.frameLocator('[data-testid="frame"]')
    await session(frame, 'anonymous')

    const opened = page.waitForEvent('popup')
    await frame.locator('[data-testid="sign-in"]').click()
    const popup = await opened
    const closed = popup.waitForEvent('close')

    await popup.waitForURL(/\/api\/e2e\/provider\?/)
    const provider = await fetch(popup.url())
    expect(provider.headers.get('cross-origin-opener-policy')).toBe('same-origin')
    expect(provider.headers.get('x-frame-options')).toBe('DENY')

    await popup.click('[data-testid="consent"]')
    await session(frame, 'e2e-user')
    await closed
  })
})

test('a top-level application can force the popup presentation', async () => {
  const app = await application()
  await app.visit('/', async page => {
    await session(page, 'anonymous')
    await page.check('[data-testid="force-popup"]')

    const opened = page.waitForEvent('popup')
    await page.click('[data-testid="sign-in"]')
    const popup = await opened
    const closed = popup.waitForEvent('close')

    await popup.waitForURL(/\/api\/e2e\/provider\?/)
    await popup.click('[data-testid="consent"]')
    await session(page, 'e2e-user')
    await closed
  })
})

test('the controlled provider ignores a supplied foreign redirect', async () => {
  const app = await application()
  const response = await fetch(
    `${app.url}/api/e2e/provider?state=probe&redirect_uri=${encodeURIComponent('https://evil.example/steal')}`,
  )
  const body = await response.text()
  expect(body).not.toContain('evil.example')
  expect(body).toContain(`${app.url}/api/oauth/callback`)
})

test('a failed framed attempt offers a genuine top-level fallback', async () => {
  const app = await application()
  await app.visit('/api/e2e/frame', async page => {
    const frame = page.frameLocator('[data-testid="frame"]')
    await session(frame, 'anonymous')

    const opened = page.waitForEvent('popup')
    await frame.locator('[data-testid="sign-in"]').click()
    const popup = await opened
    await popup.waitForURL(/\/api\/e2e\/provider\?/)
    await popup.click('[data-testid="deny"]')

    const fallback = frame.locator('[data-testid="fallback"]')
    await fallback.waitFor()
    expect(await frame.locator('[data-testid="outcome"]').textContent()).toBe('failed')
    expect(await frame.locator('[data-testid="session"]').textContent()).toBe('anonymous')

    const original = page.url()
    const topLevelOpened = page.context().waitForEvent('page')
    await fallback.click()
    const topLevel = await topLevelOpened
    await topLevel.waitForLoadState('load')
    expect(topLevel.url()).toBe(`${new URL(app.url).origin}/`)
    expect(page.url()).toBe(original)
    expect(popup.isClosed()).toBe(false)
    await popup.close()
  })
})
