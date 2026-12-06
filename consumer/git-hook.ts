import { run } from 'basis/utilities'
import { chmodSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'

/** Marker that starts the Basis-owned pre-commit block. */
const START_MARKER = '# >>> basis:pre-commit >>>'

/** Marker that ends the Basis-owned pre-commit block. */
const END_MARKER = '# <<< basis:pre-commit <<<'

/** The complete canonical Basis pre-commit hook. */
const CANONICAL_HOOK = [
  '#!/bin/sh',
  START_MARKER,
  'root="$(git rev-parse --show-toplevel)" || exit 1',
  'cd "$root" || exit 1',
  'exec bun ./node_modules/.bin/basis compliance',
  END_MARKER,
  '',
].join('\n')

/** The recognized pre-commit hook status. */
export type GitHookStatus = 'conflict' | 'installed' | 'missing' | 'not-git'

/** The result of inspecting or ensuring the Basis pre-commit hook. */
export interface GitHookResult {
  /** Whether the hook file changed. */
  changed: boolean,
  /** Conflict, missing, or non-applicable detail. */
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
 * Detect whether any executable permission bit is set.
 * @param mode - File mode.
 * @returns Whether the file is executable.
 */
function executable(mode: number): boolean {
  return (mode & 0o111) !== 0
}

/**
 * Classify one existing hook document as canonical, upgradable, or unrelated.
 * @param existing - Hook contents.
 * @returns The classification.
 */
function classify(existing: string): 'canonical' | 'conflict' | 'upgradable' {
  const starts = count(existing, START_MARKER)
  const ends = count(existing, END_MARKER)
  if (starts === 0 && ends === 0) return 'conflict'
  if (starts !== 1 || ends !== 1) return 'conflict'

  const start = existing.indexOf(START_MARKER)
  const end = existing.indexOf(END_MARKER)
  if (end < start) return 'conflict'

  const before = existing.slice(0, start)
  const after = existing.slice(end + END_MARKER.length)
  const beforeLines = before.split('\n').filter(line => line.trim().length > 0)
  if (beforeLines.length > 1) return 'conflict'
  if (beforeLines.length === 1 && !beforeLines[0].startsWith('#!')) return 'conflict'
  if (after.trim().length > 0) return 'conflict'

  return existing === CANONICAL_HOOK ? 'canonical' : 'upgradable'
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
 * Inspect or install the mandatory Basis pre-commit hook.
 *
 * The hook is entirely Basis-owned: unrelated executable content, reversed or
 * duplicated markers, symbolic links, and nonregular files are conflicts. A
 * complete older Basis-owned hook is upgraded in place. A missing file or mode
 * is written only when `write` is true, and conflicts always throw in that mode.
 * @param root - Consumer project root.
 * @param write - Whether the hook may be written or repaired.
 * @returns The hook status, effective path, and change state.
 * @throws {Error} When a conflict is found and `write` is true.
 */
export function ensureGitHook(root: string, write: boolean): GitHookResult {
  const top = git(root, ['rev-parse', '--show-toplevel'])
  if (top.exitCode !== 0) {
    const detail = top.stderr.trim() || 'git rev-parse --show-toplevel failed'
    if (/not a git repository/i.test(detail)) {
      return { changed: false, detail: 'not a Git work tree', status: 'not-git' }
    }
    return { changed: false, detail, status: 'conflict' }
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
  let state
  try {
    state = lstatSync(path)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'ENOENT') {
      const detail = error instanceof Error ? error.message : String(error)
      if (write) throw new Error(detail, { cause: error })
      return { changed: false, detail, path, status: 'conflict' }
    }
  }

  if (state !== undefined && state.isSymbolicLink()) {
    const detail =
      `Existing pre-commit hook ${path} is a symbolic link; ` +
      'replace it with a regular Basis-owned hook file.'
    if (write) throw new Error(detail)
    return { changed: false, detail, path, status: 'conflict' }
  }
  if (state !== undefined && !state.isFile()) {
    const detail =
      `Existing pre-commit hook ${path} is not a regular file; ` +
      'replace it with a regular Basis-owned hook file.'
    if (write) throw new Error(detail)
    return { changed: false, detail, path, status: 'conflict' }
  }

  const existing = state === undefined ? undefined : readFileSync(path, 'utf8')
  if (existing !== undefined && classify(existing) === 'conflict') {
    const detail =
      `Existing pre-commit hook ${path} is not a complete Basis-owned hook. ` +
      'Remove its executable content before reinstalling Basis.'
    if (write) throw new Error(detail)
    return { changed: false, detail, path, status: 'conflict' }
  }

  const needsContent = existing !== CANONICAL_HOOK
  const needsMode = state !== undefined && !executable(state.mode)
  if (!write) {
    if (needsContent) {
      return {
        changed: true,
        detail: 'the effective Git pre-commit hook is missing or outdated; run bun install.',
        path,
        status: 'missing',
      }
    }
    if (needsMode) {
      return {
        changed: false,
        detail: 'the effective Git pre-commit hook is not executable; run bun install.',
        path,
        status: 'missing',
      }
    }
    return { changed: false, path, status: 'installed' }
  }

  if (needsContent) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, CANONICAL_HOOK)
  }
  if (needsContent || needsMode) chmodSync(path, 0o755)
  return { changed: needsContent || needsMode, path, status: 'installed' }
}
