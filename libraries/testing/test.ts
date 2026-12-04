import { describe as bunDescribe, test as bunTest } from 'bun:test'
import { AsyncLocalStorage } from 'node:async_hooks'
import { readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { callerFile } from './caller'
import { formatSnapshotKey, slug } from './naming'
import { snapshotDirectory } from './snapshots'
import { updating } from './update'

/*
 * Test registration records the originating file and composed test name, then
 * runs each callback under one execution context. Screenshot identity and
 * orphan pruning both read the same file-scoped state.
 *
 * Completion means every registered callback returned successfully. A skipped,
 * filtered, focused, or failed callback leaves its identity pending, so pruning
 * only happens when complete registration can be established. This deliberately
 * does not reconstruct Bun's runner result, hooks, retries, or scheduling.
 */

/** The declared test identities and screenshots owned by one test file. */
interface FileState {
  /** Tests that have not completed successfully. */
  readonly pending: Set<symbol>,
  /** Screenshot keys referenced by completed or in-flight captures. */
  readonly referenced: Set<string>,
}

/** One test execution's immutable identity and per-test screenshot counters. */
interface TestContext {
  /** Screenshot counters for this execution, keyed by hint. */
  readonly counts: Map<string, number>,
  /** The test file that declared the test. */
  readonly file: string,
  /** The composed test name. */
  readonly name: string,
  /** The file-scoped state shared by every test in the file. */
  readonly state: FileState,
}

/** The test timeout or options supported by {@link test}. */
type TestOptions = number | {
  /** Number of times to repeat the test. */
  repeats?: number,
  /** Number of retries after failure. */
  retry?: number,
  /** Test timeout in milliseconds. */
  timeout?: number,
}

/** A callback accepted by {@link test}. */
type TestBody = () => unknown

/** A test registration function. */
type TestRegistration = (label: string, body: TestBody, options?: TestOptions) => void

/** A describe body. */
type DescribeBody = () => unknown

/** A describe registration function. */
type DescribeRegistration = (label: string, body: DescribeBody) => void

const files = new Map<string, FileState>()
const storage = new AsyncLocalStorage<TestContext>()
const describeStack: string[] = []

/**
 * Resolve or create the state owned by one test file.
 * @param file - The test file path.
 * @returns Its file-scoped state.
 */
function stateFor(file: string): FileState {
  let state = files.get(file)
  if (!state) {
    state = { pending: new Set(), referenced: new Set() }
    files.set(file, state)
  }
  return state
}

/**
 * Compose the current describe chain with one test label.
 * @param label - The test label.
 * @returns The full test name.
 */
function testName(label: string): string {
  return [...describeStack, label].filter(Boolean).join(' ')
}

/**
 * Wrap one Bun registration function with Basis test attribution.
 *
 * The identity is recorded at registration, so a test that never runs keeps the
 * file pending. It is removed only after the callback resolves successfully.
 * @param native - The Bun registration function to delegate to.
 * @returns A Basis registration function with the supported direct signature.
 */
function register(native: TestRegistration): TestRegistration {
  return (label, body, options): void => {
    const file = callerFile()
    if (!file) throw new Error('Basis test registration requires a test file')

    const name = testName(label)
    const state = stateFor(file)
    const identity = Symbol(name)
    state.pending.add(identity)

    native(label, async () => {
      state.pending.add(identity)

      await storage.run({
        counts: new Map(),
        file,
        name,
        state,
      }, body)

      state.pending.delete(identity)
    }, options)
  }
}

/**
 * Wrap one Bun describe registration function so nested names compose.
 * @param native - The Bun describe registration function.
 * @returns A Basis describe registration function.
 */
function registerDescribe(native: DescribeRegistration): DescribeRegistration {
  return (label, body): void => {
    native(label, () => {
      describeStack.push(label)
      try {
        return body()
      } finally {
        describeStack.pop()
      }
    })
  }
}

/** A test registered with Basis screenshot attribution. */
export const test = Object.assign(register(bunTest), {
  concurrent: register(bunTest.concurrent),
  only: register(bunTest.only),
  serial: register(bunTest.serial),
  skip: register(bunTest.skip),
})

/** Alias of {@link test}. */
export const it = test

/** A test group whose name composes into its children's screenshot identities. */
export const describe = Object.assign(registerDescribe(bunDescribe), {
  concurrent: registerDescribe(bunDescribe.concurrent),
  only: registerDescribe(bunDescribe.only),
  serial: registerDescribe(bunDescribe.serial),
  skip: registerDescribe(bunDescribe.skip),
})

/**
 * Allocate the next screenshot identity for the active test.
 *
 * Counters are per test execution and per hint, so repeated captures keep the
 * existing `<test name> [<hint>] <n>` filename convention. The key is recorded
 * as referenced immediately, before capture, so a capture failure keeps its
 * baseline in scope.
 * @param hint - Optional hint disambiguating multiple captures in one test.
 * @returns The declaring test file and snapshot key.
 * @throws {Error} When called outside a Basis-registered test.
 */
export function nextScreenshot(hint?: string): { file: string, key: string } {
  const context = storage.getStore()
  if (!context) throw new Error('matchScreenshot requires a Basis test context')

  const count = context.counts.get(hint ?? '') ?? 0
  const index = count + 1
  context.counts.set(hint ?? '', index)

  const key = formatSnapshotKey(context.name, hint, index)
  context.state.referenced.add(key)
  return { file: context.file, key }
}

/**
 * Prune orphaned committed screenshots for fully completed test files.
 *
 * Runs only during explicit snapshot updates. A file with any pending test is
 * skipped, which conservatively covers skipped, filtered, focused, and failed
 * callbacks. Only the file's own snapshot directory is considered, and only
 * committed `*.png` baselines are removed; transient actual/diff artifacts are
 * left alone.
 */
export function pruneSnapshots(): void {
  if (!updating()) return

  for (const [file, state] of files) {
    if (state.pending.size !== 0) continue

    const directory = snapshotDirectory(file)
    const referenced = new Set([...state.referenced].map(key => `${slug(key)}.png`))

    let entries: string[]
    try {
      entries = readdirSync(directory)
    } catch {
      continue
    }

    for (const entry of entries) {
      if (!entry.endsWith('.png')) continue
      if (entry.endsWith('.actual.png') || entry.endsWith('.diff.png')) continue
      if (referenced.has(entry)) continue
      rmSync(join(directory, entry), { force: true })
    }
  }
}
