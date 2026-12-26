import { describe, expect, test } from 'bun:test'
import { lintCases } from './complianceTestUtils'

describe('noDirectBrowserLifecycle', () => {
  const cases = lintCases('noDirectBrowserLifecycle', 'fixture.test.ts', [
    {
      code: 'import { chromium } from \'playwright\'\nawait chromium.launch()',
      expected: 1,
      name: 'reports chromium.launch',
    },
    {
      code: 'import { chromium as browser } from \'playwright\'\nawait browser.launch()',
      expected: 1,
      name: 'reports an aliased browser launcher',
    },
    {
      code: 'import * as playwright from \'playwright\'\nawait playwright.firefox.launch()',
      expected: 1,
      name: 'reports a namespace browser launcher',
    },
    {
      code: 'import { webkit } from \'playwright-core\'\nawait webkit.connect(\'ws://localhost\')',
      expected: 1,
      name: 'reports webkit.connect',
    },
    {
      code: 'import { chromium } from \'playwright\'\nawait chromium.connectOverCDP(\'http://localhost\')',
      expected: 1,
      name: 'reports connectOverCDP',
    },
    {
      code: 'import { chromium } from \'playwright\'\nawait chromium.launchPersistentContext(\'/tmp/profile\')',
      expected: 1,
      name: 'reports launchPersistentContext',
    },
    {
      code: 'const { chromium } = require(\'playwright\')\nawait chromium.launch()',
      expected: 1,
      name: 'reports a destructured require',
    },
    {
      code: 'await require(\'playwright\').chromium.launch()',
      expected: 1,
      name: 'reports a member require',
    },
    {
      code: [
        'import { chromium } from \'playwright\'',
        'const launch = chromium.launch',
        'await launch()',
      ].join('\n'),
      expected: 1,
      name: 'reports an aliased lifecycle method',
    },
    {
      code: [
        'import { chromium } from \'playwright\'',
        'const { launch } = chromium',
        'await launch()',
      ].join('\n'),
      expected: 1,
      name: 'reports destructuring the lifecycle method',
    },
    {
      code: 'import puppeteer from \'puppeteer\'\nawait puppeteer.launch()',
      expected: 1,
      name: 'reports puppeteer.launch',
    },
    {
      code: 'Bun.spawn([\'bunx\', \'playwright\', \'run-server\'])',
      expected: 1,
      name: 'reports a Playwright run-server process',
    },
    {
      code: 'import { runAsync } from \'basis/utilities\'\nrunAsync(\'npx\', [\'playwright\', \'run-server\'])',
      expected: 1,
      name: 'reports a Playwright run-server through the Basis runner',
    },
    {
      code: 'import type { Page } from \'playwright\'\nconst page: Page | null = null',
      expected: 0,
      name: 'allows type-only Playwright imports',
    },
    {
      code: [
        'import { withServer } from \'basis/testing\'',
        'await withServer({ visit: async ({ page }) => page.goto(\'/\') })',
      ].join('\n'),
      expected: 0,
      name: 'allows the Basis server fixture',
    },
  ])
  test.each(cases)('$name', ({ expected, messages }) => {
    expect(messages).toHaveLength(expected)
    if (expected) {
      expect(messages[0]?.messageId).toBe('noDirectBrowserLifecycle')
      expect(messages[0]?.message).toContain('e2e()')
    }
  })
})
