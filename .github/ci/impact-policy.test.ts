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
 * @param change - Optional file status and previous path.
 * @returns The impact decision.
 */
function decision(path: string, change: Partial<ChangedFile> = {}) {
  const changedFiles: ChangedFile[] = [{ path, status: 'M', ...change }]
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
      'libraries/server/source/ServerDatabase.e2e.ts',
      'libraries/server/source/MutationSet.e2e.ts',
      'libraries/server/source/Schema.e2e.ts',
      'libraries/server/source/Query.e2e.ts',
      'libraries/server/source/Authorization.e2e.ts',
      'libraries/react/components/Table/Table.e2e.tsx',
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

  test('selects only the owning lane for screenshot baselines', () => {
    const directory = 'libraries/react/components/Button/__screenshots__'
    const component = decision(`${directory}/Button.screenshot.tsx/renders-its-states-1.png`)
    expect(component.suites.unit.needed).toBe(true)
    expect(component.suites.e2e.needed).toBe(false)
    const live = decision(`${directory}/visual.live.e2e.ts/captures-mounted-components-await-1.png`)
    expect(live.suites.unit.needed).toBe(false)
    expect(live.suites.e2e.needed).toBe(true)
  })

  test('runs E2E for source, shared fixtures, assets and removed paths', () => {
    const source = 'libraries/server/source/Schema.ts'
    for (const path of [source, 'testing/e2e/graph.ts', 'libraries/react/assets/icon.svg']) {
      expect(decision(path).suites.e2e.needed).toBe(true)
    }
    expect(decision(source, { status: 'D' }).suites.e2e.needed).toBe(true)
    expect(decision('docs/old.md', { oldPath: source, status: 'R' }).suites.e2e.needed).toBe(true)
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
