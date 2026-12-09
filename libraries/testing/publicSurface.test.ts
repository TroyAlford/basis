import { describe, expect, test } from 'bun:test'
import * as testing from './index'

describe('basis/testing public surface', () => {
  test('exports the transactional e2e registration', () => {
    expect(typeof testing.e2e).toBe('function')
    expect(typeof testing.e2e.serial).toBe('function')
  })

  test('does not export replaced testing fixtures', () => {
    const surface = testing as unknown as Record<string, unknown>
    expect('withServer' in surface).toBe(false)
    expect('startServer' in surface).toBe(false)
    expect('registerRunCleanup' in surface).toBe(false)
    expect('withDatabase' in surface).toBe(false)
  })

  test('does not export a separate consumer database fixture', () => {
    const surface = testing as unknown as Record<string, unknown>
    for (const name of [
      'withDatabase',
      'withCommittedDatabase',
      'withDurableDatabase',
    ]) {
      expect(name in surface).toBe(false)
    }
  })
})
