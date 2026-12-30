import { tempDirectory, waitFor } from 'basis/testing'
import { directories, Logger } from 'basis/utilities'
import { expect, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { NullDatabase } from './Database'
import { Schedule, ScheduleCatchUp, ScheduleStartup, startupOccurrence } from './Schedule'
import { Server } from './Server'

const daily = '0 2 * * *'
const context = {
  backup: async () => { throw new Error('Unexpected backup') },
  db: new NullDatabase(),
  logger: new Logger({ silent: true }),
}

test('schedule registration rejects invalid names and expressions', () => {
  const server = new Server().schedule('database-backup', null).database()
  expect(server.schedule('nightly', daily, () => undefined)).toBe(server)
  expect(() => server.schedule('nightly', 'bad', () => undefined)).toThrow()
  expect(() => server.schedule('../bad', daily, () => undefined)).toThrow()
  expect(() => server.schedule('nightly', '0 0 0 * * *', () => undefined)).toThrow()
})

test('skip is the default and catch-up selects only the latest missed occurrence in the configured timezone', () => {
  const now = new Date('2026-12-12T10:00:00Z')
  const state = { initial: false, since: Date.parse('2026-12-01T00:00:00Z') }
  const options = { catchUp: ScheduleCatchUp.Latest, timezone: 'America/Los_Angeles' }
  expect(startupOccurrence(daily, {}, state, now)).toBeUndefined()
  expect(startupOccurrence(daily, options, state, now)).toEqual(now)
  expect(startupOccurrence(daily, options, state, new Date('2026-12-12T09:59:59Z')))
    .toEqual(new Date('2026-12-11T10:00:00Z'))
  expect(startupOccurrence('* * * * *', options, state, new Date('2026-12-12T10:00:59Z'))).toEqual(now)
  expect(startupOccurrence(daily, options, { ...state, since: now.getTime() }, now)).toBeUndefined()
  expect(startupOccurrence(daily, { ...options, startup: ScheduleStartup.Run }, state, now)).toEqual(now)
})

test('a failed first installation retries on restart and a success is checkpointed once', async () => {
  const directory = directories('schedules', tempDirectory('schedule'))
  let calls = 0
  const run = async (initial: boolean) => {
    const task = new Schedule('backup', daily, () => {
      calls++
      if (calls === 1) throw new Error('unavailable')
    }, { startup: ScheduleStartup.FirstInstallation })
    task.start(context, directory, initial)
    await waitFor(() => calls === (initial ? 1 : 2))
    await task.stop()
  }
  await run(true)
  await run(false)
  expect(await directory.json('backup.json')).toMatchObject({ initial: false })
  const next = new Schedule('backup', daily, () => { calls++ }, { startup: ScheduleStartup.FirstInstallation })
  next.start(context, directory, false)
  await next.stop()
  expect(calls).toBe(2)
})

test('shutdown requested inside a callback waits for its remaining work', async () => {
  const directory = directories('schedules', tempDirectory('schedule-stop'))
  const finished = Promise.withResolvers<undefined>()
  const events: string[] = []
  const task = new Schedule('stop', daily, async () => {
    void task.stop().then(() => {
      events.push('stopped')
      finished.resolve()
    })
    await Promise.resolve()
    await Promise.resolve()
    events.push('completed')
  }, { startup: ScheduleStartup.Run })
  task.start(context, directory, false)
  await finished.promise
  expect(events).toEqual(['completed', 'stopped'])
})

test('a worker receives a shutdown signal and finishes before teardown', async () => {
  const root = tempDirectory('schedule-worker')
  const module = join(root, 'job.ts')
  const shared = new Int32Array(new SharedArrayBuffer(8))
  writeFileSync(module, `export const run = async ({ data, signal }) => {
    Atomics.store(data, 0, 1)
    while (!signal.aborted && !Atomics.load(data, 1)) {
      await new Promise(resolve => setImmediate(resolve))
    }
    Atomics.store(data, 0, 2)
  }`)
  const task = new Schedule('worker', daily, { data: shared, worker: pathToFileURL(module) }, {
    startup: ScheduleStartup.Run,
  })
  task.start(context, directories('schedules', root), false)
  try {
    await waitFor(() => Atomics.load(shared, 0) === 1)
  } finally {
    await task.stop()
  }
  expect(Atomics.load(shared, 0)).toBe(2)
})
