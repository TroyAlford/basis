import { describe, expect, test } from 'bun:test'
import type { BackupManifest } from './PostgresOperations'
import { assertBackupChecksum, finishCommittedCutover, postgresCutoverBranch, recoverBeforeCommit, validateBackupManifest } from './PostgresOperations'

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
  test('selects the recovery branch from the durable boundary', () => {
    expect(postgresCutoverBranch(false, false)).toBe('before-detach')
    expect(postgresCutoverBranch(true, false)).toBe('detached')
    expect(postgresCutoverBranch(true, true)).toBe('committed')
  })

  test('does not enter rollback when post-commit journal cleanup fails', async () => {
    const calls: string[] = []
    const warnings = await finishCommittedCutover(
      async () => { calls.push('mark') },
      () => { calls.push('committed') },
      async () => {
        calls.push('cleanup')
        return []
      },
      async () => {
        calls.push('journal')
        throw new Error('journal unavailable')
      },
    )
    expect(calls).toEqual(['mark', 'committed', 'cleanup', 'journal'])
    expect(warnings).toEqual([{ message: 'journal unavailable', resource: 'cutover journal' }])
  })

  test('preserves the journal and recovery resources when recovery fails', async () => {
    const calls: string[] = []
    await expect(recoverBeforeCommit(
      async () => {
        calls.push('recover')
        throw new Error('recovery failed')
      },
      async () => { calls.push('journal') },
      async () => { calls.push('candidate') },
      async () => { calls.push('recovery') },
    )).rejects.toThrow('recovery failed')
    expect(calls).toEqual(['recover'])
  })
})
