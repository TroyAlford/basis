import { basename } from 'node:path'
import { runAsync } from './run'

/**
 * Calculate a checksum from one file using a bounded-memory native digest command.
 * @param file - Bun file handle.
 * @returns Lowercase SHA-256 hex digest.
 */
export async function fileChecksum(file: Blob): Promise<string> {
  const path = (file as { name?: string }).name
  if (!path) throw new Error('checksum(file) requires a Bun.file with a filesystem path')
  const command = process.platform === 'darwin' ? 'shasum' : 'sha256sum'
  const args = process.platform === 'darwin'
    ? ['-a', '256', '--', path]
    : ['--', path]
  const result = await runAsync(command, args)
  if (result.exitCode !== 0) {
    throw new Error(
      `${command} failed for ${basename(path)}: ${result.stderr.trim() || `exit ${result.exitCode}`}`,
    )
  }
  const digest = result.stdout.trim().split(/\s+/u, 1)[0] ?? ''
  if (!/^[0-9a-f]{64}$/u.test(digest)) {
    throw new Error(`${command} returned an invalid SHA-256 digest for ${basename(path)}`)
  }
  return digest
}

/**
 * Hash an in-memory value without loading Node compatibility code.
 * @param input - Serialized text or bytes.
 * @returns Lowercase SHA-256 hex digest.
 */
export function sha256(input: string | Uint8Array): string {
  return new Bun.CryptoHasher('sha256').update(input).digest('hex')
}
