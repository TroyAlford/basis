import { describe, expect, spyOn, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanupTempDirectories, isolateTempDirectories, projectTempRoot, tempDirectory } from './tempDirectory'

const modulePath = join(import.meta.dir, 'tempDirectory.ts')

/**
 * Read newline-delimited lines from one spawned child's stdout.
 * @param stream - Child stdout.
 * @returns The next line, without its newline.
 */
function lineReader(stream: ReadableStream<Uint8Array>): () => Promise<string> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  return async (): Promise<string> => {
    for (;;) {
      const newline = buffer.indexOf('\n')
      if (newline !== -1) {
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        return line
      }
      const { done, value } = await reader.read()
      if (done) return buffer
      buffer += decoder.decode(value)
    }
  }
}

describe('project temp ownership', () => {
  test('selects one private root under the stable project parent', () => {
    const parent = projectTempRoot()
    const root = isolateTempDirectories()

    expect(parent).toBe(join(process.cwd(), '.basis', 'tmp'))
    expect(root.startsWith(join(parent, `run-${process.pid}-`))).toBe(true)
    expect(tmpdir()).toBe(root)
  })

  test('keeps deterministic labels local to the private root', () => {
    const first = tempDirectory('owned')
    const second = tempDirectory('owned')

    expect(first).toBe(join(isolateTempDirectories(), 'owned'))
    expect(second).toBe(join(isolateTempDirectories(), 'owned-2'))
    expect(first.startsWith(isolateTempDirectories())).toBe(true)
    expect(second.startsWith(isolateTempDirectories())).toBe(true)
  })

  test('removes only this process private root', async () => {
    const root = isolateTempDirectories()
    const parent = projectTempRoot()
    const sibling = mkdtempSync(join(parent, 'run-2147483647-sibling-'))

    await cleanupTempDirectories()

    expect(existsSync(root)).toBe(false)
    expect(existsSync(sibling)).toBe(true)
    expect(existsSync(parent)).toBe(true)
    rmSync(sibling, { force: true, recursive: true })
    isolateTempDirectories()
  })

  test('retains the private root when scoped resource cleanup fails', async () => {
    const root = isolateTempDirectories()
    const spy = spyOn(Bun, 'spawnSync').mockImplementation(((command: string[]) => {
      if (command[1] === 'ps') {
        return {
          exitCode: 1,
          stderr: Buffer.from('docker ps failed'),
          stdout: Buffer.from(''),
        }
      }
      return { exitCode: 0, stderr: Buffer.from(''), stdout: Buffer.from('') }
    }) as typeof Bun.spawnSync)

    try {
      await expect(cleanupTempDirectories()).rejects.toThrow('docker ps failed')
      expect(existsSync(root)).toBe(true)
    } finally {
      spy.mockRestore()
      rmSync(root, { force: true, recursive: true })
      isolateTempDirectories()
    }
  })

  test('overlapping native invocations never remove the sibling fixture', async () => {
    const firstScript = `
const { cleanupTempDirectories, isolateTempDirectories, tempDirectory } = await import(${JSON.stringify(modulePath)})
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
const root = isolateTempDirectories()
const fixture = tempDirectory('shared')
writeFileSync(join(fixture, 'value.txt'), 'A')
console.log('READY ' + JSON.stringify({ fixture, root }))
await new Promise(resolve => process.stdin.once('data', resolve))
await cleanupTempDirectories()
console.log('CLEANED ' + JSON.stringify({ root }))
process.exit(0)
`.trim()

    const secondScript = `
const { cleanupTempDirectories, isolateTempDirectories, tempDirectory } = await import(${JSON.stringify(modulePath)})
const { run } = await import('basis/utilities')
const { Logger } = await import('basis/logger')
const silent = new Logger({ silent: true })
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
const root = isolateTempDirectories()
const fixture = tempDirectory('shared')
writeFileSync(join(fixture, 'value.txt'), 'B')
console.log('READY ' + JSON.stringify({ fixture, root }))
await new Promise(resolve => process.stdin.once('data', resolve))
const grandchild = 'import { readFileSync } from "node:fs"\\n' +
  'const content = readFileSync(' + JSON.stringify(join(fixture, 'value.txt')) + ', "utf8")\\n' +
  'if (process.env.TMPDIR !== ' + JSON.stringify(root) + ') throw new Error("TMPDIR mismatch")\\n' +
  'process.stdout.write("CHILD " + content)'
const result = run(process.execPath, ['-e', grandchild], {
  cwd: fixture,
  env: process.env,
  logger: silent,
})
if (result.exitCode !== 0) {
  process.stderr.write(result.stderr)
  process.exit(1)
}
process.stdout.write(result.stdout + '\\n')
await cleanupTempDirectories()
console.log('CLEANED ' + JSON.stringify({ root }))
process.exit(0)
`.trim()

    /*
     * Bidirectional stdio is required for the deterministic sibling barrier;
     * the shared runAsync helper captures output only.
     */
    // eslint-disable-next-line @basis/no-direct-process-spawn
    const first = Bun.spawn([process.execPath, '-e', firstScript], {
      cwd: process.cwd(),
      env: process.env,
      stderr: 'inherit',
      stdin: 'pipe',
      stdout: 'pipe',
    })
    // eslint-disable-next-line @basis/no-direct-process-spawn
    const second = Bun.spawn([process.execPath, '-e', secondScript], {
      cwd: process.cwd(),
      env: process.env,
      stderr: 'inherit',
      stdin: 'pipe',
      stdout: 'pipe',
    })

    try {
      const firstLines = lineReader(first.stdout)
      const secondLines = lineReader(second.stdout)
      const firstReady = JSON.parse((await firstLines()).slice('READY '.length)) as {
        fixture: string,
        root: string,
      }
      const secondReady = JSON.parse((await secondLines()).slice('READY '.length)) as {
        fixture: string,
        root: string,
      }

      expect(firstReady.root).not.toBe(secondReady.root)
      expect(firstReady.fixture).not.toBe(secondReady.fixture)

      first.stdin.write('go\n')
      first.stdin.flush()
      const firstCleaned = JSON.parse((await firstLines()).slice('CLEANED '.length)) as {
        root: string,
      }
      expect(firstCleaned.root).toBe(firstReady.root)
      expect(existsSync(firstReady.root)).toBe(false)

      second.stdin.write('go\n')
      second.stdin.flush()
      expect(await secondLines()).toBe('CHILD B')
      const secondCleaned = JSON.parse((await secondLines()).slice('CLEANED '.length)) as {
        root: string,
      }
      expect(secondCleaned.root).toBe(secondReady.root)
      expect(existsSync(secondReady.root)).toBe(false)
      expect(existsSync(projectTempRoot())).toBe(true)

      expect(await first.exited).toBe(0)
      expect(await second.exited).toBe(0)
    } finally {
      first.kill()
      second.kill()
    }
  })
})
