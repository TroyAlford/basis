import { describe, expect, test } from 'bun:test'
import { lintCases } from './complianceTestUtils'

describe('noCustomTestLifecycle', () => {
  const cases = lintCases('noCustomTestLifecycle', 'fixture.test.ts', [
    {
      code: 'import { startServer } from \'basis/testing\'\nawait startServer()',
      expected: 1,
      name: 'reports startServer',
    },
    {
      code: 'import { startServer as start } from \'basis/testing\'\nawait start()',
      expected: 1,
      name: 'reports an aliased startServer',
    },
    {
      code: 'import { stopServers } from \'basis/testing\'\nawait stopServers()',
      expected: 1,
      name: 'reports stopServers',
    },
    {
      code: 'import { registerRunCleanup } from \'basis/testing\'\nregisterRunCleanup(() => undefined)',
      expected: 1,
      name: 'reports registerRunCleanup',
    },
    {
      code: 'process.on(\'exit\', () => undefined)',
      expected: 1,
      name: 'reports manual process exit cleanup',
    },
    {
      code: 'process.on(\'SIGINT\', () => undefined)',
      expected: 1,
      name: 'reports manual SIGINT cleanup',
    },
    {
      code: 'process.once(\'SIGTERM\', () => undefined)',
      expected: 1,
      name: 'reports manual SIGTERM cleanup',
    },
    {
      code: 'Bun.addSignalListener(\'SIGINT\', () => undefined)',
      expected: 1,
      name: 'reports Bun signal cleanup',
    },
    {
      code: [
        'import { startServer } from \'basis/testing\'',
        'beforeAll(async () => { await startServer() })',
      ].join('\n'),
      expected: 1,
      name: 'reports lifecycle orchestration inside a hook',
    },
    {
      code: [
        'import { withServer } from \'basis/testing\'',
        'await withServer({ entry: \'./app.ts\' })',
      ].join('\n'),
      expected: 0,
      name: 'allows the Basis server fixture',
    },
    {
      code: [
        'import { withDatabase } from \'basis/testing\'',
        'await withDatabase(\'test\', async () => undefined)',
      ].join('\n'),
      expected: 0,
      name: 'allows the Basis database fixture',
    },
    {
      code: 'afterEach(() => localStorage.clear())',
      expected: 0,
      name: 'allows unrelated hooks',
    },
    {
      code: 'process.on(\'uncaughtException\', () => undefined)',
      expected: 0,
      name: 'allows unrelated process listeners',
    },
  ])
  test.each(cases)('$name', ({ expected, messages }) => {
    expect(messages).toHaveLength(expected)
    if (expected) {
      expect(messages[0]?.messageId).toBe('noCustomTestLifecycle')
      expect(messages[0]?.message).toContain('basis/testing/bun')
    }
  })
})
