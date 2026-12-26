import { describe, expect, test } from 'bun:test'
import { lintCases } from './complianceTestUtils'

describe('noCustomTestTempRoot', () => {
  const cases = lintCases('noCustomTestTempRoot', 'fixture.test.ts', [
    {
      code: 'import { mkdtempSync } from \'node:fs\'\nmkdtempSync(\'/tmp/test-\')',
      expected: 1,
      name: 'reports mkdtempSync',
    },
    {
      code: 'import { mkdtempSync as makeTemp } from \'fs\'\nmakeTemp(\'/tmp/test-\')',
      expected: 1,
      name: 'reports an aliased mkdtempSync',
    },
    {
      code: 'import * as fs from \'node:fs\'\nawait fs.promises.mkdtemp(\'/tmp/test-\')',
      expected: 1,
      name: 'reports a namespace fs.mkdtemp',
    },
    {
      code: 'import { mkdtemp } from \'node:fs/promises\'\nawait mkdtemp(\'/tmp/test-\')',
      expected: 1,
      name: 'reports fs/promises mkdtemp',
    },
    {
      code: 'const { mkdtempSync } = require(\'node:fs\')\nmkdtempSync(\'/tmp/test-\')',
      expected: 1,
      name: 'reports a destructured require',
    },
    {
      code: 'require(\'node:fs\').mkdtempSync(\'/tmp/test-\')',
      expected: 1,
      name: 'reports a static require member',
    },
    {
      code: 'import { tmpdir } from \'node:os\'\ntmpdir()',
      expected: 1,
      name: 'reports tmpdir',
    },
    {
      code: 'import { tmpdir as tempRoot } from \'os\'\ntempRoot()',
      expected: 1,
      name: 'reports an aliased tmpdir',
    },
    {
      code: 'import * as os from \'node:os\'\nos.tmpdir()',
      expected: 1,
      name: 'reports os.tmpdir',
    },
    {
      code: 'process.env.TMPDIR = \'/tmp/basis\'',
      expected: 1,
      name: 'reports a TMPDIR override',
    },
    {
      code: 'process.env.TMP = \'/tmp/basis\'',
      expected: 1,
      name: 'reports a TMP override',
    },
    {
      code: [
        'import { tempDirectory } from \'basis/testing\'',
        'const root = tempDirectory(\'test\')',
      ].join('\n'),
      expected: 0,
      name: 'allows the Basis tempDirectory',
    },
    {
      code: 'import { mkdirSync } from \'node:fs\'\nmkdirSync(\'./fixtures\')',
      expected: 0,
      name: 'allows ordinary directory creation',
    },
    {
      code: 'const value = process.env.TMPDIR',
      expected: 0,
      name: 'allows reading an environment variable',
    },
  ])
  test.each(cases)('$name', ({ expected, messages }) => {
    expect(messages).toHaveLength(expected)
    if (expected) {
      expect(messages[0]?.messageId).toBe('noCustomTestTempRoot')
      expect(messages[0]?.message).toContain('tempDirectory')
    }
  })
})
