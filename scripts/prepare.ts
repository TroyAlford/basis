#!/usr/bin/env bun
import { run } from 'basis/utilities'
import { existsSync, lstatSync, readlinkSync, realpathSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Guards the repository's `prepare` lifecycle so Husky only installs its git
 * hooks when Basis is checked out for development. Bun also runs `prepare` for
 * Git dependencies, where Husky is not installed and must be skipped.
 */
const prepare = (): void => {
  const root = join(import.meta.dir, '..')
  const husky = join(root, 'node_modules', 'husky', 'bin.js')

  if (!existsSync(join(root, '.git')) || !existsSync(husky)) return

  const basisLink = join(root, 'node_modules', 'basis')
  try {
    if (!lstatSync(basisLink).isSymbolicLink()) {
      throw new Error(`[basis] ${basisLink} exists but is not the repository self-link`)
    }
    let target: string
    try {
      target = realpathSync(basisLink)
    } catch (error) {
      throw new Error(`[basis] ${basisLink} is a broken symbolic link`, { cause: error })
    }
    if (target !== realpathSync(root)) {
      throw new Error(
        `[basis] ${basisLink} points to ${readlinkSync(basisLink)} instead of ${root}`,
      )
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    symlinkSync('..', basisLink, 'dir')
  }

  /*
   * The source checkout has no installed dependency edge that creates the
   * package bin, so link the local executable for `bun basis ...` development
   * and CI commands.
   */
  const bin = join(root, 'node_modules', '.bin', 'basis')
  if (!existsSync(bin)) symlinkSync(join('..', '..', 'consumer', 'cli.ts'), bin)

  const result = run(process.execPath, [husky], { cwd: root })
  if (result.stdout !== '') process.stdout.write(result.stdout)
  if (result.stderr !== '') process.stderr.write(result.stderr)
  if (result.exitCode !== 0) process.exit(result.exitCode)
}

prepare()
