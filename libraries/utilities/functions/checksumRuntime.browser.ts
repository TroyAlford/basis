// eslint-disable-next-line @basis/import-extensions -- Noble exports this subpath with its .js extension.
import { sha256 as digest } from '@noble/hashes/sha2.js'
// eslint-disable-next-line @basis/import-extensions -- Noble exports this subpath with its .js extension.
import { bytesToHex } from '@noble/hashes/utils.js'

/**
 * Keep the synchronous checksum contract for browser values.
 * @param input - Serialized text or bytes.
 * @returns Lowercase SHA-256 hex digest.
 */
export function sha256(input: string | Uint8Array): string {
  return bytesToHex(digest(typeof input === 'string' ? new TextEncoder().encode(input) : input))
}

/**
 * Browser blobs do not have a Bun filesystem path.
 * @returns A rejected promise explaining the filesystem requirement.
 */
export function fileChecksum(): Promise<string> {
  return Promise.reject(new Error('checksum(file) requires a Bun.file with a filesystem path'))
}
