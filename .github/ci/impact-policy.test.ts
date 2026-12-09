import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ChangedFile, ImpactConfig } from '../actions/change-impact/main'
import { analyze } from '../actions/change-impact/main'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const configText = readFileSync(join(root, '.github/ci-impact.json'), 'utf8')
const config = JSON.parse(configText) as ImpactConfig

/**
 * Analyze one changed path against Basis's lane policy.
 * @param path - Repository-relative changed path.
 * @returns The impact decision.
 */
function decision(path: string) {
  const changedFiles: ChangedFile[] = [{ path, status: 'M' }]
  return analyze({
    changedFiles,
    config,
    configText,
    cwd: root,
    headSha: 'head',
    mergeBase: 'base',
  })
}

describe('Basis change-impact policy', () => {
  test('database and application E2E files select the canonical E2E lane', () => {
    for (const path of [
      'libraries/server/source/Database.e2e.ts',
      'libraries/server/source/DatabaseSeed.e2e.ts',
      'libraries/server/source/Schema.e2e.ts',
      'libraries/server/source/QueryPlanning.e2e.ts',
      'libraries/server/source/Authorization.e2e.ts',
      'libraries/react/components/Table/Table.e2e.ts',
    ]) {
      const result = decision(path)
      expect(result.suites.e2e.needed).toBe(true)
      expect(result.suites.unit.needed).toBe(false)
    }
  })

  test('lifecycle and all other unit files select the unit lane', () => {
    for (const path of [
      'libraries/server/source/ManagedPostgresService.test.ts',
      'libraries/server/source/Graph.test.ts',
      'libraries/react/components/Button/Button.test.tsx',
      'libraries/react/components/Button/Button.screenshot.tsx',
    ]) {
      const result = decision(path)
      expect(result.suites.unit.needed).toBe(true)
      expect(result.suites.e2e.needed).toBe(false)
    }
  })

  test('docs changes select docs without the E2E lane', () => {
    const result = decision('docs/server/query-language.mdx')
    expect(result.suites.docs.needed).toBe(true)
    expect(result.suites.e2e.needed).toBe(false)
  })

  test('toolchain changes fail closed across both test lanes', () => {
    const result = decision('.github/workflows/ci.yml')
    expect(result.suites.unit.needed).toBe(true)
    expect(result.suites.e2e.needed).toBe(true)
  })

  test('unknown changes fail closed across both test lanes', () => {
    const result = decision('mystery.bin')
    expect(result.suites.unit.needed).toBe(true)
    expect(result.suites.e2e.needed).toBe(true)
  })
})
