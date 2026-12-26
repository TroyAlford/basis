import { describe, expect, test } from 'bun:test'
import { lintCases } from './complianceTestUtils'

describe('noTestSleep', () => {
  const cases = lintCases('noTestSleep', 'fixture.test.ts', [
    {
      code: 'await Bun.sleep(100)',
      expected: 1,
      name: 'reports Bun.sleep',
    },
    {
      code: 'Bun.sleepSync(100)',
      expected: 1,
      name: 'reports Bun.sleepSync',
    },
    {
      code: 'await new Promise(resolve => setTimeout(resolve, 100))',
      expected: 1,
      name: 'reports a global setTimeout',
    },
    {
      code: 'setInterval(() => undefined, 100)',
      expected: 1,
      name: 'reports a global setInterval',
    },
    {
      code: 'await new Promise(resolve => setImmediate(resolve))',
      expected: 0,
      name: 'allows setImmediate as an event-loop yield',
    },
    {
      code: [
        'import { jest } from \'bun:test\'',
        'jest.useFakeTimers()',
        'setTimeout(() => undefined, 100)',
      ].join('\n'),
      expected: 0,
      name: 'allows timer APIs when the file uses fake timers',
    },
    {
      code: 'import { jest } from \'bun:test\'\njest.useFakeTimers()\nawait Bun.sleep(100)',
      expected: 1,
      name: 'reports Bun.sleep even when the file uses fake timers',
    },
    {
      code: 'import { setTimeout } from \'node:timers/promises\'\nawait setTimeout(100)',
      expected: 1,
      name: 'reports timers/promises setTimeout',
    },
    {
      code: 'const { sleep } = Bun\nawait sleep(100)',
      expected: 1,
      name: 'reports a destructured Bun.sleep alias',
    },
    {
      code: 'const wait = Bun.sleep\nawait wait(100)',
      expected: 1,
      name: 'reports an assigned Bun.sleep alias',
    },
    {
      code: 'const timer = acquireTimer()\nclearTimeout(timer)',
      expected: 0,
      name: 'allows clearing a timer',
    },
    {
      code: 'request.setTimeout(100)',
      expected: 0,
      name: 'allows a member timer call on another object',
    },
    {
      code: 'const sleep = () => undefined\nawait sleep(100)',
      expected: 0,
      name: 'allows a local helper named sleep',
    },
    {
      code: 'await Promise.resolve()',
      expected: 0,
      name: 'allows ordinary promise work',
    },
  ])
  test.each(cases)('$name', ({ expected, messages }) => {
    expect(messages).toHaveLength(expected)
    if (expected) {
      expect(messages[0]?.messageId).toBe('noTestSleep')
      expect(messages[0]?.message).toContain('must not sleep')
    }
  })
})
