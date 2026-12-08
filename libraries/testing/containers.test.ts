import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { join } from 'node:path'
import { reapDeadOwners, reapInstallRoots } from './containers'
import { projectTempRoot, tempDirectory } from './tempDirectory'

/** One mocked Docker command result. */
interface DockerReply {
  /** Process exit code. */
  exitCode: number,
  /** Standard error text. */
  stderr?: string,
  /** Standard output text. */
  stdout?: string,
}

/** The active Bun.spawnSync spy, restored after each case. */
let activeSpy: ReturnType<typeof spyOn> | null = null

/**
 * Install one scoped Bun.spawnSync fake for the reaper commands.
 * @param handler - Reply for one argv, including the leading `docker`.
 * @returns The command calls recorded during the test.
 */
function mockDocker(handler: (argv: readonly string[]) => DockerReply): string[][] {
  const calls: string[][] = []
  activeSpy = spyOn(Bun, 'spawnSync').mockImplementation(((command: string[]) => {
    calls.push([...command])
    const reply = handler(command)
    return {
      exitCode: reply.exitCode,
      stderr: Buffer.from(reply.stderr ?? ''),
      stdout: Buffer.from(reply.stdout ?? ''),
    }
  }) as typeof Bun.spawnSync)
  return calls
}

afterEach(() => {
  activeSpy?.mockRestore()
  activeSpy = null
})

/**
 * Collect removal commands from the recorded invocations.
 * @param calls - Recorded argv arrays.
 * @returns Removal argv arrays.
 */
function removals(calls: readonly string[][]): string[][] {
  return calls.filter(call => call[1] === 'rm' || (call[1] === 'volume' && call[2] === 'rm'))
}

describe('testing/containers reaper', () => {
  test('removes only resources installed under the owned root', async () => {
    const owned = tempDirectory('basis-context-owned-')
    const sibling = join(projectTempRoot(), 'sibling-root')
    const production = join(import.meta.dir, 'stable-checkout')
    const calls = mockDocker(argv => {
      if (argv[1] === 'ps' && argv.some(value => value === 'label=basis.install')) {
        return {
          exitCode: 0,
          stdout: [
            `owned-container\t${owned}`,
            `sibling-container\t${sibling}`,
            `production-container\t${production}`,
          ].join('\n'),
        }
      }
      if (argv[1] === 'volume' && argv[2] === 'ls') {
        return {
          exitCode: 0,
          stdout: [
            `owned-volume\t${owned}`,
            `sibling-volume\t${sibling}`,
          ].join('\n'),
        }
      }
      return { exitCode: 0 }
    })

    await reapInstallRoots([owned])

    expect(removals(calls)).toEqual([
      ['docker', 'rm', '-f', '-v', 'owned-container'],
      ['docker', 'volume', 'rm', '-f', 'owned-volume'],
    ])
  })

  test('continues volume cleanup after container discovery fails', async () => {
    const owned = tempDirectory('basis-context-list-failure-')
    const calls = mockDocker(argv => {
      if (argv[1] === 'ps') {
        return { exitCode: 1, stderr: 'container list failed' }
      }
      if (argv[1] === 'volume' && argv[2] === 'ls') {
        return { exitCode: 0, stdout: `owned-volume\t${owned}` }
      }
      return { exitCode: 0 }
    })

    await expect(reapInstallRoots([owned])).rejects.toThrow('container list failed')
    expect(removals(calls)).toEqual([
      ['docker', 'volume', 'rm', '-f', 'owned-volume'],
    ])
  })

  test('continues volume cleanup after container removal fails', async () => {
    const owned = tempDirectory('basis-context-remove-failure-')
    const calls = mockDocker(argv => {
      if (argv[1] === 'ps') {
        return { exitCode: 0, stdout: `owned-container\t${owned}` }
      }
      if (argv[1] === 'volume' && argv[2] === 'ls') {
        return { exitCode: 0, stdout: `owned-volume\t${owned}` }
      }
      if (argv[1] === 'rm') {
        return { exitCode: 1, stderr: 'container removal failed' }
      }
      return { exitCode: 0 }
    })

    await expect(reapInstallRoots([owned])).rejects.toThrow('container removal failed')
    expect(removals(calls)).toEqual([
      ['docker', 'rm', '-f', '-v', 'owned-container'],
      ['docker', 'volume', 'rm', '-f', 'owned-volume'],
    ])
  })

  test('continues after run throws while removing one owned container', async () => {
    const owned = tempDirectory('basis-context-thrown-removal-')
    const calls = mockDocker(argv => {
      if (argv[1] === 'ps') {
        return {
          exitCode: 0,
          stdout: [
            `owned-a\t${owned}`,
            `owned-b\t${owned}`,
          ].join('\n'),
        }
      }
      if (argv[1] === 'volume' && argv[2] === 'ls') {
        return { exitCode: 0, stdout: `owned-volume\t${owned}` }
      }
      if (argv[1] === 'rm' && argv.includes('owned-a')) {
        throw new Error('spawn exploded')
      }
      return { exitCode: 0 }
    })

    await expect(reapInstallRoots([owned])).rejects.toThrow('spawn exploded')
    expect(removals(calls)).toEqual([
      ['docker', 'rm', '-f', '-v', 'owned-a'],
      ['docker', 'rm', '-f', '-v', 'owned-b'],
      ['docker', 'volume', 'rm', '-f', 'owned-volume'],
    ])
  })

  test('removes test containers whose owner process is gone', async () => {
    const dead = 2_147_483_647
    const calls = mockDocker(argv => {
      if (argv[1] === 'ps' && argv.some(value => value === 'label=basis.test=1')) {
        return {
          exitCode: 0,
          stdout: [
            `dead-owner\t${dead}`,
            `live-owner\t${process.pid}`,
          ].join('\n'),
        }
      }
      return { exitCode: 0 }
    })

    await reapDeadOwners()

    expect(removals(calls)).toEqual([
      ['docker', 'rm', '-f', '-v', 'dead-owner'],
    ])
  })
})
