import { describe, expect, test } from 'bun:test'
import { lintCases } from './complianceTestUtils'

describe('noCommittedTestDatabaseWrite', () => {
  const cases = lintCases('noCommittedTestDatabaseWrite', 'fixture.test.ts', [
    {
      code: [
        'import { withDurableDatabase } from \'basis/testing\'',
        'await withDurableDatabase(\'test\', () => undefined)',
      ].join('\n'),
      expected: 1,
      name: 'reports withDurableDatabase',
    },
    {
      code: [
        'import { withDurableDatabase as commit } from \'basis/testing\'',
        'await commit(\'test\', () => undefined)',
      ].join('\n'),
      expected: 1,
      name: 'reports an aliased withDurableDatabase',
    },
    {
      code: [
        'import { withCommittedDatabase } from \'../testing/DatabaseFixture\'',
        'await withCommittedDatabase(\'test\', null, () => undefined)',
      ].join('\n'),
      expected: 1,
      name: 'reports withCommittedDatabase',
    },
    {
      code: [
        'import * as database from \'../testing/DatabaseIsolation\'',
        'await database.withDurableDatabase(\'test\', () => undefined)',
      ].join('\n'),
      expected: 1,
      name: 'reports a namespace member',
    },
    {
      code: [
        'const { withCommittedDatabase } = require(\'../testing/DatabaseFixture\')',
        'await withCommittedDatabase(\'test\', null, () => undefined)',
      ].join('\n'),
      expected: 1,
      name: 'reports a destructured require',
    },
    {
      code: [
        'import { withDatabase } from \'../testing/DatabaseFixture\'',
        'await withDatabase(\'test\', null, () => undefined, { owner: true })',
      ].join('\n'),
      expected: 0,
      name: 'allows the internal database fixture',
    },
    {
      code: 'const withDurableDatabase = () => undefined\nwithDurableDatabase()',
      expected: 0,
      name: 'allows an unrelated local function',
    },
  ])
  test.each(cases)('$name', ({ expected, messages }) => {
    expect(messages).toHaveLength(expected)
    if (expected) {
      expect(messages[0]?.messageId).toBe('noCommittedTestDatabaseWrite')
      expect(messages[0]?.message).toContain('e2e()')
    }
  })
})
