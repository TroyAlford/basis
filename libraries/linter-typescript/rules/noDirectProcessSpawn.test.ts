import { describe, expect, test } from 'bun:test'
import { lintCases } from './complianceTestUtils'

describe('noDirectProcessSpawn', () => {
  const cases = lintCases('noDirectProcessSpawn', 'fixture.ts', [
    {
      code: 'Bun.spawn([\'bun\', \'test\'])',
      expected: 1,
      name: 'reports Bun.spawn',
    },
    {
      code: 'Bun.spawnSync([\'bun\', \'test\'])',
      expected: 1,
      name: 'reports Bun.spawnSync',
    },
    {
      code: 'Bun.$`bun test`',
      expected: 1,
      name: 'reports a Bun shell template',
    },
    {
      code: 'import { spawn } from \'node:child_process\'\nspawn(\'bun\', [\'test\'])',
      expected: 1,
      name: 'reports a named child_process import',
    },
    {
      code: 'import { spawn as launch } from \'node:child_process\'\nlaunch(\'bun\', [\'test\'])',
      expected: 1,
      name: 'reports an aliased child_process import',
    },
    {
      code: 'import * as cp from \'node:child_process\'\ncp.execSync(\'bun test\')',
      expected: 1,
      name: 'reports a namespace child_process import',
    },
    {
      code: 'import cp from \'node:child_process\'\ncp.spawn(\'bun\', [\'test\'])',
      expected: 1,
      name: 'reports a default child_process import',
    },
    {
      code: 'const { exec } = require(\'node:child_process\')\nexec(\'bun test\')',
      expected: 1,
      name: 'reports a destructured require',
    },
    {
      code: 'const { execFile: launch } = require(\'child_process\')\nlaunch(\'bun\')',
      expected: 1,
      name: 'reports an aliased destructured require',
    },
    {
      code: 'require(\'node:child_process\').spawn(\'bun\', [\'test\'])',
      expected: 1,
      name: 'reports a static require member',
    },
    {
      code: 'const launch = Bun.spawn\nlaunch([\'bun\', \'test\'])',
      expected: 1,
      name: 'reports a variable alias',
    },
    {
      code: [
        'import * as cp from \'node:child_process\'',
        'const child = cp',
        'child.fork(\'worker.ts\')',
      ].join('\n'),
      expected: 1,
      name: 'reports a namespace alias',
    },
    {
      code: [
        'import * as cp from \'node:child_process\'',
        'const { spawnSync } = cp',
        'spawnSync(\'bun\', [\'test\'])',
      ].join('\n'),
      expected: 1,
      name: 'reports destructuring from a namespace alias',
    },
    {
      code: 'const { spawn } = Bun\nspawn([\'bun\', \'test\'])',
      expected: 1,
      name: 'reports destructuring from Bun',
    },
    {
      code: 'import { execa } from \'execa\'\nexeca(\'bun\', [\'test\'])',
      expected: 1,
      name: 'reports a wrapper package import',
    },
    {
      code: [
        'import { run, runAsync } from \'basis/utilities\'',
        'run(\'bun\', [\'test\'])',
        'await runAsync(\'bun\', [\'test\'])',
      ].join('\n'),
      expected: 0,
      name: 'allows the Basis run helpers',
    },
    {
      code: 'const spawn = (command: string) => command\nspawn(\'bun\')',
      expected: 0,
      name: 'allows an unrelated local spawn function',
    },
    {
      code: 'const api = Bun',
      expected: 0,
      name: 'allows member access that is not called',
    },
  ])
  test.each(cases)('$name', ({ expected, messages }) => {
    expect(messages).toHaveLength(expected)
    if (expected) {
      expect(messages[0]?.messageId).toBe('noDirectProcessSpawn')
      expect(messages[0]?.message).toContain('basis/utilities')
    }
  })
})
