import { expect, test } from 'bun:test'
import { applicationFixture, visitCounter } from './applicationFixture'
import { withServer } from './server'

test('production application boots from TypeScript source', async () => {
  const directory = applicationFixture('production')
  const app = await withServer({
    cwd: directory,
    development: false,
    entry: './serve.ts',
  })

  try {
    const health = await Bun.fetch(`${app.url}/api/health`)
    expect(health.status).toBe(200)
    expect(await health.json()).toMatchObject({ status: 'ok', version: 'development' })

    const html = await Bun.fetch(app.url).then(response => response.text())
    expect(html).toContain('<h1>Production <!-- -->0</h1>')
    const source = [...html.matchAll(/<script type="module"[^>]*src="([^"]+)"/g)].map(match => match[1])[0]
    expect(source).toBeDefined()
    expect(html.indexOf('/assets/vendor/vendor.js')).toBeGreaterThan(-1)
    expect(html.indexOf(source ?? '')).toBeGreaterThan(html.indexOf('/assets/vendor/vendor.js'))

    const bundle = await Bun.fetch(new URL(source ?? '/', app.url)).then(response => response.text())
    expect(bundle).not.toContain('react-refresh')
    expect(bundle).not.toContain('jsxDEV')
    expect(bundle).not.toContain('react.production')
    expect(bundle).toContain('__basisVendor')

    await visitCounter(app, 'Production')
  } finally {
    await app.stop()
  }
})
