import { describe, expect, test } from 'bun:test'
import * as testing from './index'

describe('basis/testing public surface', () => {
  test('exports the transactional e2e registration', () => {
    expect(typeof testing.e2e).toBe('function')
    expect(typeof testing.e2e.serial).toBe('function')
  })

  test('does not export replaced child-server fixtures', () => {
    expect('withServer' in testing).toBe(false)
    expect('startServer' in testing).toBe(false)
    expect('registerRunCleanup' in testing).toBe(false)
  })

  test('exports one consumer database fixture', () => {
    expect(typeof testing.withDatabase).toBe('function')
    for (const name of [
      'databaseFixture',
      'withCommittedDatabase',
      'withDurableDatabase',
    ]) {
      expect(name in testing).toBe(false)
    }
  })
})
