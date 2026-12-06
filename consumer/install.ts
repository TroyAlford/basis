#!/usr/bin/env bun
import { join } from 'node:path'
import { basisServerUnsupportedReason } from './bun-version'
import { ensureDevelopmentEnvironment } from './development-environment'
import { requireHostDependencies } from './host-dependencies'
import { applyBasisPatches } from './patches/install'
import { resolveInstallRoot } from './patches/root'

/**
 * Trusted install hook that establishes the Basis development paradigm in a
 * consuming project.
 *
 * A consumer declares non-npm host capabilities as static metadata in its own
 * root `package.json` (`basis.hostDependencies`); Basis resolves each on `PATH`
 * and, for known capabilities, proves it is runnable with its version command.
 * Anything missing, present-but-broken, or malformed fails the install loudly,
 * before any slower work.
 *
 * Bun applies `patchedDependencies` during install and only from the install
 * root, so a dependency cannot declare patches transitively. The hook instead
 * applies Basis's exact patch files with `git apply` once the dependencies are
 * on disk, matched by exact `name@version`.
 *
 * Finally, it establishes the mandatory development environment: the
 * development-server plugin, the test preload, the Basis-owned agent guidance,
 * and the Git pre-commit compliance hook. The Basis source checkout configures
 * itself directly, so this step is skipped there.
 */
const main = (): void => {
  const basisDir = join(import.meta.dir, '..')
  const rootDir = resolveInstallRoot(basisDir)

  const unsupportedBun = basisServerUnsupportedReason()
  if (unsupportedBun !== null) {
    process.stderr.write(`${unsupportedBun}\n`)
    process.exit(1)
  }

  try {
    const host = requireHostDependencies(rootDir)
    if (host.resolved.length > 0) {
      process.stdout.write(`[basis] resolved host dependencies: ${host.resolved.join(', ')}\n`)
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`${message}\n`)
    process.exit(1)
  }

  try {
    const result = applyBasisPatches({ basisDir, rootDir })

    if (result.applied.length > 0) {
      process.stdout.write(`[basis] applied owned patch(es): ${result.applied.join(', ')}\n`)
    }
    if (result.retired.length > 0) {
      process.stdout.write(`[basis] reversed retired patch(es): ${result.retired.join(', ')}\n`)
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`[basis] failed to apply owned patches: ${message}\n`)
    process.exit(1)
  }

  if (rootDir === basisDir) return

  try {
    const environment = ensureDevelopmentEnvironment(rootDir, true)
    for (const change of environment.changes) {
      process.stdout.write(`[basis] ${change}\n`)
    }

    const verified = ensureDevelopmentEnvironment(rootDir, false)
    const failures = verified.checks.filter(check => !check.ok)
    if (failures.length > 0) {
      throw new Error(failures.map(check => `${check.name}: ${check.detail}`).join('\n'))
    }
    const hook = verified.checks.find(check => check.name === 'Git pre-commit hook')
    if (hook?.detail.startsWith('not a Git work tree') === true) {
      process.stdout.write('[basis] Git pre-commit enforcement is not installed for this non-Git project\n')
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`[basis] failed to establish the development environment: ${message}\n`)
    process.exit(1)
  }
}

main()
