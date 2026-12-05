import { run } from 'basis/utilities'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'

/** Marker that starts the Basis-owned pre-commit block. */
const START_MARKER = '# >>> basis:pre-commit >>>'

/** Marker that ends the Basis-owned pre-commit block. */
const END_MARKER = '# <<< basis:pre-commit <<<'

/** The Basis-owned hook block. */
const BLOCK = [
  START_MARKER,
  'root="$(git rev-parse --show-toplevel)" || exit 1',
  'cd "$root" || exit 1',
  'exec bun basis compliance',
  END_MARKER,
].join('\n')

/** The recognized pre-commit hook status. */
export type GitHookStatus = 'conflict' | 'installed' | 'missing' | 'not-git'

/** The result of inspecting or ensuring the Basis pre-commit hook. */
export interface GitHookResult {
  /** Whether the hook file changed. */
  changed: boolean,
  /** Conflict or remediation detail, when applicable. */
  detail?: string,
  /** Effective hook path, when the root is a Git repository. */
  path?: string,
  /** Current hook status. */
  status: GitHookStatus,
}

/**
 * Run one Git command in a repository root.
 * @param root - Repository root.
 * @param args - Arguments after `git`.
 * @returns The command result.
 */
function git(root: string, args: readonly string[]): ReturnType<typeof run> {
  return run('git', args, { cwd: root })
}

/**
 * Count occurrences of one marker.
 * @param text - Hook text.
 * @param marker - Marker to count.
 * @returns The occurrence count.
 */
function count(text: string, marker: string): number {
  return text.split(marker).length - 1
}

/**
 * Resolve the effective pre-commit path using Git, including worktree layouts.
 * @param root - Repository root.
 * @returns The absolute hook path, or a conflict result.
 */
function hookPath(root: string): { path?: string, result?: GitHookResult } {
  const policy = git(root, ['config', '--get', 'core.hooksPath'])
  if (policy.exitCode === 0 && policy.stdout.trim().length > 0) {
    return {
      result: {
        changed: false,
        detail:
          `core.hooksPath is set to ${policy.stdout.trim()}. Basis will not redirect an existing ` +
          'hook system; unset core.hooksPath or install the Basis hook at that location before reinstalling.',
        status: 'conflict',
      },
    }
  }

  const path = git(root, ['rev-parse', '--git-path', 'hooks/pre-commit'])
  if (path.exitCode !== 0 || path.stdout.trim().length === 0) {
    return {
      result: {
        changed: false,
        detail: path.stderr.trim() || 'Git did not report a pre-commit hook path.',
        status: 'conflict',
      },
    }
  }

  const reported = path.stdout.trim()
  return { path: isAbsolute(reported) ? reported : resolve(root, reported) }
}

/**
 * Build the desired hook document, preserving unrelated lines when updating.
 * @param existing - Current hook contents, when the hook exists.
 * @returns The desired hook contents.
 */
function desiredHook(existing?: string): string {
  if (existing === undefined) return `#!/bin/sh\n${BLOCK}\n`
  const start = existing.indexOf(START_MARKER)
  const end = existing.indexOf(END_MARKER) + END_MARKER.length
  const replaced = `${existing.slice(0, start)}${BLOCK}${existing.slice(end)}`
  return replaced.startsWith('#!') ? replaced : `#!/bin/sh\n${replaced}`
}

/**
 * Inspect or install the mandatory Basis pre-commit hook.
 *
 * A non-Git directory is reported as `not-git` and is not an installation
 * failure. An unrelated existing hook or `core.hooksPath` configuration is a
 * conflict and is never overwritten. A recognized Basis block is updated in
 * place, so reinstalling does not duplicate it.
 * @param root - Consumer project root.
 * @param write - Whether a missing or outdated hook may be written.
 * @returns The hook status, effective path, and change state.
 * @throws {Error} When a conflict is found and `write` is true.
 */
export function ensureGitHook(root: string, write: boolean): GitHookResult {
  const top = git(root, ['rev-parse', '--show-toplevel'])
  if (top.exitCode !== 0) {
    return { changed: false, detail: 'not a Git work tree', status: 'not-git' }
  }
  if (resolve(top.stdout.trim()) !== resolve(root)) {
    return {
      changed: false,
      detail:
        `Basis is installed at ${root}, but the Git work tree root is ${top.stdout.trim()}. ` +
        'Install Basis at the Git repository root so the hook can run the local executable.',
      status: 'conflict',
    }
  }

  const located = hookPath(root)
  if (located.result) {
    if (write && located.result.status === 'conflict') {
      throw new Error(located.result.detail ?? 'Cannot manage the Git pre-commit hook.')
    }
    return located.result
  }

  const path = located.path as string
  const existing = existsSync(path) ? readFileSync(path, 'utf8') : undefined
  if (existing !== undefined) {
    const starts = count(existing, START_MARKER)
    const ends = count(existing, END_MARKER)
    if (starts !== 1 || ends !== 1) {
      const detail =
        `Existing pre-commit hook ${path} is not a recognized Basis hook. ` +
        'Move or merge its behavior into the Basis hook before reinstalling.'
      if (write) throw new Error(detail)
      return { changed: false, detail, path, status: 'conflict' }
    }
  }

  const desired = desiredHook(existing)
  const changed = existing !== desired
  if (changed && write) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, desired)
    chmodSync(path, 0o755)
  }

  return { changed, path, status: changed ? 'missing' : 'installed' }
}
