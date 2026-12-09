import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ensureAgentGuidance } from './agent-guidance'
import { ensureGitHook } from './git-hook'
import { ensureServeStaticConfig, ensureTestPreloadConfig } from './serve-static'

/** One mandatory development-environment check. */
export interface EnvironmentCheck {
  /** Actionable detail for a failure or non-applicable state. */
  detail: string,
  /** Human-readable check name. */
  name: string,
  /** Whether the requirement is satisfied. */
  ok: boolean,
}

/** The result of ensuring or inspecting a consumer development environment. */
export interface DevelopmentEnvironmentResult {
  /** Whether applying the environment changed any file. */
  changed: boolean,
  /** Applied change descriptions. */
  changes: string[],
  /** Mandatory environment checks. */
  checks: EnvironmentCheck[],
}

/**
 * Build a satisfied environment check.
 * @param name - Check name.
 * @param detail - Satisfied-state detail.
 * @returns The check.
 */
function ok(name: string, detail: string): EnvironmentCheck {
  return { detail, name, ok: true }
}

/**
 * Build a failed environment check.
 * @param name - Check name.
 * @param detail - Actionable failure detail.
 * @returns The check.
 */
function fail(name: string, detail: string): EnvironmentCheck {
  return { detail, name, ok: false }
}

/**
 * Read one optional text file.
 * @param path - File path.
 * @returns Its contents, or an empty string when absent.
 */
function read(path: string): string {
  return existsSync(path) ? readFileSync(path, 'utf8') : ''
}

/**
 * Inspect or apply the mandatory consumer development environment.
 *
 * The same configuration functions serve installation, doctor, and compliance.
 * `write: false` is report-only and never repairs a file.
 * @param rootDir - Consumer project root.
 * @param write - Whether missing or outdated Basis-owned configuration may be written.
 * @returns Changed items and mandatory environment checks.
 */
export function ensureDevelopmentEnvironment(
  rootDir: string,
  write: boolean,
): DevelopmentEnvironmentResult {
  const changes: string[] = []
  const checks: EnvironmentCheck[] = []
  let changed = false

  try {
    const manifestPath = join(rootDir, 'package.json')
    const manifest = JSON.parse(read(manifestPath)) as { scripts?: Record<string, unknown> }
    if (manifest.scripts?.basis !== undefined) {
      throw new Error(
        'package.json defines a script named "basis", which would shadow the canonical Basis CLI. ' +
          'Remove that script; invoke the installed `basis` executable instead.',
      )
    }
    checks.push(ok('canonical Basis CLI name', 'no consumer script shadows the installed basis executable'))
  } catch (error) {
    if (write) throw error
    checks.push(fail('canonical Basis CLI name', error instanceof Error ? error.message : String(error)))
  }

  const bunfigPath = join(rootDir, 'bunfig.toml')
  try {
    const existing = read(bunfigPath)
    const serve = ensureServeStaticConfig(existing)
    const preload = ensureTestPreloadConfig(serve.text)
    if (write && (serve.changed || preload.changed)) {
      writeFileSync(bunfigPath, preload.text)
      changed = true
      if (serve.changed) changes.push('registered the development server plugin in bunfig.toml')
      if (preload.changed) changes.push('registered the mandatory test preload in bunfig.toml')
    }
    if (ensureTestPreloadConfig(preload.text).changed) {
      throw new Error('Failed to establish the mandatory [test] preload in bunfig.toml')
    }
    if (serve.changed) {
      checks.push(fail(
        'development server configuration',
        'bunfig.toml is missing the Basis development server plugin; run bun install.',
      ))
    } else {
      checks.push(ok('development server configuration', 'bunfig.toml registers the Basis development server plugin'))
    }
    if (preload.changed) {
      checks.push(fail(
        'mandatory test preload',
        'bunfig.toml is missing [test] preload = ["basis/testing/bun"]; run bun install.',
      ))
    } else {
      checks.push(ok('mandatory test preload', 'bunfig.toml registers the mandatory Basis test preload'))
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    if (write) throw error
    checks.push(fail('development server configuration', detail))
    checks.push(fail('mandatory test preload', detail))
  }

  const agentsPath = join(rootDir, 'AGENTS.md')
  try {
    const guidance = ensureAgentGuidance(read(agentsPath))
    if (write && guidance.changed) {
      writeFileSync(agentsPath, guidance.text)
      changed = true
      changes.push('installed the Basis agent guidance in AGENTS.md')
    }
    checks.push(guidance.changed
      ? fail('Basis agent guidance', 'AGENTS.md is missing the current Basis-owned section; run bun install.')
      : ok('Basis agent guidance', 'AGENTS.md contains the current Basis-owned section'))
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    if (write) throw error
    checks.push(fail('Basis agent guidance', detail))
  }

  try {
    const hook = ensureGitHook(rootDir, write)
    if (write && hook.changed) {
      changed = true
      changes.push('installed the Basis pre-commit hook')
    }
    if (hook.status === 'not-git') {
      checks.push(ok('Git pre-commit hook', 'not a Git work tree; Git enforcement is not installed'))
    } else if (hook.status === 'installed') {
      checks.push(ok('Git pre-commit hook', 'the effective pre-commit hook invokes bun basis compliance'))
    } else {
      checks.push(fail(
        'Git pre-commit hook',
        hook.detail ?? 'the effective Git pre-commit hook is missing or outdated; run bun install.',
      ))
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    if (write) throw error
    checks.push(fail('Git pre-commit hook', detail))
  }

  return { changed, changes, checks }
}
