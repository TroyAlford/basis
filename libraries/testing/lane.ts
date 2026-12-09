import type { TestLane } from './caller'
import { testLane } from './caller'

/** The command that owns each lane. */
const LANE_COMMAND: Record<TestLane, string> = {
  e2e: 'bun basis test e2e',
  screenshots: 'bun basis test screenshots',
  unit: 'bun basis test unit',
}

/**
 * Read the lane selected by the invoking command.
 *
 * The value is read once, when this module initializes, and never written back
 * into the environment. A missing value selects the ordinary lane; any value
 * outside the supported vocabulary fails before infrastructure preparation.
 * @returns The immutable invocation lane.
 */
function readLane(): TestLane {
  const value = Bun.env.BASIS_TEST_LANE
  if (value === undefined) return 'unit'
  if (value === 'unit' || value === 'screenshots' || value === 'e2e') return value
  throw new Error(
    `Basis: invalid BASIS_TEST_LANE "${value}". Expected unit, screenshots, or e2e.`,
  )
}

const runLane = readLane()

/**
 * Read the prepared infrastructure lane.
 * @returns The lane selected by the invoking command.
 */
export function preparedLane(): TestLane {
  return runLane
}

/**
 * Reject registration from a file that belongs to another lane.
 * @param file - The declaring test file.
 */
export function assertRegistrationLane(file: string): void {
  const fileLane = testLane(file)
  if (fileLane === null || fileLane === runLane) return
  throw new Error(
    `Basis: ${file} belongs to the ${fileLane} lane, but this run selected the ${runLane} lane. ` +
      `Run ${fileLane} tests with ${LANE_COMMAND[fileLane]}.`,
  )
}
