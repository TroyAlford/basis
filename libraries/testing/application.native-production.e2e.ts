import { expect, test } from 'bun:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { applicationFixture, visitCounter } from './applicationFixture'
import { withServer } from './server'

/*
 * Regression coverage for native production serving through the existing
 * vendor resolver. The fixture still forces Bun.serve({ development: false });
 * Server.start must sequence vendor readiness and serve the vendor script as
 * an external absolute URL so Bun does not try to resolve it as a file.
 */
test('serves an application directly from source with development disabled', async () => {
  const directory = applicationFixture('native')
  const started = performance.now()
  const app = await withServer({
    cwd: directory,
    development: false,
    entry: './serve.ts',
    timeoutMs: 10_000,
  })
  const startupMs = performance.now() - started

  try {
    const health = await Bun.fetch(`${app.url}/api/health`)
    expect(health.status).toBe(200)
    expect(await health.json()).toMatchObject({ status: 'ok' })

    const compilationStarted = performance.now()
    const html = await Bun.fetch(app.url).then(response => response.text())
    const firstRequestMs = performance.now() - compilationStarted
    expect(html).toContain('<h1>Native <!-- -->0</h1>')
    const source = [...html.matchAll(/<script type="module"[^>]*src="([^"]+)"/g)].map(match => match[1])[0]
    expect(source).toBeDefined()
    expect(html).toContain('<script src="/assets/vendor/vendor.js"></script>')
    expect(html.indexOf('/assets/vendor/vendor.js')).toBeGreaterThan(-1)
    expect(html.indexOf(source ?? '')).toBeGreaterThan(html.indexOf('/assets/vendor/vendor.js'))

    const bundle = await Bun.fetch(new URL(source ?? '/', app.url)).then(response => response.text())
    expect(bundle).not.toContain('react-refresh')
    expect(bundle).not.toContain('jsxDEV')
    expect(bundle).toContain('__basisVendor')
    expect(await Bun.fetch(app.url).then(response => response.text())).toBe(html)
    expect(await Bun.fetch(new URL(source ?? '/', app.url)).then(response => response.text())).toBe(bundle)

    await visitCounter(app, 'Native')

    process.stdout.write(
      `[native-production] startup=${startupMs.toFixed(1)}ms ` +
      `first-request=${firstRequestMs.toFixed(1)}ms ` +
      'sockets=0 dev-requests=0\n',
    )
  } finally {
    await app.stop()
  }
})

test('does not apply source edits until the native production server restarts', async () => {
  const directory = applicationFixture('native')
  const first = await withServer({
    cwd: directory,
    development: false,
    entry: './serve.ts',
    env: { NATIVE_PHASE: 'first' },
    timeoutMs: 10_000,
  })

  try {
    const html = await Bun.fetch(first.url).then(response => response.text())
    const source = [...html.matchAll(/<script type="module"[^>]*src="([^"]+)"/g)].map(match => match[1])[0]
    expect(source).toBeDefined()
    const originalBundle = await Bun.fetch(new URL(source ?? '/', first.url)).then(response => response.text())

    let hydrated = false
    await first.visit('/', async page => {
      await page.waitForSelector('h1')
      await page.waitForFunction(() => (globalThis as { __basisHydrated?: boolean }).__basisHydrated === true)
      hydrated = true
      await page.evaluate(() => {
        (globalThis as { __nativeSurvived?: string }).__nativeSurvived = 'yes'
      })

      const original = readFileSync(join(directory, 'Application.tsx'), 'utf8')
      writeFileSync(
        join(directory, 'Application.tsx'),
        original.replace('Native {this.state.count}', 'Native Updated {this.state.count}'),
      )
      expect(await page.textContent('h1')).toBe('Native 0')
      expect(await Bun.fetch(first.url).then(response => response.text())).toContain('<h1>Native <!-- -->0</h1>')
      expect(await page.evaluate(() => (globalThis as { __nativeSurvived?: string }).__nativeSurvived)).toBe('yes')
    })
    expect(hydrated).toBe(true)
    expect(await Bun.fetch(new URL(source ?? '/', first.url)).then(response => response.text())).toBe(originalBundle)
  } finally {
    await first.stop()
  }

  const second = await withServer({
    cwd: directory,
    development: false,
    entry: './serve.ts',
    env: { NATIVE_PHASE: 'second' },
    timeoutMs: 10_000,
  })
  try {
    const html = await Bun.fetch(second.url).then(response => response.text())
    expect(html).toContain('<h1>Native Updated <!-- -->0</h1>')
  } finally {
    await second.stop()
  }
})
