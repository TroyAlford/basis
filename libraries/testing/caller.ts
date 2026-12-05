/**
 * The test-file suffixes Basis attributes to a source file.
 *
 * The command, not the process arguments, selects the lane. A `.test` file
 * belongs to the ordinary lane, a `.screenshot` file to the screenshot lane,
 * and a `.e2e` file to the end-to-end lane. Basis recognizes every suffix for
 * attribution, registration, and snapshot pruning, but Bun will not discover
 * the opt-in suffixes unless a command names their files explicitly.
 */
const TEST_FILE = /\.(test|screenshot|e2e)\.(ts|tsx|js|jsx)$/

/** The infrastructure lane a test file belongs to. */
export type TestLane = 'unit' | 'screenshots' | 'e2e'

/**
 * Resolve the lane for one test file.
 * @param file - The file path to classify.
 * @returns The lane, or null when the file is not a Basis test file.
 */
export function testLane(file: string): TestLane | null {
  const suffix = TEST_FILE.exec(file)?.[1]
  if (suffix === 'test') return 'unit'
  if (suffix === 'screenshot') return 'screenshots'
  if (suffix === 'e2e') return 'e2e'
  return null
}

/**
 * Whether a file is a Basis test file.
 * @param file - The file path to test.
 * @returns True for a supported test-file suffix.
 */
export function isTestFile(file: string): boolean {
  return testLane(file) !== null
}

/**
 * Resolve the test file that invoked the current code.
 *
 * The registration path resolves the declaring test file from the call stack;
 * frames from `node_modules` and non-test files are skipped. The harness module
 * is named `test.ts`, not `*.test.ts`, so it never matches.
 * @returns The caller's file path, or null when none can be found.
 */
export function callerFile(): string | null {
  const stack = new Error().stack ?? ''
  for (const line of stack.split('\n')) {
    /*
     * Bun omits the column at module registration, so a frame may end in
     * `:line` or `:line:column`. Both refer to the same source file.
     */
    const match = line.match(/\(?((?:\/|file:\/\/)[^()\s]+?):\d+(?::\d+)?\)?$/)
    if (!match) continue
    const file = match[1].replace(/^file:\/\//, '')
    if (file.includes('node_modules')) continue
    if (!isTestFile(file)) continue
    return file
  }
  return null
}
