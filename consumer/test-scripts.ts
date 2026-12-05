/** The result of ensuring the canonical test scripts are installed. */
export interface TestScriptConfig {
  /** Whether the manifest changed and must be written back. */
  changed: boolean,
  /** The resulting package manifest. */
  manifest: Record<string, unknown>,
}

/** Paths the canonical lane commands never search. */
const EXCLUDES = [
  "! -path '*/node_modules/*'",
  "! -path '*/.git/*'",
  "! -path '*/.basis/*'",
].join(' ')

/**
 * Build one recursive lane command.
 * @param suffix - The test suffix without a leading dot.
 * @param lane - The BASIS_TEST_LANE value.
 * @param parallel - Whether to fan files across Bun workers.
 * @returns The shell command.
 */
function laneCommand(suffix: string, lane: string, parallel: boolean): string {
  const names = [
    `\\( -name '*.${suffix}.ts'`,
    `-o -name '*.${suffix}.tsx'`,
    `-o -name '*.${suffix}.js'`,
    `-o -name '*.${suffix}.jsx' \\)`,
  ].join(' ')
  const runner = `BASIS_TEST_LANE=${lane} bun test${parallel ? ' --parallel' : ''} "$@"`

  return [
    'find . -type f',
    names,
    EXCLUDES,
    `-exec sh -c '${runner}' sh {} +`,
  ].join(' ')
}

/**
 * The four canonical consumer test scripts.
 *
 * Each lane selects every matching file beneath the project root, so root-level
 * tests are included. The `find -exec` form preserves paths containing spaces
 * and never runs when no file matches.
 */
export const CANONICAL_TEST_SCRIPTS: Readonly<Record<string, string>> = {
  'test:all': 'bun run test:unit && bun run test:screenshots && bun run test:e2e',
  'test:e2e': laneCommand('e2e', 'e2e', false),
  'test:screenshots': laneCommand('screenshot', 'screenshots', false),
  'test:unit': laneCommand('test', 'unit', true),
}

/**
 * Read the scripts table from a package manifest.
 * @param manifest - The parsed manifest.
 * @returns The scripts table.
 */
function scriptsOf(manifest: Record<string, unknown>): Record<string, unknown> {
  const scripts = manifest.scripts
  if (scripts === undefined) return {}
  if (typeof scripts !== 'object' || scripts === null || Array.isArray(scripts)) {
    throw new Error('package.json scripts must be an object')
  }
  return scripts as Record<string, unknown>
}

/**
 * Ensure a consumer manifest declares the four canonical test scripts.
 *
 * Missing scripts are appended. An existing script with a different value is a
 * conflict: Basis does not silently overwrite a consumer's test lifecycle.
 * @param manifest - The parsed package manifest.
 * @returns The (possibly unchanged) manifest and whether it changed.
 */
export function ensureTestScripts(manifest: Record<string, unknown>): TestScriptConfig {
  const scripts = scriptsOf(manifest)
  let changed = false
  const next = { ...scripts }

  for (const [name, command] of Object.entries(CANONICAL_TEST_SCRIPTS)) {
    const existing = scripts[name]
    if (existing === undefined) {
      next[name] = command
      changed = true
      continue
    }
    if (existing !== command) {
      throw new Error(
        `package.json script "${name}" conflicts with the canonical Basis test command. ` +
          `Expected ${JSON.stringify(command)}, found ${JSON.stringify(existing)}.`,
      )
    }
  }

  return {
    changed,
    manifest: changed ? { ...manifest, scripts: next } : manifest,
  }
}
