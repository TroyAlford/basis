import { describe, expect, test } from 'bun:test'
import type { BackupManifest } from './PostgresOperations'
import { assertBackupChecksum, validateBackupManifest } from './PostgresOperations'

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
