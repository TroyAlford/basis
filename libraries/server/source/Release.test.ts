import { tempDirectory } from 'basis/testing'
import { describe, expect, test } from 'bun:test'
import type { PostgresBackup } from './PostgresOperations'
import type { ReleaseFailure } from './Release'
import { classifyReleaseFailure, InstallationLease, planReleaseFailureRecovery, planReleaseRetry } from './Release'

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

describe('release retry and cleanup decisions', () => {
  const backup = { checksum: 'abc' } as PostgresBackup
  const failure = (overrides: Partial<ReleaseFailure> = {}): ReleaseFailure => ({
    candidateId: 'candidate',
    code: 'RELEASE_TRANSIENT',
    message: 'temporary',
    occurredAt: '2026-01-01T00:00:00.000Z',
    phase: 'cutover',
    retryable: true,
    targetHash: 'target',
    version: '0001',
    ...overrides,
  })

  test('reuses a retained backup only for a retryable same-candidate failure', () => {
    expect(planReleaseRetry(null, 'candidate', true)).toBe('fresh')
    expect(planReleaseRetry(failure(), 'other', true)).toBe('fresh')
    expect(planReleaseRetry(failure({ backup }), 'candidate', true)).toBe('reuse-backup')
    expect(planReleaseRetry(failure({ backup }), 'candidate', false)).toBe('fresh')
  })

  test('quarantines a deterministic same-candidate failure', () => {
    expect(planReleaseRetry(failure({ backup, retryable: false }), 'candidate', true)).toBe('abort')
  })

  test('removes only uncommitted candidates and restarts the source only before promotion', () => {
    expect(planReleaseFailureRecovery({
      candidatePresent: true,
      phase: 'cutover',
      promoting: false,
      sourceStopped: true,
    })).toEqual({ recordFailure: true, removeCandidate: true, restartSource: true })
    expect(planReleaseFailureRecovery({
      candidatePresent: true,
      phase: 'cutover',
      promoting: true,
      sourceStopped: true,
    })).toEqual({ recordFailure: true, removeCandidate: false, restartSource: false })
    expect(planReleaseFailureRecovery({
      candidatePresent: false,
      phase: 'lock',
      promoting: false,
      sourceStopped: false,
    })).toEqual({ recordFailure: false, removeCandidate: false, restartSource: false })
  })
})

describe('installation ownership', () => {
  test('excludes a second live owner and becomes reusable after release', async () => {
    const root = tempDirectory('basis-installation-lease')
    const otherRoot = tempDirectory('basis-installation-lease-other')
    const first = await InstallationLease.acquire(root)
    try {
      await expect(InstallationLease.acquire(root))
        .rejects.toThrow(`already owned by process ${process.pid}`)
      const other = await InstallationLease.acquire(otherRoot)
      try {
        expect(other.assertOwnership(otherRoot)).toBe(other)
        expect(() => other.assertOwnership(root))
          .toThrow('belongs to a different installation')
      } finally {
        await other.release()
      }
    } finally {
      await first.release()
    }

    const reused = await InstallationLease.acquire(root)
    expect(reused.assertOwnership(root)).toBe(reused)
    await reused.release()
    await reused.release()
    expect(() => first.assertOwnership(root)).toThrow('has been released')
  })
})
