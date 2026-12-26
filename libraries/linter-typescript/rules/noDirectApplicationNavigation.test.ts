import { describe, expect, test } from 'bun:test'
import { lintCases } from './complianceTestUtils'

describe('noDirectApplicationNavigation', () => {
  const cases = lintCases('noDirectApplicationNavigation', 'fixture.e2e.ts', [
    {
      code: 'await page.goto(\'/workspace\')',
      expected: 1,
      name: 'reports page.goto',
    },
    {
      code: 'await page.reload()',
      expected: 1,
      name: 'reports page.reload',
    },
    {
      code: 'await page.goBack()',
      expected: 1,
      name: 'reports page.goBack',
    },
    {
      code: 'await page.goForward()',
      expected: 1,
      name: 'reports page.goForward',
    },
    {
      code: 'await page[\'goto\'](\'/workspace\')',
      expected: 1,
      name: 'reports a computed navigation method',
    },
    {
      code: 'const current = page\nawait current.goto(\'/workspace\')',
      expected: 1,
      name: 'reports an aliased page',
    },
    {
      code: 'const { goto: navigate } = page\nawait navigate(\'/workspace\')',
      expected: 1,
      name: 'reports a destructured navigation alias',
    },
    {
      code: [
        'import { withServer } from \'basis/testing\'',
        'const app = await withServer({ entry: \'./serve.ts\' })',
        'await app.visit(\'/workspace\', async page => page.click(\'button\'))',
      ].join('\n'),
      expected: 0,
      name: 'allows app.visit',
    },
    {
      code: [
        'await app.visit(\'/workspace\', async page => {',
        '  await page.click(\'button\')',
        '  await page.locator(\'main\').isVisible()',
        '  await page.waitForURL(\'**/workspace\')',
        '})',
      ].join('\n'),
      expected: 0,
      name: 'allows interactions inside a visit',
    },
    {
      code: 'await cache.reload()',
      expected: 0,
      name: 'allows a non-navigation method named reload on another object',
    },
  ])
  test.each(cases)('$name', ({ expected, messages }) => {
    expect(messages).toHaveLength(expected)
    if (expected) {
      expect(messages[0]?.messageId).toBe('noDirectApplicationNavigation')
      expect(messages[0]?.message).toContain('browser.visit')
    }
  })
})
