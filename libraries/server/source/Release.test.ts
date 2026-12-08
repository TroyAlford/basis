import { describe, expect, test } from 'bun:test'
import { classifyReleaseFailure } from './Release'

describe('release failure classification', () => {
  test('classifies fixed retryable phases', () => {
    expect(classifyReleaseFailure('load', new Error('bad manifest'))).toEqual({
      code: 'RELEASE_INVALID',
      retryable: false,
    })
    for (const phase of ['lock', 'backup', 'staging', 'cutover']) {
      const result = classifyReleaseFailure(phase, new Error('temporary'))
      expect(result.retryable).toBe(true)
    }
  })

  test('classifies plan and migration failures by cause', () => {
    expect(classifyReleaseFailure('plan', { code: 'ECONNRESET' })).toEqual({
      code: 'RELEASE_TRANSIENT',
      retryable: true,
    })
    expect(classifyReleaseFailure('plan', { code: '23505' })).toEqual({
      code: 'RELEASE_PLAN_FAILED',
      retryable: false,
    })
    expect(classifyReleaseFailure('migration', { code: '42P01' })).toEqual({
      code: 'MIGRATION_FAILED',
      retryable: false,
    })
  })

  test('treats unknown causes as retryable in plan, migration, and verification', () => {
    for (const phase of ['plan', 'migration', 'verification']) {
      expect(classifyReleaseFailure(phase, new Error('opaque')).retryable).toBe(true)
    }
    expect(classifyReleaseFailure('unknown', new Error('opaque'))).toEqual({
      code: 'RELEASE_STATE_INVALID',
      retryable: false,
    })
  })
})
