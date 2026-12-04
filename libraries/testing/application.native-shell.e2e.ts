import { test } from 'bun:test'
import { expect } from 'bun:test'
import { useApplication } from './application'

const fixture = new URL('../../testing/native-production/shell', import.meta.url).pathname

/**
 * Run one generated-shell diagnostic variant in a real browser.
 * @param variant - Plugin/vendor variant.
 * @param warm - Shell warmup ordering.
 */
async function runVariant(variant: 'A' | 'B' | 'C' | 'D', warm: 'concurrent' | 'sequential'): Promise<void> {
  const app = await useApplication({
    cwd: fixture,
    development: false,
    entry: './serve.ts',
    env: { NATIVE_VARIANT: variant, NATIVE_WARM: warm },
    timeoutMs: 10_000,
  })

  try {
    const response = await Bun.fetch(app.url)
    const html = { body: (await response.text()).slice(0, 500), status: response.status }
    process.stdout.write(`[native-shell] ${variant} warm=${warm} html=${html.status} ${JSON.stringify(html.body)}\n`)

    const sockets: string[] = []
    await app.visit('/', {
      init: page => {
        page.on('websocket', socket => { sockets.push(socket.url()) })
      },
    }, async page => {
      await page.waitForSelector('h1')
      expect(await page.textContent('h1')).toBe('Shell 0')
      await page.click('button')
      await page.waitForFunction(() => document.querySelector('h1')?.textContent === 'Shell 1')
    })
    expect(sockets).toEqual([])
  } finally {
    await app.stop()
  }
}

test('generated shell without vendor plugin boots and updates', async () => {
  await runVariant('A', 'concurrent')
})
