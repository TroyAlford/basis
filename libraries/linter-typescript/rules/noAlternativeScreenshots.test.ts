import { describe, expect, test } from 'bun:test'
import { lintCases } from './complianceTestUtils'

describe('noAlternativeScreenshots', () => {
  const cases = lintCases('noAlternativeScreenshots', 'fixture.test.ts', [
    {
      code: 'await page.screenshot({ path: \'shot.png\' })',
      expected: 1,
      name: 'reports page.screenshot',
    },
    {
      code: 'await page[\'screenshot\']()',
      expected: 1,
      name: 'reports a bracketed screenshot call',
    },
    {
      code: 'await locator.screenshot()',
      expected: 1,
      name: 'reports locator.screenshot',
    },
    {
      code: 'await subject.screenshot({ path: \'shot.png\' })',
      expected: 1,
      name: 'reports subject.screenshot',
    },
    {
      code: 'await expect(page).toHaveScreenshot()',
      expected: 1,
      name: 'reports toHaveScreenshot',
    },
    {
      code: 'expect(image).toMatchImageSnapshot()',
      expected: 1,
      name: 'reports toMatchImageSnapshot',
    },
    {
      code: 'import pixelmatch from \'pixelmatch\'\npixelmatch(left, right, output, 10, 10)',
      expected: 1,
      name: 'reports pixelmatch',
    },
    {
      code: 'import { default as compare } from \'pixelmatch\'\ncompare(left, right, output, 10, 10)',
      expected: 1,
      name: 'reports an aliased pixelmatch',
    },
    {
      code: 'const pixelmatch = require(\'pixelmatch\')\npixelmatch(left, right, output, 10, 10)',
      expected: 1,
      name: 'reports a pixelmatch require',
    },
    {
      code: 'import { PNG } from \'pngjs\'\nnew PNG({ height: 10, width: 10 })',
      expected: 1,
      name: 'reports pngjs',
    },
    {
      code: 'import sharp from \'sharp\'\nsharp(\'shot.png\')',
      expected: 1,
      name: 'reports sharp',
    },
    {
      code: 'import looksSame from \'looks-same\'\nawait looksSame(left, right)',
      expected: 1,
      name: 'reports looks-same',
    },
    {
      code: 'import { toMatchImageSnapshot } from \'jest-image-snapshot\'\ntoMatchImageSnapshot()',
      expected: 1,
      name: 'reports jest-image-snapshot',
    },
    {
      code: 'import type { PNG } from \'pngjs\'\nconst image: PNG | null = null',
      expected: 0,
      name: 'allows type-only image imports',
    },
    {
      code: [
        'import { matchScreenshot } from \'basis/testing\'',
        'await matchScreenshot(page, \'home\')',
      ].join('\n'),
      expected: 0,
      name: 'allows the Basis matcher',
    },
    {
      code: 'expect(page.url()).toBe(\'http://localhost/\')',
      expected: 0,
      name: 'allows ordinary screenshot-free assertions',
    },
    {
      code: 'page.screenshot()\npage.screenshot()',
      expected: 2,
      name: 'preserves duplicate diagnostics at different locations',
    },
  ])
  test.each(cases)('$name', ({ expected, messages }) => {
    expect(messages).toHaveLength(expected)
    if (expected === 2) expect(messages.map(message => message.location)).toEqual(['1:1', '2:1'])
    if (expected) {
      expect(messages[0]?.messageId).toBe('noAlternativeScreenshots')
      expect(messages[0]?.message).toContain('matchScreenshot')
    }
  })
})
