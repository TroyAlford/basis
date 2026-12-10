import { describe, expect, test } from 'bun:test'
import { lintRule } from './complianceTestUtils'

const lint = (code: string, filename = 'fixture.test.ts') => lintRule('noWaitForTimeout', code, filename)

const expectsReport = (code: string, filename = 'fixture.test.ts'): void => {
  const messages = lint(code, filename)
  expect(messages).toHaveLength(1)
  expect(messages[0]?.messageId).toBe('noWaitForTimeout')
  expect(messages[0]?.message).toContain('waitFor timeout override')
}

const expectsNoReport = (code: string, filename = 'fixture.test.ts'): void => {
  expect(lint(code, filename)).toHaveLength(0)
}

describe('noWaitForTimeout', () => {
  test('reports a named waitFor timeout override', () => {
    expectsReport([
      'import { waitFor } from \'basis/testing\'',
      'await waitFor(() => value, { timeout: 5_000 })',
    ].join('\n'))
  })

  test('reports a short timeout override', () => {
    expectsReport([
      'import { waitFor } from \'basis/testing\'',
      'await waitFor(() => value, { timeout: 50 })',
    ].join('\n'))
  })

  test('reports an aliased waitFor timeout override', () => {
    expectsReport([
      'import { waitFor as eventually } from \'basis/testing\'',
      'await eventually(() => value, { timeout: 5_000 })',
    ].join('\n'))
  })

  test('reports a namespace waitFor timeout override', () => {
    expectsReport([
      'import * as testing from \'basis/testing\'',
      'await testing.waitFor(() => value, { timeout: 5_000 })',
    ].join('\n'))
  })

  test('reports a destructured require timeout override', () => {
    expectsReport([
      'const { waitFor: eventually } = require(\'basis/testing\')',
      'await eventually(() => value, { timeout: 5_000 })',
    ].join('\n'))
  })

  test('reports a timeout stored in an options constant', () => {
    expectsReport([
      'import { waitFor } from \'basis/testing\'',
      'const options = { timeout: 5_000 }',
      'await waitFor(() => value, options)',
    ].join('\n'))
  })

  test('reports an unresolvable options argument', () => {
    expectsReport([
      'import { waitFor } from \'basis/testing\'',
      'await waitFor(() => value, options)',
    ].join('\n'))
  })

  test('reports a timeout hidden in an object spread', () => {
    expectsReport([
      'import { waitFor as eventually } from \'basis/testing\'',
      'await eventually(() => value, { ...{ timeout: 10_000 } })',
    ].join('\n'))
  })

  test('reports a statically computed timeout key', () => {
    expectsReport([
      'import * as testing from \'basis/testing\'',
      'await testing.waitFor(() => value, { [\'timeout\']: 1_000 })',
    ].join('\n'))
  })

  test('reports a later spread override', () => {
    expectsReport([
      'import { waitFor } from \'basis/testing\'',
      'await waitFor(() => value, { timeout: 50, ...{ timeout: 10_000 } })',
    ].join('\n'))
  })

  test('reports an opaque spread as a hidden override', () => {
    expectsReport([
      'import { waitFor } from \'basis/testing\'',
      'await waitFor(() => value, { ...options })',
    ].join('\n'))
  })

  test('reports a dynamic computed key that could be timeout', () => {
    expectsReport([
      'import { waitFor } from \'basis/testing\'',
      'await waitFor(() => value, { [key]: 1 })',
    ].join('\n'))
  })

  test('allows waitFor without options', () => {
    expectsNoReport('import { waitFor } from \'basis/testing\'\nawait waitFor(() => value)')
  })

  test('allows options that do not set a timeout', () => {
    expectsNoReport([
      'import { waitFor } from \'basis/testing\'',
      'await waitFor(() => value, { interval: 10, maxAttempts: 3 })',
    ].join('\n'))
  })

  test('allows ordinary options carried through an object spread', () => {
    expectsNoReport([
      'import { waitFor } from \'basis/testing\'',
      'await waitFor(() => value, { ...{ interval: 10, maxAttempts: 3 } })',
    ].join('\n'))
  })

  test('allows a computed non-string key that cannot be timeout', () => {
    expectsNoReport([
      'import { waitFor } from \'basis/testing\'',
      'await waitFor(() => value, { [0]: 1 })',
    ].join('\n'))
  })

  test('allows explicit undefined options', () => {
    expectsNoReport('import { waitFor } from \'basis/testing\'\nawait waitFor(() => value, undefined)')
  })

  test('allows a local waitFor helper', () => {
    expectsNoReport('const waitFor = () => {}\nawait waitFor(() => value, { timeout: 5_000 })')
  })

  test('allows a Playwright wait with its own timeout', () => {
    expectsNoReport('await page.waitForFunction(() => true, undefined, { timeout: 30_000 })')
  })
})
