import { expect } from 'bun:test'
import { describe, e2e } from '../../../testing'

describe('overlay real browser', () => {
  e2e('mounts native modal chrome that stays in the viewport while the page scrolls', async ({ browser }) => {
    await browser.visit('/overlay', async page => {
      await page.locator('#open-basic').click()

      const dialog = page.locator('dialog.dialog.component')
      await dialog.waitFor()

      expect(await dialog.evaluate(element => (element as HTMLDialogElement).open)).toBe(true)
      expect(await page.evaluate(() => document.activeElement?.closest('dialog') !== null)).toBe(true)

      const bounds = await dialog.evaluate(element => {
        window.scrollTo(0, 900)
        const rect = element.getBoundingClientRect()
        return { bottom: rect.bottom, top: rect.top, viewport: window.innerHeight }
      })

      expect(bounds.top).toBeGreaterThanOrEqual(0)
      expect(bounds.bottom).toBeLessThanOrEqual(bounds.viewport)

      await page.keyboard.press('Escape')
      await page.waitForFunction(() => !document.querySelector('dialog'))

      const events = await page.evaluate(() => window.__overlayEvents ?? [])
      expect(events.filter(event => event === 'basic:dismissing')).toHaveLength(1)
      expect(events).toContain('basic:false')
    })
  })

  e2e('keeps the mobile form and footer visible when only the visual viewport shrinks', async ({ browser }) => {
    await browser.visit('/overlay', {
      init: page => page.addInitScript(() => {
        // Exercise the keyboard-only viewport signals without claiming a physical software keyboard.
        const viewport = Object.assign(new EventTarget(), {
          height: 740, offsetLeft: 0, offsetTop: 0, width: 390,
        })
        Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport })
      }),
      viewport: { height: 740, width: 390 },
    }, async page => {
      await page.locator('#open-keyboard').click()
      const dialog = page.locator('dialog')
      await dialog.waitFor()
      expect(await dialog.boundingBox()).toEqual({ height: 740, width: 390, x: 0, y: 0 })
      const input = dialog.getByLabel('Final field')
      await input.focus()
      await page.evaluate(() => {
        const viewport = window.visualViewport
        Object.assign(viewport, { height: 330, offsetTop: 120 })
        viewport?.dispatchEvent(new Event('resize'))
        viewport?.dispatchEvent(new Event('scroll'))
      })
      await page.waitForFunction(() => {
        const rect = document.querySelector('dialog')?.getBoundingClientRect()
        return rect?.height === 330 && rect?.top === 120
      })
      expect(await dialog.boundingBox()).toEqual({ height: 330, width: 390, x: 0, y: 120 })
      const body = dialog.locator(':scope > section')
      const footer = dialog.locator(':scope > footer')
      expect(await body.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true)
      expect((await footer.boundingBox()).y + (await footer.boundingBox()).height).toBeLessThanOrEqual(450)
      const field = await input.boundingBox()
      const bodyBounds = await body.boundingBox()
      expect(field.y).toBeGreaterThanOrEqual(bodyBounds.y)
      expect(field.y + field.height).toBeLessThanOrEqual(bodyBounds.y + bodyBounds.height)
      await input.fill('Still editable')
      expect(await input.inputValue()).toBe('Still editable')
      // Tap Done before restoring the simulated keyboard-height viewport.
      await footer.getByRole('button', { name: 'Done' }).click()
      await page.waitForFunction(() => !document.querySelector('dialog'))
      expect(await page.evaluate(() => document.activeElement?.id)).toBe('open-keyboard')
      expect(await page.evaluate(() => window.__overlayEvents)).toContain('keyboard:true')
    })
  })

  e2e('replaces the unavailable mobile backdrop dismissal with a guarded Close action', async ({ browser }) => {
    await browser.visit('/overlay', { viewport: { height: 740, width: 390 } }, async page => {
      await page.locator('#open-bare').click()
      const dialog = page.locator('dialog')
      const close = dialog.getByRole('button', { name: 'Close' })
      await close.waitFor()
      expect(await dialog.boundingBox()).toEqual({ height: 740, width: 390, x: 0, y: 0 })
      await close.click()
      await page.waitForFunction(() => {
        const dismissals = window.__overlayEvents?.filter(event => event === 'bare:dismissing')
        return dismissals?.length === 1
      })
      expect(await dialog.count()).toBe(1)
      await close.click()
      await page.waitForFunction(() => !document.querySelector('dialog'))
      expect(await page.evaluate(() => window.__overlayEvents)).toContain('bare:false')
      expect(await page.evaluate(() => document.activeElement?.id)).toBe('open-bare')
    })
    await browser.visit('/overlay', async page => {
      await page.locator('#open-bare').click()
      const dialog = page.locator('dialog')
      await dialog.waitFor()
      expect(await dialog.getByRole('button', { name: 'Close' }).count()).toBe(0)
      await page.mouse.click(4, 4)
      await page.waitForFunction(() => {
        const dismissals = window.__overlayEvents?.filter(event => event === 'bare:dismissing')
        return dismissals?.length === 1
      })
      expect(await dialog.count()).toBe(1)
      await page.mouse.click(4, 4)
      await page.waitForFunction(() => !document.querySelector('dialog'))
      expect(await page.evaluate(() => window.__overlayEvents)).toContain('bare:false')
    })
  })

  e2e('routes backdrop clicks through the dismissal guard without dismissing inside clicks', async ({ browser }) => {
    await browser.visit('/overlay', async page => {
      await page.click('#open-basic')
      await page.locator('dialog').waitFor()

      await page.mouse.click(4, 4)
      await page.waitForFunction(() => !document.querySelector('dialog'))

      const events = await page.evaluate(() => window.__overlayEvents ?? [])
      expect(events.filter(event => event === 'basic:dismissing')).toHaveLength(1)

      await page.click('#open-basic')
      await page.locator('dialog').waitFor()
      await page.click('#basic-content')

      expect(await page.locator('dialog').count()).toBe(1)

      await page.locator('dialog button:has-text("Cancel")').click()
      await page.waitForFunction(() => !document.querySelector('dialog'))
    })
  })

  e2e('stacks a nested confirmation without deadlock and restores focus through the stack', async ({ browser }) => {
    await browser.visit('/overlay', async page => {
      await page.click('#open-nested')
      await page.waitForFunction(() => document.querySelectorAll('dialog').length === 1)

      const parent = page.locator('dialog').filter({ hasText: 'Parent dialog' })
      await parent.waitFor()
      await page.locator('#inner-focus').focus()
      await parent.locator('button:has-text("Close")').click()
      await page.waitForFunction(() => document.querySelectorAll('dialog').length === 2)

      expect(await page.locator('dialog').filter({ hasText: 'Discard changes?' }).count()).toBe(1)

      await page.keyboard.press('Escape')
      await page.waitForFunction(() => document.querySelectorAll('dialog').length === 1)
      expect(await page.locator('dialog').filter({ hasText: 'Parent dialog' }).count()).toBe(1)

      await page.locator('dialog button:has-text("Close")').click()
      await page.waitForFunction(() => document.querySelectorAll('dialog').length === 2)
      await page.locator('dialog button:has-text("Discard")').click()
      await page.waitForFunction(() => !document.querySelector('dialog'))

      expect(await page.evaluate(() => document.activeElement?.id)).toBe('open-nested')

      const events = await page.evaluate(() => window.__overlayEvents ?? [])
      expect(events).toContain('nested:false')
      expect(events).toContain('nested:true')
      expect(events).toContain('parent:dismissed')
    })
  })

  e2e('guards a dirty editor, retains its draft, and updates shell chrome without remounting', async ({ browser }) => {
    await browser.visit('/overlay', async page => {
      await page.click('#open-editor')
      await page.locator('dialog').waitFor()

      const input = page.locator('dialog input').first()
      await input.fill('Draft text')

      await page.evaluate(() => window.__overlayUpdateEditor?.())
      await page.waitForFunction(() => document.querySelector('dialog')?.textContent?.includes('Workspace draft'))

      expect(await input.inputValue()).toBe('Draft text')

      await input.focus()
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => document.querySelectorAll('dialog').length === 2)
      await page.locator('dialog button:has-text("Keep editing")').click()
      await page.waitForFunction(() => document.querySelectorAll('dialog').length === 1)

      expect(await input.inputValue()).toBe('Draft text')

      await input.focus()
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => document.querySelectorAll('dialog').length === 2)
      await page.locator('dialog button:has-text("Discard")').click()
      await page.waitForFunction(() => !document.querySelector('dialog'))

      const events = await page.evaluate(() => window.__overlayEvents ?? [])
      expect(events).toContain('editor:false')
    })
  })

  e2e('blocks Escape and Close while a persistent action is in flight', async ({ browser }) => {
    await browser.visit('/overlay', async page => {
      await page.click('#open-save')
      await page.locator('dialog').waitFor()

      await page.locator('dialog button:has-text("Save")').click()
      await page.keyboard.press('Escape')
      await page.locator('dialog button:has-text("Close")').click({ force: true })

      await page.waitForTimeout(50)
      expect(await page.locator('dialog').count()).toBe(1)

      await page.waitForFunction(() => window.__overlayEvents?.includes('save:end'))
      expect(await page.locator('dialog').count()).toBe(1)
      expect(await page.evaluate(() => window.__overlayEvents?.filter(event => event === 'save:start'))).toHaveLength(1)

      await page.locator('dialog button:has-text("Close")').click()
      await page.waitForFunction(() => !document.querySelector('dialog'))
    })
  })

  e2e('renders notifications independently without displacing a modal dialog', async ({ browser }) => {
    await browser.visit('/overlay', async page => {
      await page.click('#open-basic')
      const dialog = page.locator('dialog')
      await dialog.waitFor()

      await page.evaluate(() => window.__overlayNotify?.())
      const note = page.locator('aside.notification.component')
      await note.waitFor()

      expect(await note.textContent()).toContain('Background note')
      expect(await dialog.count()).toBe(1)
      expect(await dialog.evaluate(element => (element as HTMLDialogElement).open)).toBe(true)
      expect(await page.evaluate(() => document.activeElement?.closest('dialog') !== null)).toBe(true)

      await page.keyboard.press('Escape')
      await page.waitForFunction(() => !document.querySelector('dialog'))
    })
  })
})
