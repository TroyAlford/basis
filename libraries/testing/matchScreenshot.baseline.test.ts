import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { PNG } from 'pngjs'
import { commitScreenshot } from './matchScreenshot'
import { slug } from './naming'
import { snapshotDirectory } from './snapshots'
import { tempDirectory } from './tempDirectory'
import { updating } from './update'

const root = tempDirectory('basis-baseline')

afterAll(() => {
  rmSync(root, { force: true, recursive: true })
})

/**
 * Encode a 1x1 PNG of the given RGBA pixel.
 * @param rgba - The pixel channel values.
 * @returns The PNG bytes.
 */
function pixel(rgba: [number, number, number, number]): Buffer {
  const image = new PNG({ height: 1, width: 1 })
  image.data.set(rgba)
  return PNG.sync.write(image)
}

/**
 * Resolve the snapshot paths for a fixture file and key.
 * @param file - The fixture test file.
 * @param key - The snapshot key.
 * @returns The baseline and artifact paths.
 */
function paths(file: string, key: string): { actual: string, baseline: string, diff: string } {
  const directory = snapshotDirectory(file)
  const stem = slug(key)
  return {
    actual: join(directory, `${stem}.actual.png`),
    baseline: join(directory, `${stem}.png`),
    diff: join(directory, `${stem}.diff.png`),
  }
}

/**
 * Write a committed baseline, creating its directory.
 * @param baseline - The baseline path.
 * @param bytes - The baseline bytes.
 */
function writeBaseline(baseline: string, bytes: Buffer): void {
  mkdirSync(dirname(baseline), { recursive: true })
  writeFileSync(baseline, bytes)
}

/**
 * Run an action and return the error it throws.
 * @param action - The action expected to throw.
 * @returns The thrown error.
 */
function thrownError(action: () => void): Error {
  try {
    action()
  } catch (error) {
    return error as Error
  }
  throw new Error('expected the action to throw')
}

describe('baseline protection', () => {
  test('writes a missing baseline', () => {
    const file = join(root, 'first-capture.test.ts')
    const key = 'renders 1'
    const { baseline } = paths(file, key)
    const bytes = pixel([10, 20, 30, 255])

    expect(commitScreenshot(file, key, bytes, {}, false)).toBeUndefined()

    expect(Buffer.compare(readFileSync(baseline), bytes)).toBe(0)
  })

  test('leaves an existing baseline byte-for-byte unchanged on a comparison failure', () => {
    const file = join(root, 'comparison.test.ts')
    const key = 'renders 1'
    const { actual, baseline, diff } = paths(file, key)
    const original = pixel([255, 0, 0, 255])
    writeBaseline(baseline, original)

    const error = thrownError(() => commitScreenshot(file, key, pixel([0, 255, 0, 255]), { maxDiffPixels: 0 }, false))

    expect(error.name).toBe('AssertionError')
    expect(Buffer.compare(readFileSync(baseline), original)).toBe(0)
    expect(existsSync(actual)).toBe(false)
    expect(existsSync(diff)).toBe(false)
  })

  test('leaves an existing baseline unchanged and clears stale artifacts when the comparison passes', () => {
    const file = join(root, 'match.test.ts')
    const key = 'renders 1'
    const { actual, baseline, diff } = paths(file, key)
    const original = pixel([255, 0, 0, 255])
    const next = pixel([0, 255, 0, 255])
    writeBaseline(baseline, original)
    writeFileSync(actual, next)
    writeFileSync(diff, next)

    expect(commitScreenshot(file, key, next, { maxDiffPixels: 1 }, false)).toBeUndefined()

    expect(Buffer.compare(readFileSync(baseline), original)).toBe(0)
    expect(existsSync(actual)).toBe(false)
    expect(existsSync(diff)).toBe(false)
  })

  test('rewrites an existing baseline only when updating', () => {
    const file = join(root, 'update.test.ts')
    const key = 'renders 1'
    const { baseline } = paths(file, key)
    const original = pixel([255, 0, 0, 255])
    writeBaseline(baseline, original)

    expect(() => commitScreenshot(file, key, pixel([0, 0, 255, 255]), { maxDiffPixels: 0 }, false)).toThrow()
    expect(Buffer.compare(readFileSync(baseline), original)).toBe(0)

    const next = pixel([0, 0, 255, 255])
    expect(commitScreenshot(file, key, next, {}, true)).toBeUndefined()
    expect(Buffer.compare(readFileSync(baseline), next)).toBe(0)
  })

  test('only updates when explicitly requested', () => {
    const previous = process.env.UPDATE_SNAPSHOTS
    delete process.env.UPDATE_SNAPSHOTS

    expect(updating()).toBe(process.argv.includes('--update-snapshots'))

    process.env.UPDATE_SNAPSHOTS = '1'
    expect(updating()).toBe(true)

    if (previous === undefined) delete process.env.UPDATE_SNAPSHOTS
    else process.env.UPDATE_SNAPSHOTS = previous
  })
})
