import { describe, expect, test } from 'bun:test'
import { lintRule } from './complianceTestUtils'

const lint = (code: string) => lintRule('noTestTimeout', code, 'fixture.test.ts')

const expectsReport = (code: string): void => {
  const messages = lint(code)
  expect(messages).toHaveLength(1)
  expect(messages[0]?.messageId).toBe('noTestTimeout')
  expect(messages[0]?.message).toContain('Test timeout override')
}

const expectsNoReport = (code: string): void => {
  expect(lint(code)).toHaveLength(0)
}

describe('noTestTimeout', () => {
  test('reports a short numeric test timeout', () => {
    expectsReport('import { test } from \'bun:test\'\ntest(\'slow\', () => {}, 1_000)')
  })

  test('reports a long numeric test timeout', () => {
    expectsReport('import { test } from \'bun:test\'\ntest(\'slow\', () => {}, 30_000)')
  })

  test('reports a shared timeout constant', () => {
    expectsReport([
      'import { test } from \'bun:test\'',
      'const TIMEOUT = 150_000',
      'test(\'slow\', () => {}, TIMEOUT)',
    ].join('\n'))
  })

  test('reports a test options object timeout', () => {
    expectsReport('import { test } from \'bun:test\'\ntest(\'slow\', () => {}, { timeout: 1_000 })')
  })

  test('reports a selected test timeout', () => {
    expectsReport('import { test } from \'bun:test\'\ntest.each([1]) (\'slow\', () => {}, TIMEOUT)')
  })

  test('reports a test hook timeout', () => {
    expectsReport('import { beforeAll } from \'bun:test\'\nbeforeAll(() => {}, 1_000)')
  })

  test('reports setDefaultTimeout', () => {
    expectsReport('import { setDefaultTimeout } from \'bun:test\'\nsetDefaultTimeout(1_000)')
  })

  test('reports the second expect argument', () => {
    expectsReport('import { expect } from \'bun:test\'\nexpect(true, 1_000)')
  })

  test('allows a custom expect failure message', () => {
    expectsNoReport('import { expect } from \'bun:test\'\nexpect(true, result.output)')
  })

  test('reports a third-position expect timeout', () => {
    expectsReport('import { expect } from \'bun:test\'\nexpect(true, \'message\', 1_000)')
  })

  test('reports a global test timeout', () => {
    expectsReport('test(\'slow\', () => {}, 1_000)')
  })

  test('allows a test without a timeout', () => {
    expectsNoReport('import { test } from \'bun:test\'\ntest(\'fast\', () => {})')
  })

  test('allows test options without a timeout', () => {
    expectsNoReport('import { test } from \'bun:test\'\ntest(\'slow\', () => {}, { retry: 2 })')
  })

  test('allows explicit undefined test options', () => {
    expectsNoReport('import { test } from \'bun:test\'\ntest(\'slow\', () => {}, undefined)')
  })

  test('allows an unrelated timeout option', () => {
    expectsNoReport('await page.waitForFunction(() => true, undefined, { timeout: 30_000 })')
  })

  test('allows a local helper named test', () => {
    expectsNoReport('const test = () => {}\ntest(\'slow\', () => {}, 30_000)')
  })

  test('reports a Basis test timeout', () => {
    expectsReport('import { test } from \'basis/testing\'\ntest(\'slow\', () => {}, 1_000)')
  })

  test('reports a Basis it timeout', () => {
    expectsReport('import { it } from \'basis/testing\'\nit(\'slow\', () => {}, 1_000)')
  })

  test('reports an aliased Basis test timeout', () => {
    expectsReport([
      'import { test as basisTest } from \'basis/testing\'',
      'basisTest(\'slow\', () => {}, 1_000)',
    ].join('\n'))
  })

  test('reports a namespaced Basis e2e timeout', () => {
    expectsReport([
      'import * as testing from \'basis/testing\'',
      'testing.e2e(\'slow\', () => {}, { timeout: 1_000 })',
    ].join('\n'))
  })

  test('reports a timeout hidden in an object spread', () => {
    expectsReport([
      'import { test } from \'basis/testing\'',
      'test(\'slow\', () => {}, { ...{ timeout: 1_000 } })',
    ].join('\n'))
  })

  test('does not duplicate the dedicated waitFor rule', () => {
    expectsNoReport([
      'import { waitFor } from \'basis/testing\'',
      'await waitFor(() => value, { timeout: 1_000 })',
    ].join('\n'))
  })
})
