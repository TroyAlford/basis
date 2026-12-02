import type { Database } from 'basis/server'
import { describe, expect, test } from 'bun:test'
import type { WithDatabaseContext } from './index'
import * as testing from './index'

describe('basis/testing public database surface', () => {
  test('exposes the canonical database transaction result', () => {
    const canonical = (context: WithDatabaseContext): Pick<Database, 'tx'> => context
    expect(canonical).toBeDefined()
  })

  test('exports one consumer database fixture', () => {
    expect(typeof testing.withDatabase).toBe('function')
    for (const name of [
      'useDatabaseFixture',
      'withCommittedDatabase',
      'withDurableDatabase',
      'withLifecycleDatabase',
    ]) {
      expect(name in testing).toBe(false)
    }
  })
})
