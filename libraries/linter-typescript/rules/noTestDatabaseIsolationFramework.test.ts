import { describe, expect, test } from 'bun:test'
import { lintCases } from './complianceTestUtils'

describe('noTestDatabaseIsolationFramework', () => {
  const cases = lintCases('noTestDatabaseIsolationFramework', 'fixture.test.ts', [
    {
      code: 'const sql = Bun.sql\nawait sql`CREATE SCHEMA test_schema`',
      expected: 1,
      name: 'reports a custom schema',
    },
    {
      code: 'await sql.unsafe(\'CREATE DATABASE test_database\')',
      expected: 1,
      name: 'reports a custom database',
    },
    {
      code: 'await sql`DROP SCHEMA test_schema CASCADE`',
      expected: 1,
      name: 'reports dropping a schema',
    },
    {
      code: 'await sql`SET search_path TO test_schema`',
      expected: 1,
      name: 'reports a search path override',
    },
    {
      code: 'await db.sql.unsafe(\'create schema test_schema\')',
      expected: 1,
      name: 'reports a namespace SQL member',
    },
    {
      code: 'import { run } from \'basis/utilities\'\nrun(\'createdb\', [\'test_database\'])',
      expected: 1,
      name: 'reports a createdb process',
    },
    {
      code: 'import { runAsync } from \'basis/utilities\'\nrunAsync(\'dropdb\', [\'test_database\'])',
      expected: 1,
      name: 'reports a dropdb process',
    },
    {
      code: 'Bun.spawn([\'psql\', \'-c\', \'CREATE SCHEMA test_schema\'])',
      expected: 1,
      name: 'reports psql schema creation',
    },
    {
      code: 'import { newDb } from \'pg-mem\'\nnewDb()',
      expected: 1,
      name: 'reports pg-mem',
    },
    {
      code: 'import { PGlite } from \'@electric-sql/pglite\'\nnew PGlite()',
      expected: 1,
      name: 'reports PGlite',
    },
    {
      code: 'import initSqlJs from \'sql.js\'\nawait initSqlJs()',
      expected: 1,
      name: 'reports sql.js',
    },
    {
      code: 'import Database from \'better-sqlite3\'\nnew Database(\':memory:\')',
      expected: 1,
      name: 'reports better-sqlite3',
    },
    {
      code: [
        'import { withDatabase } from \'../testing/DatabaseFixture\'',
        'await withDatabase(\'test\', null, () => undefined)',
        'await withDatabase(\'test\', null, () => undefined, { owner: true })',
      ].join('\n'),
      expected: 0,
      name: 'allows the internal Basis database fixture',
    },
    {
      code: 'await sql`SELECT * FROM note`',
      expected: 0,
      name: 'allows ordinary table work in the fixture',
    },
    {
      code: [
        'import { run } from \'basis/utilities\'',
        'run(\'bun\', [\'test\', \'schema.test.ts\'])',
      ].join('\n'),
      expected: 0,
      name: 'allows a test command that mentions a schema',
    },
  ])
  test.each(cases)('$name', ({ expected, messages }) => {
    expect(messages).toHaveLength(expected)
    if (expected) {
      expect(messages[0]?.messageId).toBe('noTestDatabaseIsolationFramework')
      expect(messages[0]?.message).toContain('Basis database fixture')
    }
  })
})
