import { runAsync } from 'basis/utilities'
import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDirectory } from './tempDirectory'

/*
 * The custom-suffix lanes are opt-in, so their behavior cannot be exercised by
 * the repository's default `bun test` discovery. These cases generate real
 * fixture files, run them in real child processes, and assert the public
 * matcher, registration, and pruning contract from the outside.
 */

const repoRoot = join(import.meta.dir, '..', '..')
const preload = join(repoRoot, 'libraries', 'testing', 'bun.ts')
const matcher = join(repoRoot, 'libraries', 'testing', 'matchScreenshot.ts')
const snapshots = join(repoRoot, 'libraries', 'testing', 'snapshots.ts')
const testModule = join(repoRoot, 'libraries', 'testing', 'test.ts')

/** Fixture directories created by this test, removed after the run. */
const created: string[] = []

afterAll(() => {
  for (const directory of created) rmSync(directory, { force: true, recursive: true })
})

/** The suffix-specific part of a generated fixture. */
interface Lane {
  /** Fixture filename. */
  name: string,
}

const SCREENSHOT: Lane = {
  name: 'lane.screenshot.tsx',
}

const E2E: Lane = {
  name: 'lane.e2e.ts',
}

/** A 1x1 PNG fixture used by the public matcher tests. */
const MATCH_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4AWPgEpH7DwABpAE8YfuNRQAAAABJRU5ErkJggg==',
  'base64',
)

/** A red 1x1 PNG fixture. */
const RED_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4AWP4z8DwHwAFAAH/e+m+7wAAAABJRU5ErkJggg==',
  'base64',
)

/** A green 1x1 PNG fixture. */
const GREEN_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4AWNg+M/wHwAEAQH/g5vEFwAAAABJRU5ErkJggg==',
  'base64',
)

/** A blue 1x1 PNG fixture. */
const BLUE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4AWNgYPj/HwADAgH/FAeIXAAAAABJRU5ErkJggg==',
  'base64',
)

/**
 * Build shared fixture imports and helpers.
 * @param bytes - The screenshot bytes expression. Defaults to the lane capture string.
 * @returns Fixture source.
 */
function preamble(bytes = "Buffer.from('basis-lane-capture')"): string {
  return `
import { expect } from 'bun:test'
import type { Locator } from 'playwright'
import { matchScreenshot } from ${JSON.stringify(matcher)}
import { describe, test } from ${JSON.stringify(testModule)}

const BYTES = ${bytes}
const TARGET = {
  evaluate: async () => undefined,
  screenshot: async () => BYTES,
} as unknown as Locator
  `.trim()
}

/**
 * A helper in a non-test file that captures through the public matcher.
 * @returns The helper source.
 */
function helperFixture(): string {
  return `
import type { Locator } from 'playwright'
import { matchScreenshot } from ${JSON.stringify(matcher)}

export async function captureFromHelper(target: Locator): Promise<void> {
  await matchScreenshot(target)
}
  `.trim()
}

/**
 * A fixture proving composed names, numbering, hints, imported helpers, and validation.
 * @returns The fixture source.
 */
function identityFixture(): string {
  return `
${preamble()}
import { captureFromHelper } from './helpers'

describe('Editor', () => {
  describe('Selection', () => {
    test('renders the selected state', async () => {
      await matchScreenshot(TARGET)
    })
  })
})

test('repeats captures', async () => {
  await matchScreenshot(TARGET)
  await matchScreenshot(TARGET)
  await matchScreenshot(TARGET, 'hover')
  await matchScreenshot(TARGET, 'hover')
})

test('uses an imported helper', async () => {
  await captureFromHelper(TARGET)
})

test('rejects an unsupported subject', async () => {
  await expect(matchScreenshot(undefined as never)).rejects.toThrow('expected a React element')
})
  `.trim()
}

/**
 * A fixture whose concurrent tests must not share execution context.
 * @returns The fixture source.
 */
function overlapFixture(): string {
  return `
${preamble()}

let aReady!: () => void
let bReady!: () => void
let aDone!: () => void
const aReadyPromise = new Promise<void>(resolve => { aReady = resolve })
const bReadyPromise = new Promise<void>(resolve => { bReady = resolve })
const aDonePromise = new Promise<void>(resolve => { aDone = resolve })

test.concurrent('first overlap', async () => {
  await matchScreenshot(TARGET)
  aReady()
  await bReadyPromise
  await matchScreenshot(TARGET)
  aDone()
})

test.concurrent('second overlap', async () => {
  await aReadyPromise
  await matchScreenshot(TARGET)
  bReady()
  await aDonePromise
  await matchScreenshot(TARGET)
})
  `.trim()
}

/**
 * A fixture whose fully executed update must prune an orphaned baseline.
 * @returns The fixture source.
 */
function pruneFixture(): string {
  return `
${preamble()}

test('keeps the capture', async () => {
  await matchScreenshot(TARGET)
})
  `.trim()
}

/**
 * A fixture that registers one test but never captures a screenshot.
 * @returns The fixture source.
 */
function noCaptureFixture(): string {
  return `
${preamble()}

test('does not capture', async () => {})
  `.trim()
}

/**
 * A fixture with one selected and one filtered test.
 * @returns The fixture source.
 */
function selectionFixture(): string {
  return `
${preamble()}

test('kept capture', async () => {
  await matchScreenshot(TARGET)
})

test('filtered capture', async () => {
  await matchScreenshot(TARGET)
})
  `.trim()
}

/**
 * A fixture with one focused test.
 * @returns The fixture source.
 */
function onlyFixture(): string {
  return `
${preamble()}

test.only('only capture', async () => {
  await matchScreenshot(TARGET)
})
  `.trim()
}

/**
 * A fixture with only one focused describe group.
 * @returns The fixture source.
 */
function describeOnlyFixture(): string {
  return `
${preamble()}

describe.only('focused group', () => {
  test('focused capture', async () => {
    await matchScreenshot(TARGET)
  })
})
  `.trim()
}

/**
 * A fixture whose skipped describe contains no tests.
 * @returns The fixture source.
 */
function describeSkipFixture(): string {
  return `
${preamble()}

test('kept capture', async () => {
  await matchScreenshot(TARGET)
})

describe.skip('skipped group', () => {})
  `.trim()
}

/**
 * A fixture with one selected and one skipped test.
 * @returns The fixture source.
 */
function skipFixture(): string {
  return `
${preamble()}

test('kept capture', async () => {
  await matchScreenshot(TARGET)
})

test.skip('skipped capture', async () => {
  await matchScreenshot(TARGET)
})
  `.trim()
}

/**
 * A fixture whose only capture fails after its identity was recorded.
 * @returns The fixture source.
 */
function captureFailureFixture(): string {
  return `
${preamble()}

test('failed capture', async () => {
  const failing = {
    evaluate: async () => undefined,
    screenshot: async () => { throw new Error('capture failed') },
  } as unknown as Locator
  await matchScreenshot(failing)
})
  `.trim()
}

/**
 * A fixture whose one capture returns the supplied PNG bytes.
 * @param name - The test name, which also derives the baseline filename.
 * @param bytes - The captured PNG bytes.
 * @param options - The comparison options expression. Defaults to none.
 * @returns The fixture source.
 */
function captureFixture(name: string, bytes: Buffer, options = '{}'): string {
  const encoded = JSON.stringify(bytes.toString('base64'))
  return `
${preamble(`Buffer.from(${encoded}, 'base64')`)}

test(${JSON.stringify(name)}, async () => {
  await matchScreenshot(TARGET, undefined, ${options})
})
  `.trim()
}

/**
 * A fixture that calls the matcher outside a Basis-registered test.
 * @returns The fixture source.
 */
function contextFailureFixture(): string {
  return `
import { expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import type { Locator } from 'playwright'
import { matchScreenshot } from ${JSON.stringify(matcher)}
import { snapshotDirectory } from ${JSON.stringify(snapshots)}

const TARGET = {
  evaluate: async () => undefined,
  screenshot: async () => Buffer.from('should not capture'),
} as unknown as Locator

test('requires a Basis test context', async () => {
  await expect(matchScreenshot(TARGET)).rejects.toThrow('matchScreenshot requires a Basis test context')
  expect(existsSync(snapshotDirectory(import.meta.path))).toBe(false)
})
  `.trim()
}

/**
 * Write a fixture directory with a linked dependency tree.
 * @param files - Fixture sources keyed by file name.
 * @param withPreload - Whether to register the testing preload (needed for pruning).
 * @returns The fixture directory.
 */
function fixture(files: Record<string, string>, withPreload = true): string {
  const directory = tempDirectory('basis-test-lane')
  created.push(directory)
  symlinkSync(join(repoRoot, 'node_modules'), join(directory, 'node_modules'), 'dir')
  if (withPreload) {
    writeFileSync(
      join(directory, 'bunfig.toml'),
      `[test]\npreload = [${JSON.stringify(preload)}]\n`,
    )
  }
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(directory, name), content)
  }
  return directory
}

/**
 * Run a child Bun test process.
 * @param directory - The fixture directory.
 * @param args - Arguments after `test`.
 * @param env - Extra environment variables.
 * @returns The exit code and combined output.
 */
async function run(
  directory: string,
  args: string[],
  env: Record<string, string> = {},
): Promise<{ code: number, output: string }> {
  const result = await runAsync(process.execPath, ['test', ...args], {
    cwd: directory,
    env,
  })
  return { code: result.exitCode, output: `${result.stdout}\n${result.stderr}` }
}

/**
 * Resolve a fixture's snapshot directory.
 * @param directory - The fixture directory.
 * @param name - The fixture filename.
 * @returns The snapshot directory.
 */
function snapshotDir(directory: string, name: string): string {
  return join(directory, '__screenshots__', name)
}

/**
 * Write a committed baseline into a fixture's snapshot directory.
 * @param directory - The fixture directory.
 * @param name - The fixture filename.
 * @param stem - The baseline filename stem.
 * @param bytes - The baseline contents.
 */
function writeBaseline(directory: string, name: string, stem: string, bytes: string | Buffer): void {
  mkdirSync(snapshotDir(directory, name), { recursive: true })
  writeFileSync(join(snapshotDir(directory, name), `${stem}.png`), bytes)
}

/**
 * Read a fixture baseline's contents.
 * @param directory - The fixture directory.
 * @param name - The fixture filename.
 * @param stem - The baseline filename stem.
 * @returns The baseline bytes.
 */
function readBaseline(directory: string, name: string, stem: string): string {
  return readFileSync(join(snapshotDir(directory, name), `${stem}.png`), 'utf8')
}

/**
 * Read a fixture baseline's raw bytes.
 * @param directory - The fixture directory.
 * @param name - The fixture filename.
 * @param stem - The baseline filename stem.
 * @returns The baseline bytes.
 */
function readBaselineBytes(directory: string, name: string, stem: string): Buffer {
  return readFileSync(join(snapshotDir(directory, name), `${stem}.png`))
}

/**
 * Whether a fixture baseline exists.
 * @param directory - The fixture directory.
 * @param name - The fixture filename.
 * @param stem - The baseline filename stem.
 * @returns Whether the file exists.
 */
function hasBaseline(directory: string, name: string, stem: string): boolean {
  return existsSync(join(snapshotDir(directory, name), `${stem}.png`))
}

describe('custom test lanes', () => {
  test('runs and attributes lane.screenshot.tsx', async () => {
    const directory = fixture({
      'helpers.ts': helperFixture(),
      [SCREENSHOT.name]: identityFixture(),
    })
    const result = await run(directory, [`./${SCREENSHOT.name}`])

    expect(result.code).toBe(0)
    expect(hasBaseline(directory, SCREENSHOT.name, 'editor-selection-renders-the-selected-state-1'))
      .toBe(true)
    expect(hasBaseline(directory, SCREENSHOT.name, 'repeats-captures-1')).toBe(true)
    expect(hasBaseline(directory, SCREENSHOT.name, 'repeats-captures-2')).toBe(true)
    expect(hasBaseline(directory, SCREENSHOT.name, 'repeats-captures-hover-1')).toBe(true)
    expect(hasBaseline(directory, SCREENSHOT.name, 'repeats-captures-hover-2')).toBe(true)
    expect(hasBaseline(directory, SCREENSHOT.name, 'uses-an-imported-helper-1')).toBe(true)
    expect(existsSync(snapshotDir(directory, 'helpers.ts'))).toBe(false)
  })

  test('gives overlapping tests separate identities and counters', async () => {
    const directory = fixture({ [SCREENSHOT.name]: overlapFixture() })
    const result = await run(directory, [`./${SCREENSHOT.name}`, '--timeout', '5000'])

    expect(result.code).toBe(0)
    expect(readdirSync(snapshotDir(directory, SCREENSHOT.name)).sort()).toEqual([
      'first-overlap-1.png',
      'first-overlap-2.png',
      'second-overlap-1.png',
      'second-overlap-2.png',
    ])
  })

  test('does not auto-discover the heavy lanes from the default command', async () => {
    const directory = fixture({
      'fast.test.ts': "import { expect, test } from 'bun:test'\ntest('fast only', () => expect(1).toBe(1))\n",
      'ignored.e2e.ts': "throw new Error('e2e lane was auto-discovered')\n",
      'ignored.screenshot.tsx': "throw new Error('screenshot lane was auto-discovered')\n",
    }, false)
    const result = await run(directory, [])

    expect(result.output).not.toContain('was auto-discovered')
    expect(result.code).toBe(0)
  })

  test('runs an ordinary screenshot test with CI enabled', async () => {
    const directory = fixture({ [SCREENSHOT.name]: pruneFixture() })
    const result = await run(directory, [`./${SCREENSHOT.name}`], { CI: 'true' })

    expect(result.code).toBe(0)
    expect(result.output).toContain('pass')
    expect(hasBaseline(directory, SCREENSHOT.name, 'keeps-the-capture-1')).toBe(true)
  })

  test('rejects .only registration with CI enabled', async () => {
    const directory = fixture({ [SCREENSHOT.name]: onlyFixture() })
    const result = await run(directory, [`./${SCREENSHOT.name}`], { CI: 'true' })

    expect(result.code).not.toBe(0)
    expect(result.output).toContain('.only is disabled in CI')
  })

  test('prunes an orphan after a fully executed update', async () => {
    const directory = fixture({ [SCREENSHOT.name]: pruneFixture() })
    writeBaseline(directory, SCREENSHOT.name, 'keeps-the-capture-1', 'kept')
    writeBaseline(directory, SCREENSHOT.name, 'keeps-the-capture-1.actual', 'actual')
    writeBaseline(directory, SCREENSHOT.name, 'keeps-the-capture-1.diff', 'diff')
    writeBaseline(directory, SCREENSHOT.name, 'orphan-1', 'orphan')

    const result = await run(directory, [`./${SCREENSHOT.name}`], { UPDATE_SNAPSHOTS: '1' })

    expect(result.code).toBe(0)
    expect(hasBaseline(directory, SCREENSHOT.name, 'keeps-the-capture-1')).toBe(true)
    expect(hasBaseline(directory, SCREENSHOT.name, 'keeps-the-capture-1.actual')).toBe(true)
    expect(hasBaseline(directory, SCREENSHOT.name, 'keeps-the-capture-1.diff')).toBe(true)
    expect(hasBaseline(directory, SCREENSHOT.name, 'orphan-1')).toBe(false)
  })

  test('ignores a missing snapshot directory during update', async () => {
    const directory = fixture({ [SCREENSHOT.name]: noCaptureFixture() })

    const result = await run(directory, [`./${SCREENSHOT.name}`], { UPDATE_SNAPSHOTS: '1' })

    expect(result.code).toBe(0)
    expect(existsSync(snapshotDir(directory, SCREENSHOT.name))).toBe(false)
  })

  test('never prunes outside the originating file directory', async () => {
    const directory = fixture({
      'other.screenshot.tsx': pruneFixture(),
      [SCREENSHOT.name]: pruneFixture(),
    })
    writeBaseline(directory, SCREENSHOT.name, 'keeps-the-capture-1', 'kept')
    writeBaseline(directory, SCREENSHOT.name, 'orphan-1', 'orphan')
    writeBaseline(directory, 'other.screenshot.tsx', 'orphan-1', 'other-orphan')

    const result = await run(directory, [`./${SCREENSHOT.name}`], { UPDATE_SNAPSHOTS: '1' })

    expect(result.code).toBe(0)
    expect(hasBaseline(directory, SCREENSHOT.name, 'orphan-1')).toBe(false)
    expect(readBaseline(directory, 'other.screenshot.tsx', 'orphan-1')).toBe('other-orphan')
  })

  test('never prunes without an explicit update', async () => {
    const directory = fixture({ [SCREENSHOT.name]: pruneFixture() })
    writeBaseline(directory, SCREENSHOT.name, 'keeps-the-capture-1', 'basis-lane-capture')
    writeBaseline(directory, SCREENSHOT.name, 'orphan-1', 'orphan')

    const result = await run(directory, [`./${SCREENSHOT.name}`])

    expect(result.code).toBe(0)
    expect(hasBaseline(directory, SCREENSHOT.name, 'orphan-1')).toBe(true)
  })

  test('preserves baselines when -t filters a custom-suffix file', async () => {
    const directory = fixture({ [SCREENSHOT.name]: selectionFixture() })
    writeBaseline(directory, SCREENSHOT.name, 'kept-capture-1', 'kept')
    writeBaseline(directory, SCREENSHOT.name, 'filtered-capture-1', 'filtered')
    writeBaseline(directory, SCREENSHOT.name, 'orphan-1', 'orphan')

    const result = await run(directory, [`./${SCREENSHOT.name}`, '-t', 'kept capture'], {
      UPDATE_SNAPSHOTS: '1',
    })

    expect(result.code).toBe(0)
    expect(readBaseline(directory, SCREENSHOT.name, 'filtered-capture-1')).toBe('filtered')
    expect(hasBaseline(directory, SCREENSHOT.name, 'orphan-1')).toBe(true)
  })

  test('preserves baselines when test.only focuses execution', async () => {
    const directory = fixture({ [SCREENSHOT.name]: onlyFixture() })
    writeBaseline(directory, SCREENSHOT.name, 'only-capture-1', 'basis-lane-capture')
    writeBaseline(directory, SCREENSHOT.name, 'orphan-1', 'orphan')

    const result = await run(directory, [`./${SCREENSHOT.name}`], {
      CI: 'false',
      UPDATE_SNAPSHOTS: '1',
    })

    expect(result.code).toBe(0)
    expect(readBaseline(directory, SCREENSHOT.name, 'only-capture-1')).toBe('basis-lane-capture')
    expect(hasBaseline(directory, SCREENSHOT.name, 'orphan-1')).toBe(true)
  })

  test('preserves baselines when describe.only focuses execution', async () => {
    const directory = fixture({ [SCREENSHOT.name]: describeOnlyFixture() })
    writeBaseline(directory, SCREENSHOT.name, 'focused-group-focused-capture-1', 'basis-lane-capture')
    writeBaseline(directory, SCREENSHOT.name, 'orphan-1', 'orphan')

    const result = await run(directory, [`./${SCREENSHOT.name}`], {
      CI: 'false',
      UPDATE_SNAPSHOTS: '1',
    })

    expect(result.code).toBe(0)
    expect(readBaseline(directory, SCREENSHOT.name, 'focused-group-focused-capture-1'))
      .toBe('basis-lane-capture')
    expect(hasBaseline(directory, SCREENSHOT.name, 'orphan-1')).toBe(true)
  })

  test('preserves baselines when describe.skip excludes a suite', async () => {
    const directory = fixture({ [SCREENSHOT.name]: describeSkipFixture() })
    writeBaseline(directory, SCREENSHOT.name, 'kept-capture-1', 'basis-lane-capture')
    writeBaseline(directory, SCREENSHOT.name, 'orphan-1', 'orphan')

    const result = await run(directory, [`./${SCREENSHOT.name}`], { UPDATE_SNAPSHOTS: '1' })

    expect(result.code).toBe(0)
    expect(readBaseline(directory, SCREENSHOT.name, 'kept-capture-1')).toBe('basis-lane-capture')
    expect(hasBaseline(directory, SCREENSHOT.name, 'orphan-1')).toBe(true)
  })

  test('preserves baselines when a custom-suffix file skips a test', async () => {
    const directory = fixture({ [E2E.name]: skipFixture() })
    writeBaseline(directory, E2E.name, 'kept-capture-1', 'kept')
    writeBaseline(directory, E2E.name, 'skipped-capture-1', 'skipped')
    writeBaseline(directory, E2E.name, 'orphan-1', 'orphan')

    const result = await run(directory, [`./${E2E.name}`], { UPDATE_SNAPSHOTS: '1' })

    expect(result.code).toBe(0)
    expect(readBaseline(directory, E2E.name, 'kept-capture-1')).toBe('basis-lane-capture')
    expect(readBaseline(directory, E2E.name, 'skipped-capture-1')).toBe('skipped')
    expect(hasBaseline(directory, E2E.name, 'orphan-1')).toBe(true)
  })

  test('preserves the baseline when a capture fails during an update', async () => {
    const directory = fixture({ [SCREENSHOT.name]: captureFailureFixture() })
    writeBaseline(directory, SCREENSHOT.name, 'failed-capture-1', 'original')
    writeBaseline(directory, SCREENSHOT.name, 'orphan-1', 'orphan')

    const result = await run(directory, [`./${SCREENSHOT.name}`], { UPDATE_SNAPSHOTS: '1' })

    expect(result.code).not.toBe(0)
    expect(result.output).toContain('capture failed')
    expect(readBaseline(directory, SCREENSHOT.name, 'failed-capture-1')).toBe('original')
    expect(hasBaseline(directory, SCREENSHOT.name, 'orphan-1')).toBe(true)
  })

  test('rejects without a Basis test context and creates no PNG', async () => {
    const directory = fixture({ [SCREENSHOT.name]: contextFailureFixture() }, false)
    const result = await run(directory, [`./${SCREENSHOT.name}`])

    expect(result.code).toBe(0)
    expect(result.output).toContain('pass')
    expect(existsSync(snapshotDir(directory, SCREENSHOT.name))).toBe(false)
  })
})

describe('public screenshot assertion', () => {
  test('resolves when the capture matches the committed baseline', async () => {
    const name = 'matches a committed capture'
    const stem = 'matches-a-committed-capture-1'
    const bytes = MATCH_PNG
    const directory = fixture({ [SCREENSHOT.name]: captureFixture(name, bytes) })
    writeBaseline(directory, SCREENSHOT.name, stem, bytes)

    const result = await run(directory, [`./${SCREENSHOT.name}`])

    expect(result.code).toBe(0)
    expect(result.output).toContain('pass')
    expect(readBaselineBytes(directory, SCREENSHOT.name, stem).equals(bytes)).toBe(true)
  })

  test('rejects a mismatched capture without mutating the baseline or writing artifacts', async () => {
    const name = 'rejects a mismatched capture'
    const stem = 'rejects-a-mismatched-capture-1'
    const baselineBytes = RED_PNG
    const directory = fixture({
      [SCREENSHOT.name]: captureFixture(
        name,
        GREEN_PNG,
        '{ maxDiffPixels: 0 }',
      ),
    })
    writeBaseline(directory, SCREENSHOT.name, stem, baselineBytes)

    const result = await run(directory, [`./${SCREENSHOT.name}`])

    expect(result.code).not.toBe(0)
    expect(result.output).toContain('differs from')
    expect(readBaselineBytes(directory, SCREENSHOT.name, stem).equals(baselineBytes)).toBe(true)
    expect(existsSync(join(snapshotDir(directory, SCREENSHOT.name), `${stem}.actual.png`))).toBe(false)
    expect(existsSync(join(snapshotDir(directory, SCREENSHOT.name), `${stem}.diff.png`))).toBe(false)
  })

  test('rewrites the baseline when the update is explicit', async () => {
    const name = 'rewrites the baseline on update'
    const stem = 'rewrites-the-baseline-on-update-1'
    const next = BLUE_PNG
    const directory = fixture({ [SCREENSHOT.name]: captureFixture(name, next) })
    writeBaseline(directory, SCREENSHOT.name, stem, RED_PNG)

    const result = await run(directory, [`./${SCREENSHOT.name}`], { UPDATE_SNAPSHOTS: '1' })

    expect(result.code).toBe(0)
    expect(readBaselineBytes(directory, SCREENSHOT.name, stem).equals(next)).toBe(true)
  })
})
