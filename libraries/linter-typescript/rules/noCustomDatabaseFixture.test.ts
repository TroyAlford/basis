import { describe, expect, test } from 'bun:test'
import { lintCases } from './complianceTestUtils'

describe('noCustomDatabaseFixture', () => {
  const cases = lintCases('noCustomDatabaseFixture', 'fixture.test.ts', [
    {
      code: 'import { Pool } from \'pg\'\nnew Pool()',
      expected: 1,
      name: 'reports a pg Pool',
    },
    {
      code: 'import { Client as DbClient } from \'pg\'\nnew DbClient()',
      expected: 1,
      name: 'reports an aliased pg Client',
    },
    {
      code: 'import * as pg from \'pg\'\nnew pg.Pool()',
      expected: 1,
      name: 'reports a namespace pg client',
    },
    {
      code: 'const { Pool } = require(\'pg\')\nnew Pool()',
      expected: 1,
      name: 'reports a destructured pg require',
    },
    {
      code: 'import postgres from \'postgres\'\npostgres(\'postgres://localhost\')',
      expected: 1,
      name: 'reports a postgres client',
    },
    {
      code: 'import { SQL } from \'bun\'\nnew SQL(\'postgres://localhost\')',
      expected: 1,
      name: 'reports a Bun SQL client',
    },
    {
      code: 'import { PostgreSqlContainer } from \'@testcontainers/postgresql\'\nnew PostgreSqlContainer()',
      expected: 1,
      name: 'reports a testcontainers PostgreSQL container',
    },
    {
      code: 'import { GenericContainer } from \'testcontainers\'\nnew GenericContainer(\'postgres\')',
      expected: 1,
      name: 'reports a generic testcontainers container',
    },
    {
      code: 'import { run } from \'basis/utilities\'\nrun(\'docker\', [\'run\', \'postgres:17\'])',
      expected: 1,
      name: 'reports a docker postgres launcher',
    },
    {
      code: 'import { runAsync } from \'basis/utilities\'\nrunAsync(\'podman\', [\'run\', \'postgres\'])',
      expected: 1,
      name: 'reports a podman postgres launcher',
    },
    {
      code: [
        'import { withDatabase } from \'../testing/DatabaseFixture\'',
        'await withDatabase(\'test\', null, () => undefined, { owner: true })',
      ].join('\n'),
      expected: 0,
      name: 'allows the internal Basis database fixture',
    },
    {
      code: 'import type { Pool } from \'pg\'\nconst pool: Pool | null = null',
      expected: 0,
      name: 'allows a type-only pg import',
    },
    {
      code: 'class Pool {}\nnew Pool()',
      expected: 0,
      name: 'allows an unrelated Pool',
    },
  ])
  test.each(cases)('$name', ({ expected, messages }) => {
    expect(messages).toHaveLength(expected)
    if (expected) {
      expect(messages[0]?.messageId).toBe('noCustomDatabaseFixture')
      expect(messages[0]?.message).toContain('e2e()')
    }
  })
})
