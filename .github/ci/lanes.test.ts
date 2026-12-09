import { tempDirectory } from 'basis/testing'
import { run } from 'basis/utilities'
import { afterEach, describe, expect, test } from 'bun:test'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/*
 * Exercise the reducer that CI actually invokes. These cases prove that a
 * trusted base policy which still declares a legacy database/lifecycle/recovery
 * suite maps into the canonical lanes instead of silently skipping coverage.
 */

const script = fileURLToPath(new URL('./derive-lanes.sh', import.meta.url))
const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { force: true, recursive: true })
  }
})

interface SuiteDecision {
  readonly needed: boolean,
}

/**
 * Build one suite decision map.
 * @param needed Suite id to needed flag.
 * @returns Suite decisions keyed by suite id.
 */
function suites(needed: Record<string, boolean>): Record<string, SuiteDecision> {
  return Object.fromEntries(
    Object.entries(needed).map(([key, value]) => [key, { needed: value }]),
  )
}

/**
 * Run the lane reducer against one impact decision.
 * @param decision Suite decisions.
 * @param policyPresent Whether the trusted base declares a policy.
 * @returns The emitted lane map.
 */
function derive(decision: Record<string, SuiteDecision>, policyPresent = true): Record<string, boolean> {
  const directory = tempDirectory('basis-lanes')
  directories.push(directory)
  writeFileSync(join(directory, 'impact-decision.json'), JSON.stringify({ suites: decision }))
  const output = join(directory, 'github-output')
  writeFileSync(output, '')
  const result = run('bash', [script], {
    cwd: directory,
    env: {
      ...process.env as Record<string, string>,
      GITHUB_OUTPUT: output,
      POLICY_PRESENT: policyPresent ? 'true' : 'false',
    },
  })
  expect(result.exitCode).toBe(0)
  const line = readFileSync(output, 'utf8').trim().split('\n').find(entry => entry.startsWith('lanes='))
  expect(line).toBeDefined()
  return JSON.parse((line as string).slice('lanes='.length)) as Record<string, boolean>
}

describe('canonical lane derivation', () => {
  test('runs E2E for a trusted database-only decision', () => {
    expect(derive(suites({
      database: true,
      docs: false,
      e2e: false,
      lifecycle: false,
      recovery: false,
      unit: false,
    }))).toEqual({ docs: false, e2e: true, unit: false })
  })

  test('runs E2E and unit for a trusted lifecycle-only decision', () => {
    expect(derive(suites({
      database: false,
      docs: false,
      e2e: false,
      lifecycle: true,
      recovery: false,
      unit: false,
    }))).toEqual({ docs: false, e2e: true, unit: true })
  })

  test('runs E2E for a trusted recovery-only decision', () => {
    expect(derive(suites({
      database: false,
      docs: false,
      e2e: false,
      lifecycle: false,
      recovery: true,
      unit: false,
    }))).toEqual({ docs: false, e2e: true, unit: false })
  })

  test('preserves canonical decisions when no legacy suite is required', () => {
    expect(derive(suites({
      database: false,
      docs: true,
      e2e: false,
      lifecycle: false,
      recovery: false,
      unit: true,
    }))).toEqual({ docs: true, e2e: false, unit: true })
  })

  test('runs every canonical lane when the trusted base has no policy', () => {
    expect(derive({}, false)).toEqual({ docs: true, e2e: true, unit: true })
  })
})
