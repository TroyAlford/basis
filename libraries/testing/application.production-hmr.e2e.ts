import { expect, test } from 'bun:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { applicationFixture, visitCounter } from './applicationFixture'
import { withServer } from './server'

test.each(['hmr', 'isolated'] as const)('hot-replaces the mounted class component with %s plugins', async mode => {
  const directory = applicationFixture(mode)
  const app = await withServer({
    cwd: directory,
    development: false,
    entry: './serve.ts',
  })

  try {
    const html = await Bun.fetch(app.url).then(response => response.text())
    expect(html).toContain('<h1>Application <!-- -->0</h1>')

    const source = [...html.matchAll(/<script type="module"[^>]*src="([^"]+)"/g)].map(match => match[1])[0]
    expect(source).toBeDefined()
    const bundle = await Bun.fetch(new URL(source, app.url)).then(response => response.text())
    expect(bundle).not.toContain('react-refresh')
    expect(bundle).not.toContain('jsxDEV')
    expect(bundle).toContain('Application.tsx:Application')
    if (mode === 'hmr') {
      expect(bundle).not.toContain('react.production')
      expect(bundle).toContain('__basisVendor')
      expect(html.indexOf('/assets/vendor/vendor.js')).toBeGreaterThan(-1)
      expect(html.indexOf(source)).toBeGreaterThan(html.indexOf('/assets/vendor/vendor.js'))
    }

    await visitCounter(app, 'Application', async page => {
      await page.evaluate(() => {
        (globalThis as { __basisHMRSurvived?: string }).__basisHMRSurvived = 'yes'
      })

      const original = readFileSync(join(directory, 'Application.tsx'), 'utf8')
      writeFileSync(
        join(directory, 'Application.tsx'),
        original.replace('Application {this.state.count}', 'Application Updated {this.state.count}'),
      )

      await page.waitForFunction(
        () => document.querySelector('h1')?.textContent === 'Application Updated 1',
        undefined,
        { timeout: 30_000 },
      )

      // A full reload would clear the marker and reset the class state to zero.
      expect(await page.evaluate(() => (globalThis as { __basisHMRSurvived?: string }).__basisHMRSurvived)).toBe('yes')

      await page.click('button')
      await page.waitForFunction(
        () => document.querySelector('h1')?.textContent === 'Application Updated 2',
        undefined,
        { timeout: 30_000 },
      )
    })

  } finally {
    await app.stop()
  }
})
