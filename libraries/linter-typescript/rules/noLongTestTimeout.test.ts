import { describe, expect, test } from 'bun:test'
import { lintRule } from './complianceTestUtils'

const lint = (code: string, filename = 'fixture.test.ts') => lintRule('noLongTestTimeout', code, filename)

const expectsReport = (code: string, message: string, filename?: string): void => {
  const messages = lint(code, filename)
  expect(messages).toHaveLength(1)
  expect(messages[0]?.messageId).toBe('noLongTestTimeout')
  expect(messages[0]?.message).toContain(message)
}

const expectsNoReport = (code: string, filename?: string): void => {
  expect(lint(code, filename)).toHaveLength(0)
}

describe('noLongTestTimeout', () => {
  test('reports a timeout over the limit', () => {
    expectsReport(
      'import { test } from \'bun:test\'\ntest(\'slow\', () => {}, 5_001)',
      'exceeds the 5000ms limit',
    )
  })

  test('reports a very long timeout', () => {
    expectsReport(
      'import { test } from \'bun:test\'\ntest(\'slow\', () => {}, 150_000)',
      'exceeds the 5000ms limit',
    )
  })

  test('reports a shared timeout constant', () => {
    expectsReport([
      'import { test } from \'bun:test\'',
      'const TIMEOUT = 150_000',
      'test(\'slow\', () => {}, TIMEOUT)',
    ].join('\n'), 'numeric literals')
  })

  test('reports a computed timeout', () => {
    expectsReport(
      'import { test } from \'bun:test\'\ntest(\'slow\', () => {}, 2_500 * 2)',
      'numeric literals',
    )
  })

  test('reports an options object timeout over the limit', () => {
    expectsReport(
      'import { test } from \'bun:test\'\ntest(\'slow\', () => {}, { timeout: 30_000 })',
      'exceeds the 5000ms limit',
    )
  })

  test('reports an options object timeout constant', () => {
    expectsReport([
      'import { test } from \'bun:test\'',
      'const TIMEOUT = 1_000',
      'test(\'slow\', () => {}, { timeout: TIMEOUT })',
    ].join('\n'), 'numeric literals')
  })

  test('reports a selected test timeout', () => {
    expectsReport([
      'import { test } from \'bun:test\'',
      'const TIMEOUT = 150_000',
      'test.each([1]) (\'slow\', () => {}, TIMEOUT)',
    ].join('\n'), 'numeric literals')
  })

  test('reports a test hook timeout constant', () => {
    expectsReport([
      'import { beforeAll } from \'bun:test\'',
      'const TIMEOUT = 150_000',
      'beforeAll(() => {}, TIMEOUT)',
    ].join('\n'), 'numeric literals')
  })

  test('reports setDefaultTimeout above the limit', () => {
    expectsReport(
      'import { setDefaultTimeout } from \'bun:test\'\nsetDefaultTimeout(60_000)',
      'exceeds the 5000ms limit',
    )
  })

  test('reports an expect argument constant', () => {
    expectsReport([
      'import { expect } from \'bun:test\'',
      'const TIMEOUT = 150_000',
      'expect(true, TIMEOUT)',
    ].join('\n'), 'exceeds the 5000ms limit')
  })

  test('reports a dynamic expect timeout constant', () => {
    expectsReport([
      'import { expect } from \'bun:test\'',
      'const TIMEOUT = readTimeout()',
      'expect(true, TIMEOUT)',
    ].join('\n'), 'numeric literals')
  })

  test('allows a custom expect failure message', () => {
    expectsNoReport('import { expect } from \'bun:test\'\nexpect(true, result.output)')
  })

  test('reports a third-position expect timeout', () => {
    expectsReport(
      'import { expect } from \'bun:test\'\nexpect(true, \'message\', 30_000)',
      'exceeds the 5000ms limit',
    )
  })

  test('reports a dynamic third-position expect timeout', () => {
    expectsReport([
      'import { expect } from \'bun:test\'',
      'const TIMEOUT = readTimeout()',
      'expect(true, \'message\', TIMEOUT)',
    ].join('\n'), 'numeric literals')
  })

  test('reports a global test timeout constant', () => {
    expectsReport('const TIMEOUT = 150_000\ntest(\'slow\', () => {}, TIMEOUT)', 'numeric literals')
  })

  test('allows a timeout exactly at the limit', () => {
    expectsNoReport('import { test } from \'bun:test\'\ntest(\'slow\', () => {}, 5_000)')
  })

  test('allows a shorter timeout', () => {
    expectsNoReport('import { test } from \'bun:test\'\ntest(\'slow\', () => {}, 1_000)')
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

  test('allows a different test module', () => {
    expectsNoReport('import { test } from \'node:test\'\ntest(\'slow\', () => {}, 30_000)')
  })

  test('reports a Basis test timeout over the unit budget', () => {
    expectsReport(
      'import { test } from \'basis/testing\'\ntest(\'slow\', () => {}, 30_000)',
      'exceeds the 5000ms limit',
    )
  })

  test('reports a Basis it timeout over the unit budget', () => {
    expectsReport(
      'import { it } from \'basis/testing\'\nit(\'slow\', () => {}, 30_000)',
      'exceeds the 5000ms limit',
    )
  })

  test('reports an aliased Basis test timeout', () => {
    expectsReport([
      'import { test as basisTest } from \'basis/testing\'',
      'basisTest(\'slow\', () => {}, 30_000)',
    ].join('\n'), 'exceeds the 5000ms limit')
  })

  test('reports a namespaced Basis test timeout', () => {
    expectsReport([
      'import * as testing from \'basis/testing\'',
      'testing.test(\'slow\', () => {}, 30_000)',
    ].join('\n'), 'exceeds the 5000ms limit')
  })

  test('reports a Basis e2e timeout over the browser-lane budget', () => {
    expectsReport(
      'import { e2e } from \'basis/testing\'\ne2e(\'slow\', () => {}, { timeout: 30_001 })',
      'exceeds the 30000ms limit',
      'fixture.e2e.ts',
    )
  })

  test('allows a Basis e2e timeout within the browser-lane budget', () => {
    expectsNoReport(
      'import { e2e } from \'basis/testing\'\ne2e(\'slow\', () => {}, { timeout: 30_000 })',
      'fixture.e2e.ts',
    )
  })

  test('allows a Basis screenshot timeout within the browser-lane budget', () => {
    expectsNoReport(
      'import { test } from \'basis/testing\'\ntest(\'slow\', () => {}, { timeout: 30_000 })',
      'fixture.screenshot.ts',
    )
  })

  test('does not apply the browser-lane budget to a unit file', () => {
    expectsReport(
      'import { test } from \'basis/testing\'\ntest(\'slow\', () => {}, { timeout: 30_000 })',
      'exceeds the 5000ms limit',
    )
  })

  test('reports a timeout hidden in an object spread', () => {
    expectsReport([
      'import { test } from \'basis/testing\'',
      'test(\'slow\', () => {}, { ...{ timeout: 150_000 } })',
    ].join('\n'), 'exceeds the 5000ms limit')
  })

  test('reports a statically computed timeout key', () => {
    expectsReport([
      'import { e2e } from \'basis/testing\'',
      'e2e(\'slow\', () => {}, { [\'timeout\']: 30_001 })',
    ].join('\n'), 'exceeds the 30000ms limit', 'fixture.e2e.ts')
  })

  test('reports a later spread override', () => {
    expectsReport([
      'import { test } from \'basis/testing\'',
      'test(\'slow\', () => {}, { timeout: 1_000, ...{ timeout: 150_000 } })',
    ].join('\n'), 'exceeds the 5000ms limit')
  })

  test('reports an opaque spread as a hidden timeout', () => {
    expectsReport([
      'import { test } from \'basis/testing\'',
      'const options = { timeout: 150_000 }',
      'test(\'slow\', () => {}, { ...options })',
    ].join('\n'), 'numeric literals')
  })

  test('allows a later explicit timeout to override an earlier spread', () => {
    expectsNoReport([
      'import { test } from \'basis/testing\'',
      'test(\'slow\', () => {}, { ...{ timeout: 150_000 }, timeout: 1_000 })',
    ].join('\n'))
  })

  test('allows ordinary options carried through an object spread', () => {
    expectsNoReport([
      'import { e2e } from \'basis/testing\'',
      'e2e(\'slow\', () => {}, { ...{ actor: \'ada\' } })',
    ].join('\n'), 'fixture.e2e.ts')
  })

  test('uses the canonical lane classifier for unsupported suffixes', () => {
    expectsReport([
      'import { e2e } from \'basis/testing\'',
      'e2e(\'slow\', () => {}, { timeout: 30_000 })',
    ].join('\n'), 'exceeds the 5000ms limit', 'fixture.e2e.mts')
  })
})
