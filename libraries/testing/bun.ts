import { afterAll } from 'bun:test'
import { stopApplications } from './application'
import { closeRuntime, getBrowser } from './browser'
import { pruneSnapshots } from './cleanup'
import { cleanupRun } from './lifecycle'
import { cleanupTempDirectories, isolateTempDirectories } from './tempDirectory'

if (Bun.env.BASIS_NATIVE_HTTP !== '1') await import('./happydom')
import '../react/testing/bun/register'

/*
 * Isolate the process temp directory before the suite runs, so every test — and
 * every dependency or spawned child — writes inside `./.basis/tmp`, which the
 * run removes when it ends.
 */
isolateTempDirectories()

/* Warm the run-scoped browser during preload when an integration lane opts in. */
if (Bun.env.BASIS_SNAPSHOT_PRELOAD === '1') void getBrowser().catch(() => undefined)

afterAll(() => { pruneSnapshots() })
afterAll(async () => {
  await stopApplications()
  await cleanupRun()
})
afterAll(closeRuntime)
afterAll(cleanupTempDirectories)

/**
 * Stop run-scoped application servers and the snapshot runtime, remove the
 * project temp root and its managed Docker resources, then exit, when the run
 * is interrupted.
 * @param code - The exit code to report after teardown.
 */
const onSignal = (code: number): void => {
  void (async () => {
    await stopApplications()
    await cleanupRun()
    await closeRuntime()
    cleanupTempDirectories()
    process.exit(code)
  })()
}

process.once('SIGINT', () => onSignal(130))
process.once('SIGTERM', () => onSignal(143))
