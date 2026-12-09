import { describe, expect, test } from 'bun:test'
import { lintRule } from './complianceTestUtils'

const lint = (code: string) => lintRule('noTestSleep', code, 'fixture.test.ts')

const expectsReport = (code: string): void => {
  const messages = lint(code)
  expect(messages).toHaveLength(1)
  expect(messages[0]?.messageId).toBe('noTestSleep')
  expect(messages[0]?.message).toContain('must not sleep')
}

const expectsNoReport = (code: string): void => {
  expect(lint(code)).toHaveLength(0)
}

describe('noTestSleep', () => {
  test('reports Bun.sleep', () => {
    expectsReport('await Bun.sleep(100)')
  })

  test('reports Bun.sleepSync', () => {
    expectsReport('Bun.sleepSync(100)')
  })

  test('reports a global setTimeout', () => {
    expectsReport('await new Promise(resolve => setTimeout(resolve, 100))')
  })

  test('reports a global setInterval', () => {
    expectsReport('setInterval(() => undefined, 100)')
  })

  test('allows setImmediate as an event-loop yield', () => {
    expectsNoReport('await new Promise(resolve => setImmediate(resolve))')
  })

  test('allows timer APIs when the file uses fake timers', () => {
    expectsNoReport([
      'import { jest } from \'bun:test\'',
      'jest.useFakeTimers()',
      'setTimeout(() => undefined, 100)',
    ].join('\n'))
  })

  test('reports Bun.sleep even when the file uses fake timers', () => {
    expectsReport('import { jest } from \'bun:test\'\njest.useFakeTimers()\nawait Bun.sleep(100)')
  })

  test('reports timers/promises setTimeout', () => {
    expectsReport('import { setTimeout } from \'node:timers/promises\'\nawait setTimeout(100)')
  })

  test('reports a destructured Bun.sleep alias', () => {
    expectsReport('const { sleep } = Bun\nawait sleep(100)')
  })

  test('reports an assigned Bun.sleep alias', () => {
    expectsReport('const wait = Bun.sleep\nawait wait(100)')
  })

  test('allows clearing a timer', () => {
    expectsNoReport('const timer = acquireTimer()\nclearTimeout(timer)')
  })

  test('allows a member timer call on another object', () => {
    expectsNoReport('request.setTimeout(100)')
  })

  test('allows a local helper named sleep', () => {
    expectsNoReport('const sleep = () => undefined\nawait sleep(100)')
  })

  test('allows ordinary promise work', () => {
    expectsNoReport('await Promise.resolve()')
  })
})
