import { afterAll } from 'bun:test'
import { closeRuntime, prepareBrowser } from './browser'
import { laneFromArgv } from './caller'
import { setRunLane } from './lane'
import { cleanupRun } from './lifecycle'
import { stopServers } from './server'
import { cleanupTempDirectories, isolateTempDirectories } from './tempDirectory'
import { pruneSnapshots } from './test'

/*
 * One preload owns the run lane and, eventually, the complete E2E environment.
 * The lane is selected once from Bun's first explicit test-file argument; test
 * registration rejects files from any other lane.
 */

isolateTempDirectories()

const lane = laneFromArgv(process.argv)
setRunLane(lane)
Bun.env.BASIS_TEST_LANE = lane

/*
 * Stage 1 keeps the browser-only environment for E2E registration tests.
 * Stage 2 replaces this branch with the complete PostgreSQL, Server and browser
 * preparation and removes happy-dom from the E2E lane.
 */
await import('./happydom')
await import('../react/testing/bun/register')

if (lane === 'screenshot' || lane === 'e2e') await prepareBrowser()

let teardownRun: Promise<void> | null = null

/**
 * Tear down the run exactly once, in dependency order.
 * @returns A promise that settles when teardown finishes.
 */
const teardown = (): Promise<void> => {
  if (teardownRun) return teardownRun
  teardownRun = (async () => {
    pruneSnapshots()
    await closeRuntime()
    await stopServers()
    await cleanupRun()
    cleanupTempDirectories()
  })()
  return teardownRun
}

afterAll(teardown)

/**
 * Run the same teardown path after an interruption.
 * @param code - Exit code to report.
 */
const onSignal = (code: number): void => {
  void teardown().finally(() => process.exit(code))
}

process.once('SIGINT', () => onSignal(130))
process.once('SIGTERM', () => onSignal(143))
