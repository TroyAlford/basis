import { afterAll } from 'bun:test'
import { closeRuntime, prepareBrowser } from './browser'
import { preparedLane } from './lane'
import { cleanupRun } from './lifecycle'
import { stopServers } from './server'
import { cleanupTempDirectories, isolateTempDirectories } from './tempDirectory'
import { pruneSnapshots } from './test'

/*
 * One preload owns the run lane and, eventually, the complete E2E environment.
 * The invoking command selects the lane; test registration rejects files from
 * any other lane.
 */

const lane = preparedLane()

/**
 * Turn one teardown failure into a reported error without stopping later cleanup.
 * @param label - The cleanup operation that failed.
 * @param operation - The cleanup operation.
 * @param errors - Collected failures.
 */
async function cleanupStep(
  label: string,
  operation: () => void | Promise<void>,
  errors: Error[],
): Promise<void> {
  try {
    await operation()
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    errors.push(new Error(`Basis: ${label} failed during teardown: ${detail}`, { cause: error }))
  }
}

let teardownRun: Promise<void> | null = null

/**
 * Tear down the run exactly once, in dependency order.
 *
 * Every operation is attempted even when an earlier one fails. The retained
 * promise makes repeated calls (test completion, a signal, and a failed
 * preparation) share one cleanup.
 * @returns A promise that settles when teardown finishes.
 */
const teardown = (): Promise<void> => {
  if (teardownRun) return teardownRun
  const errors: Error[] = []
  teardownRun = (async () => {
    await cleanupStep('snapshot pruning', pruneSnapshots, errors)
    await cleanupStep('browser shutdown', closeRuntime, errors)
    await cleanupStep('server shutdown', stopServers, errors)
    await cleanupStep('registered run cleanup', cleanupRun, errors)
    await cleanupStep('temporary directory cleanup', cleanupTempDirectories, errors)
    if (errors.length > 0) {
      throw new AggregateError(errors, `Basis: ${errors.length} teardown operation(s) failed`)
    }
  })()
  return teardownRun
}

afterAll(teardown)

/**
 * Run the same teardown path after an interruption.
 * @param code - Exit code to report.
 */
const onSignal = (code: number): void => {
  void teardown()
    .catch(error => process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`))
    .finally(() => process.exit(code))
}

process.once('SIGINT', () => onSignal(130))
process.once('SIGTERM', () => onSignal(143))

/*
 * Stage 1 keeps the browser-only environment for E2E registration tests.
 * Stage 2 replaces this branch with the complete PostgreSQL, Server and browser
 * preparation and removes happy-dom from the E2E lane.
 */
const preparation = (async () => {
  isolateTempDirectories()
  await import('./happydom')
  await import('../react/testing/bun/register')
  if (lane === 'screenshots' || lane === 'e2e') await prepareBrowser()
})()

try {
  await preparation
} catch (error) {
  try {
    await teardown()
  } catch (cleanupError) {
    const detail = cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
    if (error instanceof Error) {
      error.message = `${error.message}\n\nBasis: teardown also failed:\n${detail}`
    } else {
      process.stderr.write(`Basis: teardown also failed: ${detail}\n`)
    }
  }
  throw error
}
