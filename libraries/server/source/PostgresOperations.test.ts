import { describe, expect, test } from 'bun:test'
import type { BackupManifest } from './PostgresOperations'
import { assertBackupChecksum, planPostgresCutoverFailure, validateBackupManifest } from './PostgresOperations'

const manifest = {
  artifact: { version: '0001' },
  checksum: 'abc',
  createdAt: '2026-01-01T00:00:00.000Z',
  dataDigest: 'users',
  image: 'postgres:17-alpine',
  version: 1,
} as unknown as BackupManifest

describe('backup manifest validation', () => {
  test('accepts the complete verification and provenance contract', () => {
    expect(validateBackupManifest(manifest)).toEqual(manifest)
  })

  test('rejects unsupported or incomplete manifests', () => {
    expect(() => validateBackupManifest({ ...manifest, version: 2 }))
      .toThrow('version is unsupported')
    expect(() => validateBackupManifest({ ...manifest, checksum: undefined }))
      .toThrow('missing verification data')
    expect(() => validateBackupManifest({ ...manifest, image: undefined }))
      .toThrow('missing provenance')
    expect(() => validateBackupManifest({ ...manifest, artifact: null }))
      .toThrow('missing its approved artifact')
  })

  test('rejects a checksum mismatch', () => {
    expect(() => assertBackupChecksum(manifest, 'abc')).not.toThrow()
    expect(() => assertBackupChecksum(manifest, 'def'))
      .toThrow('checksum does not match')
  })
})

describe('cutover failure decisions', () => {
  test('treats post-commit failures as committed, not pre-commit rollback', () => {
    expect(planPostgresCutoverFailure(true, true)).toEqual({
      clearJournalAfterRecovery: false,
      kind: 'committed',
      preserveCandidateOnRecoveryFailure: false,
      preserveRecoveryOnRecoveryFailure: false,
      removeCandidateOnRecoverySuccess: false,
      removeRecoveryOnRecoverySuccess: false,
    })
  })

  test('restores an intact source before detachment without detaching it', () => {
    expect(planPostgresCutoverFailure(false, false)).toEqual({
      clearJournalAfterRecovery: true,
      kind: 'before-detach',
      preserveCandidateOnRecoveryFailure: true,
      preserveRecoveryOnRecoveryFailure: true,
      removeCandidateOnRecoverySuccess: true,
      removeRecoveryOnRecoverySuccess: true,
    })
  })

  test('restores from recovery after detachment and preserves both volumes on failure', () => {
    expect(planPostgresCutoverFailure(true, false)).toEqual({
      clearJournalAfterRecovery: true,
      kind: 'detached',
      preserveCandidateOnRecoveryFailure: true,
      preserveRecoveryOnRecoveryFailure: true,
      removeCandidateOnRecoverySuccess: true,
      removeRecoveryOnRecoverySuccess: true,
    })
  })
})
