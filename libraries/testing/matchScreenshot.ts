import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { Locator, Page } from 'playwright'
import { PNG } from 'pngjs'
import type * as React from 'react'
import { withCapturePage } from './browser'
import { callerFile } from './caller'
import { trackSnapshot } from './cleanup'
import { renderHtml } from './document'
import { formatSnapshotKey, slug } from './naming'
import type { ScreenshotOptions } from './snapshots'
import { comparePng, snapshotDirectory, writePngBytes } from './snapshots'
import { currentTestName, nextSnapshotIndex } from './test'
import { updating } from './update'

/** Anything the matcher can capture: a React element or a Playwright target. */
export type ScreenshotSubject = React.ReactElement | Page | Locator

/**
 * Whether a value is a Playwright screenshot target (a `Page` or `Locator`).
 * @param value - The candidate subject.
 * @returns True when the value exposes Playwright's `screenshot`.
 */
function isScreenshotTarget(value: ScreenshotSubject): value is Page | Locator {
  return typeof (value as { screenshot?: unknown }).screenshot === 'function'
}

/**
 * Whether a Playwright target is a page (as opposed to a locator).
 * @param value - The target.
 * @returns True for a page.
 */
function isPage(value: Page | Locator): value is Page {
  return typeof (value as Page).goto === 'function'
}

/** Paths a snapshot resolves to, plus the failure artifacts it may supersede. */
interface SnapshotPaths {
  /** Captured image, never written; only ever cleaned up. */
  actual: string,
  /** Committed snapshot. */
  baseline: string,
  /** Diff image, never written; only ever cleaned up. */
  diff: string,
}

/**
 * Resolve the test file that invoked the matcher.
 * @returns The caller's file path, or a synthetic path when it cannot be found.
 */
function resolvedCallerFile(): string {
  return callerFile() ?? join(process.cwd(), 'snapshot.test.ts')
}

/**
 * Resolve the snapshot and artifact paths for a snapshot key.
 *
 * Mirrors Bun's snapshot layout: one directory per test file, here
 * `__screenshots__/<test file>/`, with the key as the filename.
 * @param file - The calling test file.
 * @param key - The snapshot key.
 * @returns The snapshot and artifact paths.
 */
function snapshotPaths(file: string, key: string): SnapshotPaths {
  const dir = snapshotDirectory(file)
  const stem = slug(key)
  return {
    actual: join(dir, `${stem}.actual.png`),
    baseline: join(dir, `${stem}.png`),
    diff: join(dir, `${stem}.diff.png`),
  }
}

let warnedMissingTestName = false

/**
 * Warn once when a snapshot is taken outside a test registered through the
 * wrapped `test`/`describe`, since the key then omits the test name.
 */
function warnMissingTestName(): void {
  if (warnedMissingTestName) return
  warnedMissingTestName = true
  process.stderr.write(
    '[basis/testing] matchScreenshot was used outside a test registered via ' +
      "basis/testing's test/describe; the snapshot key will omit the test name\n",
  )
}

/**
 * Build the snapshot key from the current test name, an optional hint, and the
 * per-key counter — the same shape as Bun's own snapshot keys.
 * @param file - The calling test file.
 * @param hint - An optional hint disambiguating multiple snapshots.
 * @returns The snapshot key.
 */
function snapshotKey(file: string, hint?: string): string {
  const testName = currentTestName()
  if (!testName) warnMissingTestName()
  const resolved = testName ?? 'screenshot'
  const index = nextSnapshotIndex(`${file}#${resolved}#${hint ?? ''}`)
  return formatSnapshotKey(resolved, hint, index)
}

/**
 * Run a screenshot action, retrying the transient capture failures Chromium
 * occasionally reports in headless runs.
 * @param action - The screenshot action.
 * @param attempts - Maximum attempts. Defaults to 3.
 * @returns The action's result.
 */
async function screenshotWithRetry<T>(action: () => Promise<T>, attempts = 3): Promise<T> {
  let lastError: unknown
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await action()
    } catch (error) {
      lastError = error
      await Bun.sleep(100 * (attempt + 1))
    }
  }
  throw lastError
}

/**
 * Capture a subject to a PNG buffer.
 *
 * A Playwright page or locator is screenshotted directly (a locator is cropped
 * to its element); a React element is rendered to a standalone document and
 * cropped to its content.
 * @param subject - What to capture.
 * @param options - Capture options.
 * @returns The PNG bytes.
 */
async function capture(subject: ScreenshotSubject, options: ScreenshotOptions): Promise<Buffer> {
  if (isScreenshotTarget(subject)) {
    /*
     * A capture would otherwise race a webfont that applies after first paint,
     * committing the fallback (for example, blank glyphs). `fonts.ready`
     * resolves once in-flight loads settle, and a failed load counts, so a
     * blocked font cannot hang the matcher.
     */
    await (subject as Page).evaluate(async () => {
      await document.fonts.ready
    })
    const shot = await screenshotWithRetry(() => subject.screenshot({
      animations: 'disabled',
      caret: 'hide',
      ...(isPage(subject) ? { fullPage: options.fullPage ?? true } : {}),
    }))
    return Buffer.isBuffer(shot) ? shot : Buffer.from(shot)
  }

  const html = renderHtml(subject)
  return await withCapturePage(async page => {
    await page.setContent(html, { waitUntil: 'load' })
    /*
     * Await fonts and measure in one round-trip. Playwright calls made from
     * inside a Bun matcher are comparatively expensive, so the element capture
     * keeps them to the minimum: one evaluate, then one screenshot.
     */
    const clip = await page.evaluate(async () => {
      await document.fonts.ready
      const rects = Array.from(document.body.children, element => element.getBoundingClientRect())
      if (rects.length === 0) return null
      const left = Math.floor(Math.min(...rects.map(rect => rect.left)))
      const top = Math.floor(Math.min(...rects.map(rect => rect.top)))
      const right = Math.ceil(Math.max(...rects.map(rect => rect.right)))
      const bottom = Math.ceil(Math.max(...rects.map(rect => rect.bottom)))
      return { height: bottom - top, width: right - left, x: left, y: top }
    })
    return await screenshotWithRetry(() => page.screenshot({
      animations: 'disabled',
      caret: 'hide',
      ...(clip ? { clip } : { fullPage: true }),
    }))
  })
}

/**
 * Apply a captured screenshot against the committed baseline for a key.
 *
 * The baseline is the only file written: a new one is written on first capture,
 * and an existing one is replaced only when `update` is true
 * (`--update-snapshots` / `UPDATE_SNAPSHOTS=1`). A comparison failure keeps the
 * diff in memory and throws without writing anything, so a mismatched run can
 * neither mutate a committed snapshot nor leave artifacts in the working tree.
 * Exported so tests can prove that guarantee without a browser.
 * @param file - The calling test file.
 * @param key - The snapshot key.
 * @param bytes - The captured PNG bytes.
 * @param options - Comparison options.
 * @param update - Whether to rewrite the baseline. Defaults to {@link updating}.
 * @throws {Error} An `AssertionError` when the capture differs from the baseline.
 */
export function commitScreenshot(
  file: string,
  key: string,
  bytes: Buffer,
  options: ScreenshotOptions = {},
  update = updating(),
): void {
  const { actual: actualPath, baseline, diff: diffPath } = snapshotPaths(file, key)

  if (update || !existsSync(baseline)) {
    writePngBytes(baseline, bytes)
    return
  }

  const expected = readFileSync(baseline)
  // Identical bytes are identical pixels; skip the decode and the pixel diff.
  if (expected.equals(bytes)) {
    rmSync(actualPath, { force: true })
    rmSync(diffPath, { force: true })
    return
  }

  const actual = PNG.sync.read(bytes)
  const comparison = comparePng(PNG.sync.read(expected), actual, options)
  if (comparison.pass) {
    /*
     * A passing comparison supersedes any artifacts a previous failing run
     * left beside the snapshot.
     */
    rmSync(actualPath, { force: true })
    rmSync(diffPath, { force: true })
    return
  }

  /*
   * A failure keeps the comparison in memory. Nothing is written to the disk:
   * a mismatched run must not leave artifacts in the working tree.
   */
  const message = `
matchScreenshot: "${key}" differs from ${baseline}
${`${comparison.diffPixels}/${comparison.total} pixels ` +
    `(${(comparison.ratio * 100).toFixed(2)}%) differ`}
the diff is kept in memory and not written to disk
  `.trim()
  const error = new Error(message)
  error.name = 'AssertionError'
  throw error
}

/**
 * Assert that a subject matches its committed screenshot.
 *
 * Mirrors `toMatchSnapshot`: when no snapshot exists (or `--update-snapshots` /
 * `UPDATE_SNAPSHOTS=1` is set) the capture is written and the call resolves;
 * otherwise the capture is compared and a mismatch throws. The diff is kept in
 * memory and never written to disk. A capture failure (for example a missing
 * browser) leaves every baseline untouched.
 *
 * This is an ordinary async function rather than an `expect.extend` matcher on
 * purpose: Bun drives async matchers synchronously on its event loop, which
 * makes the Playwright calls inside them dramatically slower than the identical
 * calls awaited normally.
 * @param subject - The subject to capture: a React element, Playwright page, or locator.
 * @param hint - Optional hint; the snapshot is keyed by test name and hint.
 * @param options - Comparison options.
 * @returns Resolves on a match or a written baseline; throws otherwise.
 */
export async function matchScreenshot(
  subject: ScreenshotSubject,
  hint?: string,
  options: ScreenshotOptions = {},
): Promise<void> {
  // Validate the subject.
  if (
    !subject
    || typeof subject !== 'object'
    || (!('type' in subject) && !isScreenshotTarget(subject))
  ) {
    const error = new Error('matchScreenshot: expected a React element, Playwright page, or locator')
    error.name = 'AssertionError'
    throw error
  }

  const file = resolvedCallerFile()
  const key = snapshotKey(file, hint)

  /*
   * Track the baseline before capturing: if acquisition fails, the baseline
   * must be treated as in scope (protected from pruning) rather than stale.
   */
  trackSnapshot(snapshotPaths(file, key).baseline)

  const bytes = await capture(subject, options)
  commitScreenshot(file, key, bytes, options)
}
