import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import type { ILogger } from '../../utilities'
import { Logger } from '../../utilities'
import type { LifecycleContext } from '../types/Lifecycle'
import type { NullDatabase } from './Database'
import { Server } from './Server'

setDefaultTimeout(20_000)

const silent = new Logger({ colors: false, silent: true })

/**
 * Build a logger that records lifecycle output.
 * @returns The logger and the recorded messages.
 */
function recordingLogger(): { logger: ILogger, messages: string[] } {
  const messages: string[] = []
  const logger: ILogger = {
    error: (...values: string[]) => { messages.push(`error ${values.join(' ')}`) },
    info: (...values: string[]) => { messages.push(`info ${values.join(' ')}`) },
    stopwatchSplit: () => 0,
    stopwatchStart: () => Symbol('stopwatch'),
    stopwatchStop: () => 0,
    warn: (...values: string[]) => { messages.push(`warn ${values.join(' ')}`) },
  }
  return { logger, messages }
}

/**
 * Create a promise with an external resolver.
 * @returns The pending promise and its resolver.
 */
function deferred(): { promise: Promise<void>, resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>(done => {
    resolve = done
  })
  return { promise, resolve }
}

describe('Server lifecycle startup', () => {
  test('runs callback and array contributions in registration order before readiness', async () => {
    const events: string[] = []
    let startupContext: LifecycleContext | undefined

    const server = new Server()
      .lifecycle({
        startup: [
          async context => {
            startupContext = context
            events.push('first')
          },
          () => { events.push('second') },
        ],
      })
      .lifecycle({ startup: () => { events.push('third') } })
      .start({ hostname: '127.0.0.1', logger: silent, port: 0 })

    try {
      expect(events).toEqual([])
      await server.ready()
      expect(events).toEqual(['first', 'second', 'third'])
      expect(startupContext?.db).toBe(server.db)
      expect(startupContext?.logger).toBe(server.logger)
    } finally {
      await server.shutdown()
    }
  })

  test('rejects registration after the server starts', async () => {
    const server = new Server()
      .start({ hostname: '127.0.0.1', logger: silent, port: 0 })

    try {
      await server.ready()
      expect(() => server.lifecycle({ startup: () => undefined }))
        .toThrow('Basis: register lifecycle handlers before starting the server')
    } finally {
      await server.shutdown()
    }
  })

  test('fails readiness and skips later startup handlers', async () => {
    const events: string[] = []

    const server = new Server()
      .lifecycle({
        shutdown: () => { events.push('shutdown') },
        startup: [
          () => { events.push('first') },
          () => {
            events.push('fail')
            throw new Error('seed failed')
          },
          () => { events.push('later') },
        ],
      })
      .start({ hostname: '127.0.0.1', logger: silent, port: 0 })

    try {
      await expect(server.ready()).rejects.toThrow('seed failed')
      expect(events).toEqual(['first', 'fail'])

      const health = await server.handle(new Request('http://localhost/api/health'))
      expect(health?.status).toBe(503)
      expect(await health?.json()).toMatchObject({ error: 'seed failed', status: 'error' })
    } finally {
      await server.shutdown()
    }

    expect(events).toEqual(['first', 'fail', 'shutdown'])
  })

  test('rejects readiness when stopped during the first startup handler', async () => {
    const events: string[] = []
    const entered = deferred()
    const release = deferred()
    let shutdowns = 0

    const server = new Server()
      .lifecycle({
        shutdown: () => {
          shutdowns += 1
          events.push('shutdown')
        },
        startup: [
          async () => {
            events.push('first:enter')
            entered.resolve()
            await release.promise
            events.push('first:exit')
          },
          () => { events.push('second') },
        ],
      })
      .start({ hostname: '127.0.0.1', logger: silent, port: 0 })

    try {
      await entered.promise

      const health = await server.handle(new Request('http://localhost/api/health'))
      expect(health?.status).toBe(503)
      expect(await health?.json()).toMatchObject({ status: 'starting' })

      const ready = server.ready()
      const shutdown = server.shutdown()
      release.resolve()

      await expect(ready).rejects.toThrow('Basis: startup interrupted by shutdown')
      await shutdown
    } finally {
      release.resolve()
      await server.shutdown()
    }

    expect(events).toEqual(['first:enter', 'first:exit', 'shutdown'])
    expect(shutdowns).toBe(1)
    expect((server.db as NullDatabase).closed).toBe(true)
  })

  test('rejects readiness when stopped while the last startup handler is pending', async () => {
    const events: string[] = []
    const entered = deferred()
    const release = deferred()
    let shutdowns = 0

    const server = new Server()
      .lifecycle({
        shutdown: () => {
          shutdowns += 1
          events.push('shutdown')
        },
        startup: async () => {
          events.push('only:enter')
          entered.resolve()
          await release.promise
          events.push('only:exit')
        },
      })
      .start({ hostname: '127.0.0.1', logger: silent, port: 0 })

    try {
      await entered.promise

      const ready = server.ready()
      const shutdown = server.shutdown()
      release.resolve()

      await expect(ready).rejects.toThrow('Basis: startup interrupted by shutdown')
      await shutdown
    } finally {
      release.resolve()
      await server.shutdown()
    }

    expect(events).toEqual(['only:enter', 'only:exit', 'shutdown'])
    expect(shutdowns).toBe(1)
    expect((server.db as NullDatabase).closed).toBe(true)
  })

  test('rejects readiness when stopped before startup handlers begin', async () => {
    const events: string[] = []
    let shutdowns = 0

    const server = new Server()
      .lifecycle({
        shutdown: () => {
          shutdowns += 1
          events.push('shutdown')
        },
        startup: () => { events.push('startup') },
      })
      .start({ hostname: '127.0.0.1', logger: silent, port: 0 })

    const ready = server.ready()
    server.stop()

    try {
      await expect(ready).rejects.toThrow('Basis: startup interrupted by shutdown')
    } finally {
      await server.shutdown()
    }

    expect(events).toEqual(['shutdown'])
    expect(shutdowns).toBe(1)
    expect((server.db as NullDatabase).closed).toBe(true)
  })
})

describe('Server lifecycle shutdown', () => {
  test('runs shutdown contributions in order before closing the database', async () => {
    const events: string[] = []
    let closedDuringShutdown: boolean | undefined

    const server = new Server()
      .lifecycle({
        shutdown: [
          context => {
            events.push('first')
            closedDuringShutdown = (context.db as NullDatabase).closed
          },
          () => { events.push('second') },
        ],
      })
      .lifecycle({ shutdown: () => { events.push('third') } })
      .start({ hostname: '127.0.0.1', logger: silent, port: 0 })

    try {
      await server.ready()
      events.length = 0
      await server.shutdown()
    } finally {
      await server.shutdown()
    }

    expect(events).toEqual(['first', 'second', 'third'])
    expect(closedDuringShutdown).toBe(false)
    expect((server.db as NullDatabase).closed).toBe(true)
  })

  test('logs a shutdown failure and continues with later handlers', async () => {
    const { logger, messages } = recordingLogger()
    const events: string[] = []

    const server = new Server()
      .lifecycle({
        shutdown: [
          () => {
            events.push('fail')
            throw new Error('stop failed')
          },
          () => { events.push('later') },
        ],
      })
      .start({ hostname: '127.0.0.1', logger, port: 0 })

    try {
      await server.ready()
      await server.shutdown()
    } finally {
      await server.shutdown()
    }

    expect(events).toEqual(['fail', 'later'])
    expect(messages.some(message => message.includes('shutdown handler failed: stop failed'))).toBe(true)
  })

  test('runs shutdown contributions once across repeated shutdown calls', async () => {
    let calls = 0

    const server = new Server()
      .lifecycle({ shutdown: () => { calls += 1 } })
      .start({ hostname: '127.0.0.1', logger: silent, port: 0 })

    try {
      await server.ready()
      await server.shutdown()
      await server.shutdown()
    } finally {
      await server.shutdown()
    }

    expect(calls).toBe(1)
  })

  test('stop initiates shutdown contributions before database disposal', async () => {
    const events: string[] = []
    let closedDuringShutdown: boolean | undefined

    const server = new Server()
      .lifecycle({
        shutdown: context => {
          events.push('shutdown')
          closedDuringShutdown = (context.db as NullDatabase).closed
        },
      })
      .start({ hostname: '127.0.0.1', logger: silent, port: 0 })

    try {
      await server.ready()
      server.stop()
      await server.shutdown()
    } finally {
      await server.shutdown()
    }

    expect(events).toEqual(['shutdown'])
    expect(closedDuringShutdown).toBe(false)
    expect((server.db as NullDatabase).closed).toBe(true)
  })
})
