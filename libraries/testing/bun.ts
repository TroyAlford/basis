import { afterAll, afterEach } from 'bun:test'
import { rollbackDatabase } from '../server/testing/DatabaseFixture'
import { closeRuntime, withBrowser } from './browser'
import { cleanupRun } from './lifecycle'
import { stopServers } from './server'
import { cleanupTempDirectories, isolateTempDirectories } from './tempDirectory'
import { pruneSnapshots } from './test'

import './happydom'
import '../react/testing/bun/register'

/*
 * Isolate the process temp directory before the suite runs, so every test — and
 * every dependency or spawned child — writes inside `./.basis/tmp`, which the
 * run removes when it ends.
 */
isolateTempDirectories()

/* Warm the run-scoped browser during preload when an integration lane opts in. */
if (Bun.env.BASIS_SNAPSHOT_PRELOAD === '1') void withBrowser().catch(() => undefined)

afterEach(rollbackDatabase)
afterAll(() => { pruneSnapshots() })
afterAll(cleanupRun)
afterAll(stopServers)
afterAll(closeRuntime)
afterAll(cleanupTempDirectories)

/**
 * Stop run-scoped application servers and the snapshot runtime, remove the
 * project temp root and its managed Docker resources, then exit, when the run
 * is interrupted.
 * @param code - The exit code to report after teardown.
 */
const onSignal = (code: number): void => {
  void Promise.allSettled([cleanupRun(), stopServers(), closeRuntime()])
    .finally(() => {
      cleanupTempDirectories()
      process.exit(code)
    })
}

process.once('SIGINT', () => onSignal(130))
process.once('SIGTERM', () => onSignal(143))
