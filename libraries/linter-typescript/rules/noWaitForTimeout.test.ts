import { describe, expect, test } from 'bun:test'
import { lintCases } from './complianceTestUtils'

describe('noWaitForTimeout', () => {
  const cases = lintCases('noWaitForTimeout', 'fixture.test.ts', [
    {
      code: [
        'import { waitFor } from \'basis/testing\'',
        'await waitFor(() => value, { timeout: 5_000 })',
      ].join('\n'),
      expected: 1,
      name: 'reports a named waitFor timeout override',
    },
    {
      code: [
        'import { waitFor } from \'basis/testing\'',
        'await waitFor(() => value, { timeout: 50 })',
      ].join('\n'),
      expected: 1,
      name: 'reports a short timeout override',
    },
    {
      code: [
        'import { waitFor as eventually } from \'basis/testing\'',
        'await eventually(() => value, { timeout: 5_000 })',
      ].join('\n'),
      expected: 1,
      name: 'reports an aliased waitFor timeout override',
    },
    {
      code: [
        'import * as testing from \'basis/testing\'',
        'await testing.waitFor(() => value, { timeout: 5_000 })',
      ].join('\n'),
      expected: 1,
      name: 'reports a namespace waitFor timeout override',
    },
    {
      code: [
        'const { waitFor: eventually } = require(\'basis/testing\')',
        'await eventually(() => value, { timeout: 5_000 })',
      ].join('\n'),
      expected: 1,
      name: 'reports a destructured require timeout override',
    },
    {
      code: [
        'import { waitFor } from \'basis/testing\'',
        'const options = { timeout: 5_000 }',
        'await waitFor(() => value, options)',
      ].join('\n'),
      expected: 1,
      name: 'reports a timeout stored in an options constant',
    },
    {
      code: [
        'import { waitFor } from \'basis/testing\'',
        'await waitFor(() => value, options)',
      ].join('\n'),
      expected: 1,
      name: 'reports an unresolvable options argument',
    },
    {
      code: [
        'import { waitFor as eventually } from \'basis/testing\'',
        'await eventually(() => value, { ...{ timeout: 10_000 } })',
      ].join('\n'),
      expected: 1,
      name: 'reports a timeout hidden in an object spread',
    },
    {
      code: [
        'import * as testing from \'basis/testing\'',
        'await testing.waitFor(() => value, { [\'timeout\']: 1_000 })',
      ].join('\n'),
      expected: 1,
      name: 'reports a statically computed timeout key',
    },
    {
      code: [
        'import { waitFor } from \'basis/testing\'',
        'await waitFor(() => value, { timeout: 50, ...{ timeout: 10_000 } })',
      ].join('\n'),
      expected: 1,
      name: 'reports a later spread override',
    },
    {
      code: [
        'import { waitFor } from \'basis/testing\'',
        'await waitFor(() => value, { ...options })',
      ].join('\n'),
      expected: 1,
      name: 'reports an opaque spread as a hidden override',
    },
    {
      code: [
        'import { waitFor } from \'basis/testing\'',
        'await waitFor(() => value, { [key]: 1 })',
      ].join('\n'),
      expected: 1,
      name: 'reports a dynamic computed key that could be timeout',
    },
    {
      code: 'import { waitFor } from \'basis/testing\'\nawait waitFor(() => value)',
      expected: 0,
      name: 'allows waitFor without options',
    },
    {
      code: [
        'import { waitFor } from \'basis/testing\'',
        'await waitFor(() => value, { interval: 10, maxAttempts: 3 })',
      ].join('\n'),
      expected: 0,
      name: 'allows options that do not set a timeout',
    },
    {
      code: [
        'import { waitFor } from \'basis/testing\'',
        'await waitFor(() => value, { ...{ interval: 10, maxAttempts: 3 } })',
      ].join('\n'),
      expected: 0,
      name: 'allows ordinary options carried through an object spread',
    },
    {
      code: [
        'import { waitFor } from \'basis/testing\'',
        'await waitFor(() => value, { [0]: 1 })',
      ].join('\n'),
      expected: 0,
      name: 'allows a computed non-string key that cannot be timeout',
    },
    {
      code: 'import { waitFor } from \'basis/testing\'\nawait waitFor(() => value, undefined)',
      expected: 0,
      name: 'allows explicit undefined options',
    },
    {
      code: 'const waitFor = () => {}\nawait waitFor(() => value, { timeout: 5_000 })',
      expected: 0,
      name: 'allows a local waitFor helper',
    },
    {
      code: 'await page.waitForFunction(() => true, undefined, { timeout: 30_000 })',
      expected: 0,
      name: 'allows a Playwright wait with its own timeout',
    },
  ])
  test.each(cases)('$name', ({ expected, messages }) => {
    expect(messages).toHaveLength(expected)
    if (expected) {
      expect(messages[0]?.messageId).toBe('noWaitForTimeout')
      expect(messages[0]?.message).toContain('waitFor timeout override')
    }
  })
})
