import { describe, expect, test } from 'bun:test'
import { e2e } from './e2e'

describe('e2e registration', () => {
  test('rejects registration outside an e2e test file', () => {
    expect(() => e2e('invalid', () => undefined))
      .toThrow('Basis e2e() registration requires a .e2e test file')
  })
})
