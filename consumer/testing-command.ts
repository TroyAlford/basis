import { runAsync } from 'basis/utilities'
import { readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
// The CLI owns file selection and must reuse the canonical internal classifier.
// eslint-disable-next-line @basis/no-direct-testing-internals
import type { TestLane } from '../libraries/testing/caller'
// eslint-disable-next-line @basis/no-direct-testing-internals
import { testLane } from '../libraries/testing/caller'

/** Directories Basis never descends into while selecting tests. */
const SKIPPED_DIRECTORIES = new Set(['.basis', '.git', 'node_modules'])

/** The lane execution order for a bare `basis test`. */
const LANES: readonly TestLane[] = ['unit', 'screenshots', 'e2e']

/**
 * Recursively collect regular test files beneath one directory.
 * Symlinks are never followed; skipped directories are pruned before descent.
 * @param root - Project root used to produce relative paths.
 * @param directory - Directory currently being read.
 * @returns Matching relative file paths.
 */
function collect(root: string, directory: string): string[] {
  const files: string[] = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIPPED_DIRECTORIES.has(entry.name)) continue
      files.push(...collect(root, join(directory, entry.name)))
      continue
    }
    if (!entry.isFile()) continue
    const path = join(directory, entry.name)
    if (testLane(path) !== null) files.push(relative(root, path))
  }
  return files
}

/**
 * Resolve the lanes requested by a `basis test` invocation.
 * @param args - Arguments after `test`.
 * @returns The selected lanes, or null for an unsupported invocation.
 */
function requestedLanes(args: readonly string[]): readonly TestLane[] | null {
  if (args.length === 0) return LANES
  if (args.length !== 1) return null
  const lane = LANES.find(candidate => candidate === args[0])
  return lane === undefined ? null : [lane]
}

/**
 * Run native Bun tests for one selected lane.
 * @param cwd - Application root used as the native process working directory.
 * @param lane - Lane to execute.
 * @param files - Absolute test files selected for the lane.
 * @returns Bun's exit status.
 */
async function runLane(cwd: string, lane: TestLane, files: readonly string[]): Promise<number> {
  const result = await runAsync(process.execPath, [
    'test',
    ...(lane === 'unit' ? ['--parallel'] : []),
    ...files,
  ], {
    cwd,
    env: { BASIS_TEST_LANE: lane },
    stdio: 'inherit',
  })
  return result.exitCode
}

/**
 * Execute the canonical Basis test command.
 * @param args - Arguments after `test`.
 * @param root - Project root used by selection.
 * @param source - Whether this is the Basis source checkout.
 * @returns The process exit code.
 */
export async function runTest(args: readonly string[], root: string, source: boolean): Promise<number> {
  const lanes = requestedLanes(args)
  if (lanes === null) {
    process.stderr.write('usage: bun basis test [unit|screenshots|e2e]\n')
    return 1
  }

  const files = collect(root, root).sort()
  for (const lane of lanes) {
    const selected = files.filter(file => testLane(file) === lane)
    if (selected.length === 0) {
      process.stdout.write(`[basis] no ${lane} test files found.\n`)
      continue
    }
    const cwd = source && lane === 'e2e' ? join(root, 'testing', 'e2e') : root
    const absolute = selected.map(file => resolve(root, file))
    try {
      const code = await runLane(cwd, lane, absolute)
      if (code !== 0) return code
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      process.stderr.write(`[basis] failed to start the ${lane} test lane: ${detail}\n`)
      if (/E2BIG|argument list too long/i.test(detail)) {
        process.stderr.write(
          `[basis] the complete ${lane} file list exceeds the operating system argument limit; ` +
            'Basis will not split the run silently.\n',
        )
      }
      return 1
    }
  }
  return 0
}
