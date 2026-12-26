import { expect, test } from 'bun:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { applicationFixture } from './applicationFixture'
import { withServer } from './server'

test('transforms and hot-replaces first-party workspace JSX behind a node_modules symlink', async () => {
  const directory = applicationFixture('workspace')
  const app = await withServer({ cwd: directory, development: false, entry: './serve.ts' })

  try {
    const html = await Bun.fetch(app.url).then(response => response.text())
    expect(html).toContain('Widget <!-- -->0')

    const source = [...html.matchAll(/<script type="module"[^>]*src="([^"]+)"/g)].map(match => match[1])[0]
    expect(source).toBeDefined()
    const bundle = await Bun.fetch(new URL(source, app.url)).then(response => response.text())
    expect(bundle).not.toContain('jsxDEV')
    expect(bundle).not.toContain('react-refresh')
    expect(bundle).toContain('widget/index.tsx:Widget')
    expect(bundle).not.toContain('node_modules/widget/index.tsx')

    await app.visit('/', async page => {
      await page.waitForFunction(() => (globalThis as { __basisHydrated?: boolean }).__basisHydrated === true)
      await page.click('[data-testid="widget"] button')
      await page.waitForFunction(
        () => document.querySelector('[data-testid="widget"] span')?.textContent === 'Widget 1',
      )

      await page.evaluate(() => {
        (globalThis as { __basisHMRSurvived?: string }).__basisHMRSurvived = 'yes'
      })

      const widgetFile = join(directory, 'packages', 'widget', 'index.tsx')
      const original = readFileSync(widgetFile, 'utf8')
      writeFileSync(widgetFile, original.replace('Widget {this.state.count}', 'Widget Updated {this.state.count}'))

      await page.waitForFunction(
        () => document.querySelector('[data-testid="widget"] span')?.textContent === 'Widget Updated 1',
        undefined,
        { timeout: 30_000 },
      )

      expect(await page.evaluate(() => (globalThis as { __basisHMRSurvived?: string }).__basisHMRSurvived)).toBe('yes')
    })
  } finally {
    await app.stop()
  }
})
