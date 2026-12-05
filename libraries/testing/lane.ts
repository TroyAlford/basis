import { randomUUID } from 'node:crypto'
import type { TestLane } from './caller'
import { testLane } from './caller'

let runLane: TestLane = 'unit'
const runId = randomUUID()

/**
 * Record the immutable infrastructure lane for this invocation.
 * @param lane - The lane selected from the first explicit file.
 */
export function setRunLane(lane: TestLane): void {
  runLane = lane
}

/**
 * Read the prepared infrastructure lane.
 * @returns The lane selected during preload.
 */
export function preparedLane(): TestLane {
  return runLane
}

/**
 * The private identity for this invocation.
 * @returns The run identity allocated during preload.
 */
export function runIdentity(): string {
  return runId
}

/**
 * Reject registration from a file that belongs to another lane.
 * @param file - The declaring test file.
 */
export function assertRegistrationLane(file: string): void {
  const fileLane = testLane(file)
  if (fileLane === null || fileLane === runLane) return
  if (fileLane === 'e2e' || runLane === 'e2e') {
    throw new Error(
      'Basis: cannot mix ordinary and E2E test files in one invocation. ' +
        'Run E2E files separately using bun run test:e2e.',
    )
  }
  if (fileLane === 'screenshot' || runLane === 'screenshot') {
    throw new Error(
      'Basis: cannot mix ordinary and screenshot test files in one invocation. ' +
        'Run screenshot files separately using bun run test:screenshots.',
    )
  }
  throw new Error(
    `Basis: cannot mix ${runLane} and ${fileLane} test files in one invocation.`,
  )
}
