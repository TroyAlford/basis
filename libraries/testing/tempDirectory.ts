import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { reapInstallRoots } from './containers'

/**
 * Temp-directory environment variables, in the order `os.tmpdir()` consults
 * them. Redirecting all three keeps `os.tmpdir()` — and therefore `mkdtemp`,
 * and any dependency or spawned child that uses either — inside this process's
 * private run root.
 */
const TEMP_ENV_KEYS = ['TMPDIR', 'TMP', 'TEMP'] as const

/** Project metadata directory. */
const METADATA = '.basis'
/** Temp parent under the project metadata directory. */
const TEMP = 'tmp'

/** The invocation directory captured before any test can change it. */
const INVOCATION_ROOT = resolve(process.cwd())

/** The stable project-local temp parent: `<invocation>/.basis/tmp`. */
const PROJECT_TEMP_ROOT = join(INVOCATION_ROOT, METADATA, TEMP)

/** The prefix used for one native process's private root. */
const RUN_PREFIX = `run-${process.pid}-`

/** This process's private disposable root, once isolated. */
let runRoot: string | null = null

/** How many times each fixture name has been used in this process. */
const used = new Map<string, number>()

/** The temp-directory environment values to restore when the run ends. */
const savedEnv = new Map<string, string | undefined>()

/**
 * Whether one host process is still alive.
 * @param pid - Process id.
 * @returns `true` when the process exists.
 */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * Reclaim private roots whose owning process has exited.
 *
 * Only roots with a dead `run-<pid>-` owner are removed. Active sibling roots
 * and the stable project parent are never touched.
 */
function removeAbandonedRuns(): void {
  let entries
  try {
    entries = readdirSync(PROJECT_TEMP_ROOT, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const match = /^run-(\d+)-/.exec(entry.name)
    if (!match) continue
    const pid = Number(match[1])
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid || alive(pid)) continue
    const directory = join(PROJECT_TEMP_ROOT, entry.name)
    reapInstallRoots([directory])
    rmSync(directory, { force: true, recursive: true })
  }
}

/**
 * Allocate this process's private temp root under the stable project parent.
 * @returns The absolute private root.
 */
function allocateRunRoot(): string {
  mkdirSync(PROJECT_TEMP_ROOT, { mode: 0o700, recursive: true })
  removeAbandonedRuns()
  return mkdtempSync(join(PROJECT_TEMP_ROOT, RUN_PREFIX))
}

/**
 * Point the process temp directory at one private root under `./.basis/tmp`.
 *
 * The testing preload calls this before the suite. Each native preload or
 * worker process gets a unique root, and every descendant inherits that root
 * through `TMPDIR`/`TMP`/`TEMP`. Calling it again is a no-op.
 * @returns The absolute private run root.
 */
export function isolateTempDirectories(): string {
  if (runRoot !== null) return runRoot
  runRoot = allocateRunRoot()
  for (const key of TEMP_ENV_KEYS) {
    savedEnv.set(key, process.env[key])
    process.env[key] = runRoot
  }
  return runRoot
}

/**
 * Create one deterministic fixture directory under this process's private root.
 *
 * Repeated labels receive a local numeric suffix. The stable project parent and
 * other processes' roots are never inspected or modified.
 * @param prefix - Deterministic directory name, normally the test's name.
 * @returns The absolute directory path.
 */
export function tempDirectory(prefix: string): string {
  const root = isolateTempDirectories()
  const count = (used.get(prefix) ?? 0) + 1
  used.set(prefix, count)
  const directory = join(root, count === 1 ? prefix : `${prefix}-${count}`)
  mkdirSync(directory, { recursive: true })
  return directory
}

/**
 * Remove this process's private run root and restore the temp environment.
 *
 * Container and volume cleanup is scoped to the exact private root. The stable
 * project parent and every sibling root remain in place. Idempotent.
 */
export function cleanupTempDirectories(): void {
  if (runRoot === null && savedEnv.size === 0) return
  for (const [key, value] of savedEnv) {
    if (value === undefined) Reflect.deleteProperty(process.env, key)
    else process.env[key] = value
  }
  savedEnv.clear()
  const root = runRoot
  runRoot = null
  if (root === null) return
  reapInstallRoots([root])
  rmSync(root, { force: true, recursive: true })
}

/**
 * The stable project-local temp parent, for callers that need to inspect it.
 * This parent is never a live process's disposable root.
 * @returns The absolute `<invocation>/.basis/tmp` path.
 */
export function projectTempRoot(): string {
  return PROJECT_TEMP_ROOT
}

/**
 * This process's private disposable temp root.
 * @returns The absolute private root.
 */
export function tempRoot(): string {
  return isolateTempDirectories()
}
