import { describe, expect, test } from 'bun:test'
import { lintCases } from './complianceTestUtils'

describe('noTestTimeout', () => {
  const cases = lintCases('noTestTimeout', 'fixture.test.ts', [
    {
      code: 'import { test } from \'bun:test\'\ntest(\'slow\', () => {}, 1_000)',
      expected: 1,
      name: 'reports a short numeric test timeout',
    },
    {
      code: 'import { test } from \'bun:test\'\ntest(\'slow\', () => {}, 30_000)',
      expected: 1,
      name: 'reports a long numeric test timeout',
    },
    {
      code: [
        'import { test } from \'bun:test\'',
        'const TIMEOUT = 150_000',
        'test(\'slow\', () => {}, TIMEOUT)',
      ].join('\n'),
      expected: 1,
      name: 'reports a shared timeout constant',
    },
    {
      code: 'import { test } from \'bun:test\'\ntest(\'slow\', () => {}, { timeout: 1_000 })',
      expected: 1,
      name: 'reports a test options object timeout',
    },
    {
      code: 'import { test } from \'bun:test\'\ntest.each([1]) (\'slow\', () => {}, TIMEOUT)',
      expected: 1,
      name: 'reports a selected test timeout',
    },
    {
      code: 'import { beforeAll } from \'bun:test\'\nbeforeAll(() => {}, 1_000)',
      expected: 1,
      name: 'reports a test hook timeout',
    },
    {
      code: 'import { setDefaultTimeout } from \'bun:test\'\nsetDefaultTimeout(1_000)',
      expected: 1,
      name: 'reports setDefaultTimeout',
    },
    {
      code: 'import { expect } from \'bun:test\'\nexpect(true, 1_000)',
      expected: 1,
      name: 'reports the second expect argument',
    },
    {
      code: 'import { expect } from \'bun:test\'\nexpect(true, result.output)',
      expected: 0,
      name: 'allows a custom expect failure message',
    },
    {
      code: 'import { expect } from \'bun:test\'\nexpect(true, \'message\', 1_000)',
      expected: 1,
      name: 'reports a third-position expect timeout',
    },
    {
      code: 'test(\'slow\', () => {}, 1_000)',
      expected: 1,
      name: 'reports a global test timeout',
    },
    {
      code: 'import { test } from \'bun:test\'\ntest(\'fast\', () => {})',
      expected: 0,
      name: 'allows a test without a timeout',
    },
    {
      code: 'import { test } from \'bun:test\'\ntest(\'slow\', () => {}, { retry: 2 })',
      expected: 0,
      name: 'allows test options without a timeout',
    },
    {
      code: 'import { test } from \'bun:test\'\ntest(\'slow\', () => {}, undefined)',
      expected: 0,
      name: 'allows explicit undefined test options',
    },
    {
      code: 'await page.waitForFunction(() => true, undefined, { timeout: 30_000 })',
      expected: 0,
      name: 'allows an unrelated timeout option',
    },
    {
      code: 'const test = () => {}\ntest(\'slow\', () => {}, 30_000)',
      expected: 0,
      name: 'allows a local helper named test',
    },
    {
      code: 'import { test } from \'basis/testing\'\ntest(\'slow\', () => {}, 1_000)',
      expected: 1,
      name: 'reports a Basis test timeout',
    },
    {
      code: 'import { it } from \'basis/testing\'\nit(\'slow\', () => {}, 1_000)',
      expected: 1,
      name: 'reports a Basis it timeout',
    },
    {
      code: [
        'import { test as basisTest } from \'basis/testing\'',
        'basisTest(\'slow\', () => {}, 1_000)',
      ].join('\n'),
      expected: 1,
      name: 'reports an aliased Basis test timeout',
    },
    {
      code: [
        'import * as testing from \'basis/testing\'',
        'testing.e2e(\'slow\', () => {}, { timeout: 1_000 })',
      ].join('\n'),
      expected: 1,
      name: 'reports a namespaced Basis e2e timeout',
    },
    {
      code: [
        'import { test } from \'basis/testing\'',
        'test(\'slow\', () => {}, { ...{ timeout: 1_000 } })',
      ].join('\n'),
      expected: 1,
      name: 'reports a timeout hidden in an object spread',
    },
    {
      code: [
        'import { waitFor } from \'basis/testing\'',
        'await waitFor(() => value, { timeout: 1_000 })',
      ].join('\n'),
      expected: 0,
      name: 'does not duplicate the dedicated waitFor rule',
    },
  ])
  test.each(cases)('$name', ({ expected, messages }) => {
    expect(messages).toHaveLength(expected)
    if (expected) {
      expect(messages[0]?.messageId).toBe('noTestTimeout')
      expect(messages[0]?.message).toContain('Test timeout override')
    }
  })
})
