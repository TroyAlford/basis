import {} from 'bun:test'
import { e2e, matchScreenshot } from '../../testing'

/**
 * Visual regression for the components whose meaningful state only exists after
 * mount, rendered live on the component stage: the resolved `Await` and the
 * placed `Tooltip`. Everything else is captured statically in each component's
 * `<Component>.screenshot.tsx`; Mermaid's docs-only rendering is covered by the
 * docs application, so the shared reference application never bundles it.
 */

/** Antialiasing differs across machines; absorb it the way the other snapshots do. */
const TOLERANCE = { maxDiffPixelRatio: 0.02 }

/** Each stage path and the snapshot it produces. */
const STAGES: [string, string][] = [
  ['await', 'Await'],
  ['tooltip', 'Tooltip'],
]

e2e('captures mounted components', async ({ browser }) => {
  for (const [path, name] of STAGES) {
    await browser.visit(`/${path}`, { allow: ['esm.sh'] }, async page => {
      await page.waitForSelector('#stage')
      if (path === 'await') {
        await page.waitForFunction(() => document.querySelector('#stage')?.textContent?.includes('Loaded'))
      }
      await matchScreenshot(page.locator('#stage'), name, TOLERANCE)
    })
  }
})
