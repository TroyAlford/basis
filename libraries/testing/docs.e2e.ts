import { beforeAll, expect } from 'bun:test'
import { join } from 'node:path'
import type { Page } from 'playwright'
import { withPage } from './browser'
import { matchScreenshot } from './matchScreenshot'
import type { ServerHandle } from './server'
import { withServer } from './server'
import { describe, test } from './test'

const root = join(import.meta.dir, '..', '..')

/*
 * Docs code highlighting uses the locally pinned Shiki package and Mermaid
 * renders through beautiful-mermaid, so these browser visits require no live
 * external asset host.
 */
const NETWORK = {}

/**
 * Wait until every Code example and Markdown fence on the page has been
 * highlighted by Shiki.
 *
 * Code examples and fences render plain fallbacks until their Shiki runtime
 * resolves, so waiting for only the first highlighted block can catch a later
 * one still unhighlighted, which shortens the page and changes the full-page
 * snapshot.
 * @param page - The docs page to wait on.
 */
async function waitForHighlightedCode(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const codes = Array.from(document.querySelectorAll('.code.component'))
    const fences = document.querySelectorAll('.documentation-shell main pre:not(.shiki) > code')
    return document.querySelector('.documentation-shell main pre.shiki') !== null
      && codes.every(code => code.querySelector('pre.shiki') !== null)
      && fences.length === 0
  }, undefined, { timeout: 30_000 })
}

describe('testing/docs', () => {
  let app: ServerHandle

  beforeAll(async () => {
    app = await withServer({
      cwd: root,
      entry: './testing/docs/serve.ts',
      timeoutMs: 120_000,
    })
  })

  test('edits markup with Markdown shortcuts and switches between rich text and source', async () => {
    await app.visit('/components/lexical-editor', { ...NETWORK }, async page => {
      const editor = page.locator('.lexical-editor')
      const surface = editor.locator('[contenteditable="true"]')
      await surface.locator('p').last().click()
      await surface.locator('p').last().evaluate(element => {
        const selection = window.getSelection()
        selection?.selectAllChildren(element)
        selection?.collapseToEnd()
      })
      await page.keyboard.press('Enter')
      await page.keyboard.type('## Heading')
      await surface.locator('h2').last().waitFor()
      expect(await surface.locator('h2').last().textContent()).toBe('Heading')
      await editor.getByRole('button', { name: 'Source' }).click()
      const source = editor.locator('textarea')
      expect(await source.inputValue()).toContain('<h2>Heading</h2>')
      await source.fill('<p>Revised</p>')
      await editor.getByRole('button', { name: 'Rich text' }).click()
      await surface.getByText('Revised', { exact: true }).waitFor()
    })
  })

  test('changes actual container layouts independently of the browser viewport', async () => {
    await app.visit('/components/responsive', { ...NETWORK }, async page => {
      const css = page.locator('.responsive-demo.css-only')
      const rendered = page.locator('.responsive-demo.render-prop')
      const slider = page.getByRole('slider', { name: 'Container width' })
      const viewport = page.viewportSize()
      await page.waitForFunction(() => document.querySelector('.css-only')?.getAttribute('data-breakpoint') === 'wide')
      expect(await rendered.textContent()).toContain('Wide: full dashboard')
      expect(await css.evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').length)).toBe(3)

      await slider.press('Home')
      await page.waitForFunction(() => document.querySelector('.render-prop')?.textContent?.includes('Mobile:'))
      expect(await css.getAttribute('data-breakpoint')).toBe('mobile')
      expect(await css.evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').length)).toBe(1)

      // Changing only one element proves container-local rather than viewport-wide behavior.
      await css.evaluate(element => { (element as HTMLElement).style.width = '460px' })
      await page.waitForFunction(() => (
        document.querySelector('.css-only')?.getAttribute('data-breakpoint') === 'narrow'
      ))
      expect(await css.evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').length)).toBe(2)
      expect(await rendered.getAttribute('data-breakpoint')).toBe('mobile')
      expect(page.viewportSize()).toEqual(viewport)

      await slider.press('End')
      await page.waitForFunction(() => document.querySelector('.render-prop')?.textContent?.includes('Wide:'))
      expect(await css.getAttribute('data-breakpoint')).toBe('wide')
      expect(await css.evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').length)).toBe(3)
    })
  })

  test('sorts, filters and pages one Table while switching container layouts', async () => {
    await app.visit('/components/table', { ...NETWORK }, async page => {
      const demo = page.locator('[data-responsive-table-example]')
      const table = demo.locator('.table.editor.component')
      const rows = table.locator('tbody tr')
      const scroll = table.locator('.scroll')
      const toolbar = table.locator('.controls')
      const viewport = page.viewportSize()
      await page.evaluate(() => {
        window.addEventListener('error', event => {
          if (event.message.includes('ResizeObserver loop')) document.documentElement.dataset.resizeFeedback = 'true'
        })
      })
      await demo.scrollIntoViewIfNeeded()
      await page.waitForFunction(() => {
        const example = document.querySelector('[data-responsive-table-example] .table')
        const breakpoint = example?.getAttribute('data-breakpoint')
        return breakpoint === 'narrow' || breakpoint === 'wide'
      })
      expect(await table.locator('thead').isVisible()).toBe(true)
      await table.locator('th[data-field="power"]').click()
      expect(await rows.first().textContent()).toContain('West Crossing')
      await matchScreenshot(table, 'responsive data wide')
      await demo.getByRole('button', { exact: true, name: 'Mobile' }).click()
      await page.waitForFunction(() => (
        document.querySelector('[data-responsive-table-example] .table')?.getAttribute('data-breakpoint') === 'mobile'
      ))
      expect(await table.locator('thead').isVisible()).toBe(false)
      expect(await rows.first().textContent()).toContain('West Crossing')
      expect(await rows.first().evaluate(element => getComputedStyle(element).display)).toBe('flex')
      const controls = toolbar.locator('.toolbar.component > .track > .item')
      const overlap = await controls.evaluateAll(items => {
        const bounds = items.map(item => item.getBoundingClientRect())
        return Math.min(...bounds.map(rect => rect.bottom)) - Math.max(...bounds.map(rect => rect.top))
      })
      expect(overlap).toBeGreaterThan(0)
      await matchScreenshot(table, 'responsive data cards')
      const before = await toolbar.boundingBox()
      await scroll.evaluate(element => { element.scrollTop = 100 })
      expect(await scroll.evaluate(element => element.scrollTop)).toBeGreaterThan(0)
      expect(await toolbar.boundingBox()).toEqual(before)
      expect(await scroll.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
      const gear = table.getByRole('button', { name: 'Table settings' })
      await gear.click()
      const dialog = page.locator('dialog')
      const sort = dialog.locator('.dropdown-menu.component .trigger')
      expect(await sort.locator('svg.sort').getAttribute('data-direction')).toBe('asc')
      await sort.click()
      const menu = dialog.locator('.dropdown-menu.component [role="menu"]')
      const selectedField = menu.getByRole('menuitemradio', { exact: true, name: 'Power' })
      expect(await selectedField.getAttribute('aria-checked')).toBe('true')
      await sort.press('ArrowDown')
      const firstOption = menu.getByRole('menuitemradio', { exact: true, name: 'None' })
      expect(await firstOption.evaluate(item => item === document.activeElement)).toBe(true)
      await selectedField.click()
      await dialog.getByRole('radio', { name: 'Descending' }).check()
      expect(await sort.locator('svg.sort').getAttribute('data-direction')).toBe('desc')
      expect(await rows.first().textContent()).toContain('Hidden Vault')
      await dialog.getByLabel('Filter predicate').fill("faction ~= 'Explorers'")
      await matchScreenshot(dialog, 'responsive desktop settings')
      await dialog.getByRole('button', { name: 'Done' }).click()
      expect(await rows.count()).toBe(4)
      expect(await scroll.evaluate(element => element.scrollTop)).toBe(0)
      await demo.getByRole('button', { exact: true, name: 'Desktop' }).click()
      await page.waitForFunction(() => (
        document.querySelector('[data-responsive-table-example] .table')?.getAttribute('data-breakpoint') !== 'mobile'
      ))
      expect(await table.locator('thead').isVisible()).toBe(true)
      expect(await rows.count()).toBe(4)
      expect(page.viewportSize()).toEqual(viewport)
      expect(await page.locator('html').getAttribute('data-resize-feedback')).toBeNull()
    })
  })

  test('opens table configuration as a full-screen mobile dialog', async () => {
    await app.visit('/components/table', {
      init: page => page.addInitScript(() => {
        const viewport = Object.assign(new EventTarget(), { height: 650, offsetLeft: 0, offsetTop: 0, width: 390 })
        Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport })
      }),
      viewport: { height: 650, width: 390 },
    }, async page => {
      const table = page.locator('[data-responsive-table-example] .table.editor.component')
      const gear = table.getByRole('button', { name: 'Table settings' })
      await gear.click()
      const dialog = page.locator('dialog')
      await dialog.waitFor()
      const bounds = await dialog.boundingBox()
      expect(bounds).toEqual({ height: 650, width: 390, x: 0, y: 0 })
      await dialog.locator('.dropdown-menu.component .trigger').click()
      await dialog.getByRole('menuitemradio', { exact: true, name: 'Power' }).click()
      await dialog.getByRole('radio', { name: 'Descending' }).check()
      await matchScreenshot(dialog, 'mobile settings panel')
      expect(await dialog.locator('footer button').count()).toBe(1)
      const filter = dialog.getByLabel('Filter predicate')
      await filter.focus()
      await page.evaluate(() => {
        const viewport = window.visualViewport
        Object.assign(viewport, { height: 320, offsetTop: 110 })
        viewport?.dispatchEvent(new Event('resize'))
      })
      await page.waitForFunction(() => document.querySelector('dialog')?.getBoundingClientRect().height === 320)
      await filter.fill("faction = 'Explorers'")
      await matchScreenshot(dialog, 'mobile keyboard-height configuration')
      await dialog.getByRole('button', { name: 'Done' }).click()
      expect(await table.locator('tbody tr').count()).toBe(4)
      expect(await gear.evaluate(element => document.activeElement === element)).toBe(true)
    })
  })

  test('classifies and observes the border box rather than its interior', async () => {
    await app.visit('/components/responsive', { ...NETWORK }, async page => {
      const css = page.locator('.responsive-demo.css-only')
      await css.evaluate(element => {
        const { style } = element as HTMLElement
        style.width = '340px'
        style.padding = '10px'
        style.borderWidth = '1px'
      })
      await page.waitForFunction(() => (
        document.querySelector('.css-only')?.getAttribute('data-breakpoint') === 'mobile'
      ))
      expect(await css.evaluate(element => getComputedStyle(element).boxSizing)).toBe('border-box')
      expect(await css.evaluate(element => (element as HTMLElement).offsetWidth)).toBe(340)

      /*
       * The content box stays 318px wide while the border box crosses 360px.
       * A content-box observer or a clientWidth measurement cannot classify this correctly.
       */
      await css.evaluate(element => {
        const { style } = element as HTMLElement
        style.width = '380px'
        style.borderWidth = '21px'
      })
      await page.waitForFunction(() => (
        document.querySelector('.css-only')?.getAttribute('data-breakpoint') === 'narrow'
      ))
      expect(await css.evaluate(element => (element as HTMLElement).offsetWidth)).toBe(380)
      expect(await css.evaluate(element => element.clientWidth)).toBe(338)
      expect(await css.evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').length)).toBe(2)
    })
  })

  test('keeps documentation navigation and article content within a mobile viewport', async () => {
    await app.visit('/components/responsive', { viewport: { height: 650, width: 390 } }, async page => {
      const shell = page.locator('.documentation-shell')
      await page.waitForFunction(() => (
        document.querySelector('.documentation-shell')?.getAttribute('data-breakpoint') === 'mobile'
      ))
      const nav = await shell.locator('nav.links').boundingBox()
      const main = await shell.locator('main').boundingBox()
      expect(nav.x).toBe(0)
      expect(nav.width).toBeLessThanOrEqual(390)
      expect(main.x).toBe(0)
      expect(main.y).toBeGreaterThanOrEqual(nav.y + nav.height)
      expect(main.width).toBeLessThanOrEqual(390)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
      await shell.getByRole('link', { exact: true, name: 'Responsive' }).scrollIntoViewIfNeeded()
      expect(await shell.getByRole('link', { exact: true, name: 'Responsive' }).isVisible()).toBe(true)
    })
  })

  test('uses the registered article URL for fragments and leaves resources to the browser', async () => {
    await app.visit('/preview-fixture', { ...NETWORK }, async page => {
      const link = page.getByRole('link', { name: 'Read guide' })
      await link.hover()
      const fragment = page.getByRole('group', { name: 'Preview' }).getByRole('link', { name: 'Details' })
      expect(await fragment.getAttribute('href')).toBe('/published#details')
      await fragment.click()
      await page.waitForURL('**/published#details')
      const section = page.getByRole('link', { name: 'Jump to details' })
      await section.hover()
      await page.getByRole('group', { name: 'Preview' }).getByText('Detailed instructions.').waitFor()
      await page.keyboard.press('Escape')
      const resource = page.getByRole('link', { name: 'Health check' })
      const response = page.waitForResponse('**/api/health')
      await resource.click()
      expect((await response).status()).toBe(200)
      await page.waitForURL('**/api/health')
    })
  })

  test('ordinary Tab skips passive previews and Alt+Down opens an interactive preview', async () => {
    await app.visit('/components/link', { ...NETWORK }, async page => {
      const article = page.locator('main a[href="/installation"]').first()
      const section = page.locator('main a[href="/installation#host-capabilities"]')
      const panel = page.getByRole('group', { name: 'Preview' })
      await article.hover()
      await panel.waitFor()
      await article.focus()
      await page.keyboard.press('Tab')
      expect(await section.evaluate(el => el === document.activeElement)).toBe(true)
      await page.keyboard.press('Shift+Tab')
      expect(await article.evaluate(el => el === document.activeElement)).toBe(true)
      expect(await panel.count()).toBe(0)
      await page.keyboard.press('Alt+ArrowDown')
      await panel.waitFor()
      await page.keyboard.press('Tab')
      expect(await panel.evaluate(el => el.contains(document.activeElement))).toBe(true)
      await page.keyboard.press('Escape')
      expect(await article.evaluate(el => el === document.activeElement)).toBe(true)
      await page.keyboard.press('Enter')
      await page.waitForURL('**/installation')
    })
  })

  test('coarse pointers keep linked prose intact and tap once to navigate', async () => {
    await withPage(async page => {
      // eslint-disable-next-line @basis/no-direct-application-navigation -- This fixture needs a touch-enabled context.
      await page.goto(app.url + '/components/link')
      expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(true)
      const article = page.locator('main a[href="/installation"][aria-expanded]').first()
      await article.waitFor()
      const paragraph = article.locator('..')
      expect(await paragraph.locator('a').count()).toBe(2)
      expect(await paragraph.locator('button').count()).toBe(0)
      await article.tap()
      await page.waitForURL('**/installation')
    }, { context: { hasTouch: true } })
  })

  test('opens the guard demo from Link and resets the draft through its preview', async () => {
    await app.visit('/components/link', { ...NETWORK }, async page => {
      await page.getByRole('link', { name: 'Router guard demo' }).click()
      await page.waitForURL('**/components/router#guard-demo')
      const field = page.getByRole('textbox')
      await field.fill('draft value')
      await page.getByRole('link', { name: 'guard demo draft' }).hover()
      const panel = page.getByRole('group', { name: 'Preview' })
      await panel.getByText('draft value').waitFor()
      await panel.getByRole('button', { name: 'Reset draft' }).click()
      expect(await field.inputValue()).toBe('clean')
    })
  })

  test('previews an article and section, keeps the link interactive and navigates normally', async () => {
    await app.visit('/components/router', { ...NETWORK }, async page => {
      const article = page.getByRole('link', { exact: true, name: 'Installation' }).last()
      const section = page.getByRole('link', { exact: true, name: 'host capabilities' })
      const panel = page.getByRole('group', { name: 'Preview' })
      await waitForHighlightedCode(page)
      await article.hover()
      await panel.getByText('Installation', { exact: true }).waitFor()
      await section.hover()
      await panel.getByText('Host capabilities', { exact: true }).waitFor()
      expect(await panel.textContent()).toContain('static metadata')
      expect(await panel.locator('code').first().textContent()).toBe('PATH')
      await page.locator('[data-popup-anchor-point="top-start"][data-popup-arrow="true"]').waitFor()
      const bounds = await panel.boundingBox()
      expect(bounds.x).toBeGreaterThanOrEqual(0)
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(page.viewportSize().width)
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(page.viewportSize().height)
      await section.press('Alt+ArrowDown')
      await matchScreenshot(panel, 'section preview')
      await panel.getByRole('link', { name: 'Open link' }).hover()
      expect(await panel.isVisible()).toBe(true)
      await section.click()
      await page.waitForURL('**/installation#host-capabilities')
      await page.waitForFunction(() => {
        const heading = document.getElementById('host-capabilities')
        if (!heading) return false
        const { top } = heading.getBoundingClientRect()
        return top >= 0 && top < window.innerHeight
      })
    })
  })

  test('uses consistent sidebar links and previews the interactive page introduction', async () => {
    await app.visit('/components/button', { ...NETWORK }, async page => {
      const links = page.locator('nav.links .entries li > a')
      await links.first().waitFor()
      await page.locator('nav.links .entries li > a[aria-expanded]').first().waitFor()
      expect(await links.count()).toBe(await page.locator('nav.links .entries a').count())
      const article = links.filter({ hasText: 'Installation' })
      const component = page.locator('nav.links a[href="/components/button"]')
      const panel = page.getByRole('group', { name: 'Preview' })
      await component.hover()
      await panel.waitFor()
      expect(await panel.locator('.summary').textContent()).toBe(await page.locator('main p').first().textContent())
      await article.hover()
      await panel.getByText('Installation', { exact: true }).waitFor()
      await links.filter({ hasText: 'OAuth Preview' }).hover()
      await panel.getByText('OAuth browser preview', { exact: true }).waitFor()
      await page.locator('[data-popup-anchor-point="right"][data-popup-arrow="true"]').waitFor()
      expect(await panel.textContent()).toContain('controlled preview provider')
      await panel.getByRole('link', { name: 'Open link' }).hover()
      expect(await panel.isVisible()).toBe(true)
      expect(await links.evaluateAll(nodes => nodes.every(node => {
        const style = getComputedStyle(node)
        return style.display === 'block' && parseFloat(style.paddingLeft) > 0
      }))).toBe(true)
    })
  })

  test('previews the same article from a Markdown link and the sidebar', async () => {
    await app.visit('/server/authoring', { ...NETWORK }, async page => {
      const link = page.locator('main a[href="/server/schema"]')
      const panel = page.getByRole('group', { name: 'Preview' })
      await waitForHighlightedCode(page)
      await link.hover()
      await panel.waitFor()
      const excerpt = await panel.textContent()
      expect(excerpt).toContain('Schema Inspection & Planning')
      await page.locator('nav a[href="/server/schema"]').hover()
      await panel.waitFor()
      expect(await panel.textContent()).toBe(excerpt)
      await page.keyboard.press('Escape')
      await panel.waitFor({ state: 'detached' })
      await link.click()
      await page.waitForURL('**/server/schema')
    })
  })

  test('demonstrates both local and article help alongside a working field', async () => {
    await app.visit('/components/help', { ...NETWORK }, async page => {
      const input = page.getByPlaceholder('draft-slug')
      await input.fill('example-draft')
      const help = page.getByRole('button', { name: 'Help: String and naming' })
      await help.focus()
      await page.keyboard.press('Tab')
      expect(await input.evaluate(el => el === document.activeElement)).toBe(true)
      await page.keyboard.press('Shift+Tab')
      expect(await help.evaluate(el => el === document.activeElement)).toBe(true)
      expect(await page.getByRole('group', { name: 'Preview' }).count()).toBe(0)
      await page.keyboard.press('Enter')
      await page.getByText('String and naming', { exact: true }).waitFor()
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: 'Draft status' }).press('Space')
      await page.getByRole('group', { name: 'Preview' }).getByText('Save', { exact: true }).waitFor()
      expect(await input.inputValue()).toBe('example-draft')
      await page.keyboard.press('Escape')
      await page.locator('main a[href="/components/link"]').click()
      await page.waitForURL('**/components/link')
      await page.locator('main h1').filter({ hasText: 'Link' }).waitFor()
      await page.locator('main a[href="/installation#host-capabilities"]').hover()
      await page.getByRole('group', { name: 'Preview' }).getByText('Host capabilities', { exact: true }).waitFor()
    })
  })

  test('contextual help inside an editor leaves its draft and dialog intact', async () => {
    await app.visit('/components/dialog', { ...NETWORK }, async page => {
      await page.getByRole('button', { name: 'Dialog.editor (dirty guard)' }).click()
      const dialog = page.locator('dialog[open]')
      const input = dialog.getByPlaceholder('slug')
      await input.fill('draft-slug')
      const help = dialog.getByRole('button', { name: 'Help: String and naming' })
      const notes = dialog.getByRole('button', { name: 'Help: TextEditor' })
      await notes.press('Enter')
      await dialog.getByText('TextEditor', { exact: true }).waitFor()
      await page.keyboard.press('Escape')
      await help.press('Space')
      const article = dialog.getByRole('link', { name: 'Read more (new tab)' })
      await dialog.getByText('String and naming', { exact: true }).waitFor()
      await page.keyboard.press('Tab')
      expect(await article.evaluate(el => el === document.activeElement)).toBe(true)
      expect(await article.getAttribute('href')).toBe('/utilities#string-and-naming')
      expect(await article.getAttribute('target')).toBe('_blank')
      await page.keyboard.press('Escape')
      await article.waitFor({ state: 'detached' })
      expect(await help.evaluate(el => el === document.activeElement)).toBe(true)
      expect(await input.inputValue()).toBe('draft-slug')
    })
  })

  test('captures the Button examples', async () => {
    await app.visit('/components/button', { ...NETWORK }, async page => {
      await page.waitForSelector('.button-examples')
      await matchScreenshot(page.locator('.button-examples').first(), 'button examples', {
        maxDiffPixelRatio: 0.01,
      })

      const header = page.locator('nav.links > h1')
      await header.waitFor()
      expect(await header.locator('svg.basis-icon.component').count()).toBe(1)
      expect(await header.textContent()).toContain('Basis Docs')
      const before = await header.boundingBox()
      const entries = page.locator('nav.links > .entries')
      const beforeScroll = await entries.evaluate(el => el.scrollTop)
      await entries.evaluate(el => { el.scrollTop = el.scrollHeight })
      await page.waitForTimeout(100)
      expect(await entries.evaluate(el => el.scrollTop)).toBeGreaterThan(beforeScroll)
      expect((await header.boundingBox())?.y).toBe(before?.y)
    })
  })

  test('focuses the PopupMenu example, navigates it with arrows, and closes on Escape', async () => {
    await app.visit('/components/menu', { ...NETWORK }, async page => {
      const demo = page.locator('[data-popup-menu-demo]')
      const trigger = demo.locator('[data-popup-trigger]')
      await trigger.waitFor()
      await trigger.click()

      const menu = demo.locator('.popup-menu.component')
      const items = menu.locator('[role="menuitem"]')
      await items.first().waitFor()
      expect(await page.evaluate(() => document.activeElement?.textContent)).toBe('View Profile')
      expect(await items.first().evaluate(element => {
        const style = getComputedStyle(element)
        return { outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth }
      })).toEqual({ outlineStyle: 'solid', outlineWidth: '1px' })

      await page.keyboard.press('ArrowDown')
      expect(await page.evaluate(() => document.activeElement?.textContent)).toBe('Settings')
      await page.keyboard.press('ArrowUp')
      await page.keyboard.press('ArrowUp')
      expect(await page.evaluate(() => document.activeElement?.textContent)).toBe('Logout')

      await page.keyboard.press('Escape')
      await menu.waitFor({ state: 'detached' })
      expect(await page.evaluate(() => (
        document.activeElement?.hasAttribute('data-popup-trigger')
      ))).toBe(true)
    })
  })

  test('links documentation headings with hover-revealed kebab-case anchors', async () => {
    await app.visit('/icons', { ...NETWORK }, async page => {
      const heading = page.locator('main .content h2', { hasText: 'Usage Examples' }).first()
      await heading.waitFor()
      const anchor = heading.locator('a.heading-anchor')
      await anchor.waitFor()

      expect(await heading.getAttribute('id')).toBe('usage-examples')
      expect(await anchor.getAttribute('href')).toBe('#usage-examples')
      expect(await anchor.textContent()).toBe('#')
      expect(await anchor.evaluate(element => getComputedStyle(element).opacity)).toBe('0')

      await heading.hover()
      await page.waitForFunction(() => {
        const headings = Array.from(document.querySelectorAll('main .content h2'))
        const target = headings.find(element => element.id === 'usage-examples')
        const link = target?.querySelector('a.heading-anchor')
        return link ? getComputedStyle(link).opacity !== '0' : false
      })
      expect(Number(await anchor.evaluate(element => getComputedStyle(element).opacity))).toBeGreaterThan(0)
    })
  })

  test('a sidebar preview at the bottom edge leaves both scroll areas unchanged', async () => {
    await app.visit('/components/link', { ...NETWORK }, async page => {
      await waitForHighlightedCode(page)
      const link = page.locator('nav.links a[href="/react"][aria-expanded]')
      await link.waitFor()
      const before = await link.evaluate(async element => {
        await document.fonts.ready
        window.scrollTo(0, document.documentElement.scrollHeight)
        const entries = element.closest('.entries')
        entries.scrollTop += element.getBoundingClientRect().bottom - window.innerHeight + 1
        return [window.scrollY, document.documentElement.scrollHeight, entries.scrollTop]
      })
      await link.hover()
      const panel = page.getByRole('group', { name: 'Preview' })
      await panel.waitFor()
      await page.waitForFunction(() => document.querySelector<HTMLElement>('.preview-panel')?.style.top)
      const bounds = await panel.boundingBox()
      expect(bounds.y).toBeGreaterThanOrEqual(0)
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(page.viewportSize().height)
      expect(await link.evaluate(element => [
        window.scrollY,
        document.documentElement.scrollHeight,
        element.closest('.entries').scrollTop,
      ])).toEqual(before)
    })
  })

  test('resets document scroll on navigation and lets reload restore the reading position', async () => {
    await app.visit('/server/authorization', { ...NETWORK }, async page => {
      await waitForHighlightedCode(page)
      await page.evaluate(async () => {
        await document.fonts.ready
        window.scrollTo(0, document.documentElement.scrollHeight)
      })
      const bottom = await page.evaluate(() => window.scrollY)
      expect(bottom).toBeGreaterThan(0)
      // eslint-disable-next-line @basis/no-direct-application-navigation -- Reload needs the same history entry.
      await page.reload()
      await waitForHighlightedCode(page)
      await page.evaluate(async () => { await document.fonts.ready })
      await page.waitForFunction(() => window.scrollY > 0)
      expect(await page.evaluate(() => window.scrollY)).toBe(bottom)
      const schema = page.locator('main a[href="/server/schema"]')
      await schema.click()
      await page.waitForURL('**/server/schema')
      await page.locator('main h1').filter({ hasText: 'Schema Inspection & Planning' }).waitFor()
      expect(await page.evaluate(() => window.scrollY)).toBe(0)
    })
  })

  test('keeps and scrolls to a heading hash on page load', async () => {
    await app.visit('/icons#usage-examples', { ...NETWORK }, async page => {
      await page.waitForFunction(() => {
        const target = document.getElementById('usage-examples')
        if (!target) return false
        const rect = target.getBoundingClientRect()
        return location.hash === '#usage-examples'
          && rect.top >= 0
          && rect.top < window.innerHeight
      })
      expect(await page.evaluate(() => location.hash)).toBe('#usage-examples')
    })
  })

  test('follows the system color scheme and toggles the theme page presets', async () => {
    await app.visit('/components/theme', {
      ...NETWORK,
      init: page => page.emulateMedia({ colorScheme: 'dark' }),
    }, async page => {
      await page.waitForSelector('.option-group')

      // The unnamed root Theme follows the emulated system preference.
      expect(await page.evaluate(() => (
        getComputedStyle(document.body).getPropertyValue('--basis-color-background').trim()
      ))).toBe('#080a0dff')
      expect(await page.evaluate(() => document.body.dataset.theme ?? null)).toBeNull()

      // The page toggle applies the named light preset, including the shell nav.
      await page.locator('button.toggle', { hasText: 'Light' }).click()
      await page.waitForFunction(() => document.body.dataset.theme === 'light')
      expect(await page.evaluate(() => (
        getComputedStyle(document.body).getPropertyValue('--basis-color-background').trim()
      ))).toBe('#ffffffff')
      expect(await page.evaluate(() => (
        getComputedStyle(document.querySelector('nav.links')).backgroundColor
      ))).toBe('rgb(248, 249, 250)')
      await waitForHighlightedCode(page)
      expect(await page.evaluate(() => (
        getComputedStyle(document.querySelector('.code.component pre')).backgroundColor
      ))).toBe('rgb(13, 17, 23)')

      // The dark preset switches the shell, controls, and their text together.
      await page.locator('button.toggle', { hasText: 'Dark' }).click()
      await page.waitForFunction(() => document.body.dataset.theme === 'dark')
      expect(await page.evaluate(() => (
        getComputedStyle(document.body).getPropertyValue('--basis-color-surface').trim()
      ))).toBe('#11151aff')
      expect(await page.evaluate(() => (
        getComputedStyle(document.querySelector('nav.links')).backgroundColor
      ))).toBe('rgb(20, 26, 32)')
      expect(await page.evaluate(() => {
        const link = document.querySelector('nav.links a')
        return {
          background: getComputedStyle(document.querySelector('nav.links')).backgroundColor,
          color: getComputedStyle(link).color,
        }
      })).toEqual({ background: 'rgb(20, 26, 32)', color: 'rgb(243, 245, 247)' })
      expect(await page.locator('button.toggle', { hasText: 'Dark' }).getAttribute('aria-pressed')).toBe('true')
      expect(await page.evaluate(() => (
        getComputedStyle(document.querySelector('button.toggle')).color
      ))).toBe('rgb(243, 245, 247)')
      await waitForHighlightedCode(page)
      expect(await page.evaluate(() => ({
        code: getComputedStyle(document.querySelector('.code.component pre')).backgroundColor,
        input: getComputedStyle(document.querySelector('.text-editor.component')).backgroundColor,
      }))).toEqual({ code: 'rgb(17, 21, 26)', input: 'rgb(17, 21, 26)' })

      // Leaving the page cleans up the explicit override and returns to system.
      await page.locator('nav.links a', { hasText: 'Button' }).click()
      await page.waitForFunction(() => document.querySelector('main h1')?.textContent?.startsWith('Button'))
      expect(await page.evaluate(() => document.body.dataset.theme ?? null)).toBeNull()
      expect(await page.evaluate(() => (
        getComputedStyle(document.body).getPropertyValue('--basis-color-background').trim()
      ))).toBe('#080a0dff')
    })
  })

  test('highlights Markdown code fences and navigates away cleanly', async () => {
    const pageErrors: string[] = []
    await app.visit('/server/database', {
      ...NETWORK,
      init: page => page.on('pageerror', error => pageErrors.push(error.message)),
    }, async page => {
      await page.waitForFunction(() => (
        document.querySelectorAll('.documentation-shell main pre.shiki').length > 0
        && document.querySelectorAll('.documentation-shell main pre:not(.shiki) > code').length === 0
      ))
      expect(await page.locator('.documentation-shell main pre.shiki').count()).toBeGreaterThan(0)

      await page.locator('nav.links a', { hasText: 'Icons' }).click()
      await page.waitForFunction(() => document.querySelector('main h1')?.textContent?.startsWith('Icons'))
    })
    expect(pageErrors).toEqual([])
  })

  test('keeps the docs title fixed above a scrolling navigation and shows its icon', async () => {
    await app.visit('/components/button', { ...NETWORK }, async page => {
      const header = page.locator('nav.links > h1')
      await header.waitFor()

      expect(await header.locator('svg.basis-icon.component').count()).toBe(1)
      expect(await header.textContent()).toContain('Basis Docs')

      const before = await header.boundingBox()
      const entries = page.locator('nav.links > .entries')
      const beforeScroll = await entries.evaluate(el => el.scrollTop)
      await entries.evaluate(el => { el.scrollTop = el.scrollHeight })
      await page.waitForTimeout(100)
      const afterScroll = await entries.evaluate(el => el.scrollTop)
      const after = await header.boundingBox()

      expect(afterScroll).toBeGreaterThan(beforeScroll)
      expect(after?.y).toBe(before?.y)
    })
  })

  test('captures table pinned columns and header actions at a narrow width', async () => {
    await app.visit('/components/table', { ...NETWORK }, async page => {
      const narrow = page.locator('[data-table-header-example]')
      await narrow.waitFor()
      await narrow.locator('.table.component').waitFor()
      await waitForHighlightedCode(page)
      await page.waitForTimeout(100)
      await matchScreenshot(narrow, 'narrow pinned header actions', {
        maxDiffPixelRatio: 0.02,
      })

      const example = page.locator('[data-table-selection-example]')
      await example.waitFor()
      const table = example.locator('.table.component')
      await table.waitFor()
      await waitForHighlightedCode(page)
      const checkbox = example.locator('tbody input[type="checkbox"]').first()
      await checkbox.focus()
      expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('INPUT')
      await page.keyboard.press('Space')
      await page.waitForFunction(() => (
        document.querySelector('[data-table-selection-example] strong')?.textContent === '1 selected'
      ))
      expect(await checkbox.isChecked()).toBe(true)
      await checkbox.focus()
      await page.keyboard.press('Space')
      await page.waitForFunction(() => (
        document.querySelector('[data-table-selection-example] strong')?.textContent === '0 selected'
      ))
      expect(await checkbox.isChecked()).toBe(false)
      const rows = example.locator('tbody .checkbox-editor')
      await rows.nth(0).click()
      await rows.nth(1).click()
      await table.evaluate(element => {
        const notes = element.querySelector('th[data-field="notes"]') as HTMLElement
        const name = element.querySelector('th[data-field="name"]') as HTMLElement
        const selection = element.querySelector('th[data-field="__selection__"]') as HTMLElement
        const notesLeft = notes.getBoundingClientRect().left -
          element.getBoundingClientRect().left +
          element.scrollLeft
        element.scrollLeft = notesLeft - name.offsetWidth - selection.offsetWidth
      })
      await page.waitForTimeout(100)
      await matchScreenshot(example, 'selection pinned', {
        maxDiffPixelRatio: 0.02,
      })

    })
  })

  test('captures the icon grid', async () => {
    await app.visit('/icons', { ...NETWORK }, async page => {
      await page.waitForSelector('.icon-grid')
      await matchScreenshot(page.locator('.icon-grid'), 'icon grid', {
        maxDiffPixelRatio: 0.01,
      })
      await releaseShell(page)
      await waitForHighlightedCode(page)
      await matchScreenshot(page, 'full page', {
        maxDiffPixelRatio: 0.02,
      })
    })
  })

  /*
   * The Popup boundary example anchors the same tooltip in two panes: one clips
   * to the viewport only, the other names the pane as its boundary. The capture
   * is the visual contract for flip-and-shift against a scrolling container.
   */
  test('flips a Popup inside its clipping boundary', async () => {
    await app.visit('/mixins', { ...NETWORK }, async page => {
      await page.waitForSelector('.popup-boundary-example button')
      await matchScreenshot(page.locator('.popup-boundary-example'), 'popup boundary', {
        maxDiffPixelRatio: 0.02,
      })
    })
  })

  /*
   * Each Tooltip boundary scenario anchors an always-visible tooltip near a
   * different edge of a pane named as its boundary, so the snapshots cover flip
   * in every direction plus shift with an off-center arrow.
   */
  test('constrains tooltips to a boundary in every direction', async () => {
    await app.visit('/components/tooltip', { ...NETWORK }, async page => {
      await page.waitForSelector('.tooltip-boundary-examples')
      const scenarios = [
        ['top', 'top edge'],
        ['bottom', 'bottom edge'],
        ['left', 'left edge'],
        ['right', 'right edge'],
        ['top-right', 'top right shift'],
        ['bottom-left', 'bottom left shift'],
      ] as const
      for (const [scenario, hint] of scenarios) {
        await matchScreenshot(page.locator(`[data-tooltip-scenario="${scenario}"]`), hint, {
          maxDiffPixelRatio: 0.02,
        })
      }
    })
  })

  /*
   * The AutoComplete dropdown is promoted to the browser top layer, so these
   * assert the sizing contract Basis owns: it matches its editor, stays within
   * the viewport, wraps rich option content, and follows a named theme.
   */
  test('aligns the AutoComplete dropdown to its editor', async () => {
    await app.visit('/components/auto-complete', { ...NETWORK }, async page => {
      const search = page.locator('.auto-complete').first()
      const input = search.locator('input')
      const menu = search.locator('.popup-menu')

      // Shiki replaces fallback code blocks asynchronously; let that layout settle first.
      await waitForHighlightedCode(page)
      // Keep the available menu height independent of the preceding docs content.
      await input.evaluate(async element => {
        await document.fonts.ready
        element.scrollIntoView({ block: 'center' })
      })
      await input.click()
      await input.fill('a')
      await page.waitForSelector('.auto-complete .popup-menu .menu-item.component')

      // Matches the editor width and stays within the viewport.
      const editor = await search.locator('.text-editor').boundingBox()
      const box = await menu.boundingBox()
      const viewportHeight = await page.evaluate(() => innerHeight)
      expect(Math.abs((box?.width ?? 0) - (editor?.width ?? 0))).toBeLessThanOrEqual(2)
      expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(viewportHeight)

      /*
       * Real wrapping: narrow the editor so a rich option cannot fit on one
       * line, then prove it wraps (no horizontal overflow, more than one line)
       * rather than asserting the declaration alone.
       */
      await page.addStyleTag({ content: '.auto-complete { width: 160px; }' })
      await page.waitForTimeout(150)
      const wrapped = await menu.locator('.menu-item.component').first().evaluate(el => ({
        clientWidth: el.clientWidth,
        height: el.getBoundingClientRect().height,
        lineHeight: Number.parseFloat(getComputedStyle(el).lineHeight),
        overflow: el.scrollWidth - el.clientWidth,
      }))
      expect(wrapped.overflow).toBeLessThanOrEqual(1)
      expect(wrapped.height).toBeGreaterThan(wrapped.lineHeight * 1.8)

      /*
       * Combobox semantics: the input owns the combobox role and controls a
       * listbox whose children are options. The active-descendant transition is
       * asserted after the snapshots so moving focus cannot change the captured
       * pixels.
       */
      expect(await input.getAttribute('role')).toBe('combobox')
      expect(await input.getAttribute('aria-expanded')).toBe('true')
      expect(await input.getAttribute('aria-autocomplete')).toBe('list')
      expect(await menu.getAttribute('role')).toBe('listbox')
      expect(await input.getAttribute('aria-controls')).toBe(await menu.getAttribute('id'))
      expect(await menu.locator('[role="option"]').count()).toBeGreaterThan(0)

      /*
       * Deterministic visual contract for the open dropdown (light). Text
       * anti-aliasing differs across machines, so allow the same budget the
       * other docs snapshots use.
       */
      await matchScreenshot(menu, 'open dropdown', { maxDiffPixelRatio: 0.02 })

      /*
       * The surface follows a named theme applied to a descendant. The theme is
       * injected because the docs app is light-only; the point is the token
       * flowing from the [data-theme] ancestor into the top-layer popup.
       */
      await page.addStyleTag({
        content: [
          ':root [data-theme="verify"] {',
          '  --basis-color-border: #444444;',
          '  --basis-color-surface-elevated: #000000;',
          '  --basis-color-foreground: #ffffff;',
          '}',
        ].join(' '),
      })
      await page.evaluate(() => document.querySelector('.auto-complete')?.setAttribute('data-theme', 'verify'))
      const background = await menu.evaluate(el => getComputedStyle(el).backgroundColor)
      expect(background).toBe('rgb(0, 0, 0)')
      await matchScreenshot(menu, 'open dropdown dark', { maxDiffPixelRatio: 0.02 })

      /*
       * Active-descendant focus model: options leave the Tab sequence and DOM
       * focus stays on the combobox while ArrowDown/ArrowUp move the active
       * option.
       */
      const optionTabIndexes = await menu.locator('[role="option"]').evaluateAll(
        elements => elements.map(element => element.getAttribute('tabindex')),
      )
      expect(optionTabIndexes.every(value => value === '-1')).toBe(true)

      await input.press('ArrowDown')
      await page.waitForFunction(() => (
        document.querySelector('.auto-complete input')?.getAttribute('aria-activedescendant') !== null
      ))
      const activeId = await input.getAttribute('aria-activedescendant')
      const optionIds = await menu.locator('[role="option"]').evaluateAll(
        elements => elements.map(element => element.id),
      )
      expect(optionIds).toContain(activeId)
      expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('INPUT')

      await input.press('ArrowDown')
      expect(await input.getAttribute('aria-activedescendant')).not.toBe(activeId)
      expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('INPUT')

      await input.press('ArrowUp')
      expect(await input.getAttribute('aria-activedescendant')).toBe(activeId)
      expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('INPUT')

      // Escape closes the listbox and keeps focus on the combobox.
      await input.press('Escape')
      await page.waitForFunction(() => document.querySelector('.auto-complete [role="listbox"]') === null)
      expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('INPUT')

      // Enter activates the active option and keeps focus on the combobox.
      await input.click()
      await input.press('ArrowDown')
      await input.press('Enter')
      await page.waitForFunction(() => document.querySelector('.auto-complete [role="listbox"]') === null)
      expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('INPUT')
    })
  })

  /**
   * Include the full sidebar with the document in full-page captures.
   * @param page - The documentation page.
   */
  async function releaseShell(page: Page): Promise<void> {
    await page.addStyleTag({
      content: `
        .documentation-shell.component > nav.links {
          align-self: stretch;
          height: auto;
          overflow: visible;
          position: static;
        }
        .documentation-shell.component > nav.links > .entries { overflow: visible; }
      `,
    })
  }

  /*
   * The Mermaid gallery renders every supported diagram type from the page
   * theme; the capture is the visual contract for the themed output.
   */
  test('captures the Mermaid gallery', async () => {
    await app.visit('/components/mermaid', { ...NETWORK }, async page => {
      await page.waitForFunction(
        () => document.querySelectorAll('.mermaid-diagram .diagram svg').length >= 9,
        undefined,
        { timeout: 60_000 },
      )
      await waitForHighlightedCode(page)
      await releaseShell(page)
      await matchScreenshot(page, 'mermaid gallery', { maxDiffPixelRatio: 0.02 })

      await page.waitForFunction(
        () => document.querySelectorAll('[data-theme-example] .diagram svg').length >= 2,
        undefined,
        { timeout: 60_000 },
      )
      for (const example of ['default', 'named']) {
        await matchScreenshot(
          page.locator(`[data-theme-example="${example}"]`),
          example,
          { maxDiffPixelRatio: 0.02 },
        )
      }

      await page.waitForFunction(
        () => document.querySelectorAll('[data-diagram] .diagram svg').length >= 6,
        undefined,
        { timeout: 60_000 },
      )
      const diagrams = page.locator('[data-diagram]')
      const total = await diagrams.count()
      for (let index = 0; index < total; index += 1) {
        const diagram = diagrams.nth(index)
        const name = await diagram.getAttribute('data-diagram')
        await matchScreenshot(
          diagram.locator('.mermaid-diagram'),
          name ?? `diagram-${index}`,
          { maxDiffPixelRatio: 0.02 },
        )
      }
    })
  })

})
