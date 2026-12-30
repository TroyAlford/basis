import { tempDirectory, waitFor } from 'basis/testing'
import { runAsync } from 'basis/utilities'
import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Identity } from '../../oauth'
import { startServer as startFixtureServer } from '../../testing/server'
import type { ILogger } from '../../utilities'
import { HttpVerb, Logger } from '../../utilities'
import { Builder } from './Builder'
import type { Database } from './Database'
import { createDatabase, NullDatabase } from './Database'
import type { ExecutionAssociation } from './ExecutionAssociation'
import { EXECUTION_HEADER, registerExecution, removeExecution } from './ExecutionAssociation'
import { Graph } from './Graph'
import type { InstallationLease } from './Release'
import { DatabaseRelease } from './Release'
import { ScheduleStartup } from './Schedule'
import type { MigrationArtifact, PhysicalSchema } from './Schema'
import { DDL, physicalHash } from './Schema'
import { Server } from './Server'

/*
 * The happy-dom test preload replaces `globalThis.fetch` with a browser fetch
 * that blocks cross-origin requests, so the fixtures are probed with Bun's
 * native `Bun.fetch`.
 */

/** A running server fixture. */
interface ServerHarness {
  /** The port the fixture bound. */
  port: number,
  /** Sends SIGTERM and resolves with the child's exit code. */
  stop: () => Promise<number>,
}

/** The subset of the health payload the tests inspect. */
interface HealthBody {
  /** Present when the build/readiness failed. */
  error?: string,
  /** The application readiness. */
  status?: string,
  /** The release version. */
  version?: string,
}

const repoRoot = join(import.meta.dir, '..', '..', '..')
const fixtureRoot = join(repoRoot, 'testing', 'server')
const fixture = join(fixtureRoot, 'serve.ts')
const active = new Set<ServerHarness>()

/**
 * Starts the managed-server fixture through the Basis server fixture.
 * @param extraEnv Additional environment for the child.
 * @param entry The fixture entrypoint module to start.
 * @param readyStatus Predicate for an acceptable readiness status.
 * @param readyBody Optional predicate for an acceptable readiness body.
 * @returns A harness exposing the bound port and an idempotent stop.
 */
const startServer = async (
  extraEnv: Record<string, string> = {},
  entry: string = fixture,
  readyStatus: (status: number) => boolean = status => status === 200 || status === 503,
  readyBody?: (body: unknown) => boolean,
): Promise<ServerHarness> => {
  if (extraEnv.ROOT) {
    const root = extraEnv.ROOT
    if (!existsSync(join(root, 'node_modules'))) {
      symlinkSync(join(repoRoot, 'node_modules'), join(root, 'node_modules'), 'dir')
    }
  }
  const application = await startFixtureServer({
    cwd: repoRoot,
    entry,
    env: { VERSION: 'test-version', ...extraEnv },
    readyBody,
    readyPath: '/api/health',
    readyStatus,
  })
  const harness: ServerHarness = {
    port: Number(new URL(application.url).port),
    stop: application.stop,
  }

  active.add(harness)
  return harness
}

/**
 * Read the current health response.
 * @param base The server origin.
 * @returns The response and parsed body.
 */
const readHealth = async (base: string): Promise<{ body: HealthBody, response: Response }> => {
  const response = await Bun.fetch(`${base}/api/health`)
  return { body: await response.json() as HealthBody, response }
}

afterEach(async () => {
  for (const harness of active) {
    await harness.stop()
    active.delete(harness)
  }
})

describe('Server', () => {
  test('serves the app through Bun dev-server HMR with runtime facts and no reload shim', async () => {
    const server = await startServer({ HMR: '1' })
    const base = `http://127.0.0.1:${server.port}`

    await readHealth(base)

    const html = await Bun.fetch(base).then(response => response.text())

    /*
     * Development delegates to Bun's dev server: the shell carries Bun's HMR
     * client (served under `/_bun/`) and never the full-page-reload shim Basis
     * used to ship as `hmr.js`.
     */
    expect(html).toContain('/_bun/')
    expect(html).not.toContain('/scripts/hmr.js')

    // The shell carries runtime facts, the SSR payload, and the hydrated root.
    expect(html).toContain('id="basis-runtime"')
    expect(html).toContain('id="basis-bootstrap"')
    expect(html).toContain('id="root"')
    expect(html).toContain('<style id="basis:fixture"')
    expect(html).toContain('<\\/style><script>not markup</script>')
    expect(html).not.toContain('</style><script>not markup</script>')
    expect(html).toContain('Basis managed server')
    expect(html).toContain('<title>Basis &lt;fixture&gt;</title>')

    // Unmatched paths fall back to the same HMR-enabled SPA shell.
    const deep = await Bun.fetch(`${base}/decks/123`)
    expect(deep.status).toBe(200)
    expect(await deep.text()).toContain('/_bun/')

    // Development never reaches the CDN module proxy.
    expect(html).not.toContain('/modules/')

    expect(await server.stop()).toBe(0)
  })

  test('loads request context for SSR and API handlers', async () => {
    const server = new Server()
      .root(fixtureRoot)
      .main('./ContextApplication.tsx')
      .context(async () => ({ context: { greeting: 'hello from context' } }))
      .api([HttpVerb.Get], 'context', (_params, context) => new Response(context.context.greeting))
      .start({ hostname: '127.0.0.1', port: 0 })

    try {
      await server.ready()
      const base = `http://127.0.0.1:${server.port}`

      const html = await Bun.fetch(base).then(response => response.text())
      expect(html).toContain('hello from context')
      expect(html).toContain('id="basis-bootstrap"')

      const api = await server.handle(new Request(`${base}/api/context`))
      expect(await api?.text()).toBe('hello from context')
    } finally {
      server.stop()
    }
  })

  test('keeps health independent of a failing application context loader', async () => {
    let loads = 0
    const server = new Server().context(async () => {
      loads += 1
      throw new Error('application dependency unavailable')
    })

    const response = await server.handle(new Request('http://localhost/api/health'))

    expect(response?.status).toBe(503)
    expect(await response?.json()).toMatchObject({ status: 'starting' })
    expect(loads).toBe(0)
  })

  test('does not load context for unmatched API routes', async () => {
    let loads = 0
    const server = new Server().context(async () => {
      loads += 1
      return { context: {} }
    })

    const response = await server.handle(new Request('http://localhost/api/missing'))

    expect(response?.status).toBe(400)
    expect(loads).toBe(0)
  })

  test('rejects an application context returned without the result wrapper', async () => {
    const server = new Server()
      .context((() => ({ greeting: 'hello' })) as never)
      .api([HttpVerb.Get], 'context', (_params, context) => Response.json(context.context))

    await expect(server.handle(new Request('http://localhost/api/context')))
      .rejects.toThrow('Basis: a context loader must return { context }')
  })

  test('applies context headers and cookies to SSE responses', async () => {
    const server = new Server()
      .context(async ({ cookies }) => ({
        context: {},
        cookies: cookies.set('stream', 'context-value', { path: '/' }),
        headers: { 'X-Context-Stream': 'applied' },
      }))
      .sse('events', (_params, _context, channel) => {
        channel.send('ready', {})
      })

    const response = await server.handle(new Request('http://localhost/events'))

    expect(response?.headers.get('x-context-stream')).toBe('applied')
    expect(response?.headers.get('set-cookie')).toContain('stream=context-value')
    await response?.body?.cancel()
  })

  test('applies context headers and cookies to SSR and API responses', async () => {
    const server = new Server()
      .root(fixtureRoot)
      .main('./ContextApplication.tsx')
      .context(async ({ cookies }) => ({
        context: { greeting: cookies.get('seen') ?? 'missing' },
        cookies: [cookies.set('theme', 'dark', { path: '/' })],
        headers: { 'X-Context': 'applied' },
      }))
      .api([HttpVerb.Get], 'context', (_params, context) => Response.json(context.context))
      .start({ hostname: '127.0.0.1', port: 0 })

    try {
      await server.ready()
      const base = `http://127.0.0.1:${server.port}`
      const response = await Bun.fetch(base, { headers: { cookie: 'seen=request-value' } })

      expect(await response.text()).toContain('request-value')
      expect(response.headers.get('x-context')).toBe('applied')
      expect(response.headers.get('set-cookie')).toContain('theme=dark')

      const api = await server.handle(new Request(`${base}/api/context`, {
        headers: new Headers({ cookie: 'seen=request-value' }),
      }))
      expect(await api?.json()).toEqual({ greeting: 'missing' })
      expect(api?.headers.get('x-context')).toBe('applied')
      expect(api?.headers.get('set-cookie')).toContain('theme=dark')
    } finally {
      await server.shutdown()
    }
  })

  test('never reports healthy when a development build fails', async () => {
    const server = await startServer(
      { ENTRY: './Broken.tsx' },
      fixture,
      status => status === 503,
      body => (body as HealthBody).status === 'error',
    )
    const base = `http://127.0.0.1:${server.port}`

    const { body, response } = await readHealth(base)
    expect(response.status).toBe(503)
    expect(body).toMatchObject({ status: 'error' })

    expect(await server.stop()).toBe(0)
  })
})

describe('Server development HMR', () => {
  test('delivers a hot update over the HMR socket when a source file changes', async () => {
    const dir = tempDirectory('basis-hmr')

    try {
      const valueFile = join(dir, 'value.ts')
      await Bun.write(valueFile, "export const value = 'one'\n")
      await Bun.write(
        join(dir, 'entry.ts'),
        `import { value } from './value'
;(globalThis as { __value?: string }).__value = value
export const Application = () => null
`,
      )

      const server = await startServer({ ENTRY: join(dir, 'entry.ts'), HMR: '1' })
      const base = `http://127.0.0.1:${server.port}`
      await readHealth(base)

      /*
       * Touch the shell once so Bun traces the entrypoint and its import into
       * the module graph; an edit before that would not be watched. A healthy
       * shell proves the build succeeded, not that we are observing a build
       * error frame.
       */
      const shell = await Bun.fetch(base).then(response => response.text())
      expect(shell).not.toContain('Build Failed')

      const script = `
const fs = require('node:fs')
const ws = new WebSocket('ws://127.0.0.1:${server.port}/_bun/hmr')
ws.binaryType = 'arraybuffer'
ws.onopen = () => {
  console.log('OPEN')
  setTimeout(() => fs.writeFileSync(${JSON.stringify(valueFile)}, "export const value = 'two'\\n"), 400)
}
ws.onmessage = event => {
  console.log('MESSAGE', typeof event.data, event.data.byteLength ?? 0)
  setTimeout(() => process.exit(0), 50)
}
ws.onerror = () => { console.log('ERROR'); process.exit(1) }
setTimeout(() => process.exit(0), 8000)
      `.trim()

      const result = await runAsync(process.execPath, ['-e', script])

      expect(result.stdout).toContain('OPEN')
      expect(result.stdout).toMatch(/MESSAGE object \d+/)
      expect(result.exitCode).toBe(0)

      expect(await server.stop()).toBe(0)
    } finally {
      await rm(dir, { force: true, recursive: true })
    }
  })
})

describe('Server SSE idle streams', () => {
  test('opts every SSE response out of the HTTP idle timeout per request', async () => {
    class RecordingServer extends Server {
      readonly keepAlives: number[] = []
      protected override keepSseStreamAlive(request: Request): void {
        this.keepAlives.push(0)
        super.keepSseStreamAlive(request)
      }
    }

    const server = new RecordingServer()
    server.sse('events', (_params, _context, channel) => {
      channel.send('ready', {})
    })

    /*
     * Drive the router directly; this asserts the SSE path opts out and that a
     * non-SSE path does not, independent of the Bun runtime's timeout behavior.
     */
    await server.handle(new Request('http://localhost/events'))
    expect(server.keepAlives).toEqual([0])

    await server.handle(new Request('http://localhost/api/health'))
    expect(server.keepAlives).toEqual([0])
  })

  test('delivers a later event on a stream idle past the server idle timeout', async () => {
    /*
     * Integration/compatibility test: verifies the final behavior on a runtime
     * that enforces idleTimeout. On Bun 1.4.2 a quiet ReadableStream response is
     * not closed by idleTimeout, so this does not by itself demonstrate the
     * timeout contract; the per-request opt-out test above does.
     */
    const server = await startServer({ IDLE_TIMEOUT: '1' })
    const base = `http://127.0.0.1:${server.port}`
    await readHealth(base)

    const response = await Bun.fetch(`${base}/idle`)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/event-stream')

    const reader = response.body?.getReader()
    const decoder = new TextDecoder()
    let text = ''
    const readUntil = async (needle: string): Promise<boolean> => {
      const deadline = Date.now() + 5_000
      while (!text.includes(needle) && Date.now() < deadline) {
        const { done, value } = await reader?.read() ?? { done: true, value: undefined }
        if (done) break
        if (value) text += decoder.decode(value)
      }
      return text.includes(needle)
    }

    expect(await readUntil('"event":"ready"')).toBe(true)
    // The stream is idle from 0s to 2.5s while the server idleTimeout is 1s.
    expect(await readUntil('"event":"pong"')).toBe(true)

    await reader?.cancel()
    expect(await server.stop()).toBe(0)
  })
})

describe('Server readiness', () => {
  test('serves a live request while a scheduled worker is blocked on its own thread', async () => {
    const module = join(tempDirectory('worker'), 'job.ts')
    writeFileSync(module, `export const run = ({ data }) => {
      Atomics.store(data, 0, 1)
      Atomics.wait(data, 1, 0)
      Atomics.store(data, 0, 2)
    }`)
    const data = new Int32Array(new SharedArrayBuffer(8))
    const server = new Server()
      .root(fixtureRoot)
      .main('./Application.tsx')
      .schedule('worker', '0 0 * * *', { data, worker: pathToFileURL(module) }, { startup: ScheduleStartup.Run })
      .start({ hostname: '127.0.0.1', logger: new Logger({ silent: true }), port: 0 })
    try {
      await server.ready()
      await waitFor(() => Atomics.load(data, 0) === 1)
      const response = await Bun.fetch(`http://127.0.0.1:${server.port}/api/health`)
      expect(response.status).toBe(200)
      expect(Atomics.load(data, 0)).toBe(1)
    } finally {
      Atomics.store(data, 1, 1)
      Atomics.notify(data, 1)
      await server.shutdown()
    }
    expect(Atomics.load(data, 0)).toBe(2)
  })

  test('starts only the replacement job after lifecycle startup and drains it before shutdown', async () => {
    const events: string[] = []
    const startup = { startup: ScheduleStartup.Run }
    const server = new Server()
      .root(fixtureRoot)
      .main('./Application.tsx')
      .schedule('job', '0 0 * * *', () => { events.push('replaced') }, startup)
      .schedule('job', '0 0 * * *', async ({ signal }) => {
        events.push('active')
        await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
        events.push('drained')
      }, startup)
      .schedule('unused', '0 0 * * *', () => { events.push('unused') }, startup)
      .schedule('unused', null)
      .lifecycle({
        shutdown: () => { events.push('shutdown') },
        startup: () => { events.push('startup') },
      })
      .start({ hostname: '127.0.0.1', logger: new Logger({ silent: true }), port: 0 })
    try {
      await server.ready()
      await waitFor(() => events.includes('active'))
      expect(events).toEqual(['startup', 'active'])
      expect(() => server.schedule('job', null)).toThrow()
    } finally {
      await server.shutdown()
    }
    expect(events).toEqual(['startup', 'active', 'drained', 'shutdown'])
  })

  test('ready resolves once the initial build succeeds', async () => {
    const server = new Server()
      .root(fixtureRoot)
      .main('./Application.tsx')
      .start({ hostname: '127.0.0.1', port: 0, version: 'test-version' })

    try {
      await expect(server.ready()).resolves.toBeUndefined()
    } finally {
      server.stop()
    }
  })

  test('ready rejects when the SSR entrypoint exports no application component', async () => {
    const server = new Server()
      .root(fixtureRoot)
      .main('./NoApplication.tsx')
      .start({ hostname: '127.0.0.1', logger: new Logger({ silent: true }), port: 0 })

    try {
      await expect(server.ready()).rejects.toThrow('must export Application')
      const health = await server.handle(new Request(`http://127.0.0.1:${server.port}/api/health`))
      expect(health?.status).toBe(503)
      expect(await health?.json()).toMatchObject({ status: 'error' })
    } finally {
      await server.shutdown()
    }
  })

  test('ready rejects when the initial build fails', async () => {
    const server = new Server()
      .root(fixtureRoot)
      .main('./Broken.tsx')
      .start({ hostname: '127.0.0.1', port: 0, version: 'test-version' })

    try {
      await expect(server.ready()).rejects.toThrow()
    } finally {
      server.stop()
    }
  })
})

describe('Builder', () => {
  test('does not establish a watcher when watching is disabled', async () => {
    const builder = new Builder({ root: fixtureRoot, watch: false })
    await builder.add('index.js', './Application.tsx')

    const outputs = await builder.initialBuild()
    expect(builder.watching).toBe(false)
    /*
     * `index.js` is the logical route name; the run also emits a sourcemap, so
     * assert the entrypoint is present rather than a total count.
     */
    expect(outputs.map(output => output.name)).toContain('index.js')

    await builder.stop()
  })

  test('establishes a watcher in development', async () => {
    const builder = new Builder({ root: fixtureRoot, watch: true })
    await builder.add('index.js', './Application.tsx')
    await builder.initialBuild()

    expect(builder.watching).toBe(true)

    await builder.stop()
    expect(builder.watching).toBe(false)
  })
})

/**
 * Build a logger that records every message instead of writing to the console.
 * @returns The recording logger and the messages it captured.
 */
function createRecordingLogger(): { readonly logger: ILogger, readonly messages: string[] } {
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
 * Restore environment variables that a test overwrote.
 * @param previous - The values captured before the test ran.
 */
function restoreEnv(previous: Readonly<Record<string, string | undefined>>): void {
  for (const key of Object.keys(previous)) {
    const value = previous[key]
    if (value === undefined) Reflect.deleteProperty(process.env, key)
    else process.env[key] = value
  }
}

/**
 * Build the canonical empty physical catalog for a disposable test migration.
 * @returns The empty physical schema.
 */
function emptyPhysicalSchema(): PhysicalSchema {
  return {
    constraints: [],
    extensions: [],
    functions: [],
    grants: [],
    policies: [],
    roles: [],
    schemas: ['public'],
    tables: [],
    triggers: [],
  }
}

/**
 * Write one reviewed migration release beneath a test application root.
 * @param root - Application root.
 * @param graph - Graph the artifact must reach.
 * @returns The reviewed artifact.
 */
function writeReleaseFixture(root: string, graph: Graph): MigrationArtifact {
  const artifact = DDL.review(DDL.plan({
    actual: emptyPhysicalSchema(),
    appRole: 'basis_app',
    desired: graph,
    superuser: true,
  }), {
    appRole: 'basis_app',
    schema: graph.schema,
    superuser: true,
    version: '0001',
  })
  const directory = join(root, 'migrations')
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, '0001.json'), `${JSON.stringify(artifact, null, 2)}\n`)
  writeFileSync(join(directory, 'manifest.json'), `${JSON.stringify({
    migrations: ['0001.json'],
    version: 'test-release',
  }, null, 2)}\n`)
  return artifact
}

/**
 * Create a promise with externally controlled settlement.
 * @returns The promise and its settlement functions.
 */
function deferred<T>(): {
  promise: Promise<T>,
  reject: (reason?: unknown) => void,
  resolve: (value: T | PromiseLike<T>) => void,
} {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((settle, fail) => {
    resolve = settle
    reject = fail
  })
  return { promise, reject, resolve }
}

describe('Server graph configuration', () => {
  test('accepts Graph-derived database configuration without a second model', () => {
    const graph = new Graph({ entities: [{ fields: [], name: 'Note' }] })
    const server = new Server()
      .graph(graph)
      .database({ image: 'postgres:17-alpine' })

    expect(() => server.graph(graph)).not.toThrow()
    expect(() => server.database({ image: 'postgres:17-alpine' })).not.toThrow()
    expect(() => server.database({ url: 'postgresql://127.0.0.1:1/basis' } as never))
      .toThrow('unsupported database option')
  })

  test('rejects external PostgreSQL configuration', () => {
    expect(() => new Server().database({
      url: 'postgres://basis:basis@127.0.0.1:1/basis',
    } as never)).toThrow('unsupported database option')
  })

  test('rejects managed operations through their promises after shutdown', async () => {
    const db = createDatabase()
    await db.close()
    const operation = db.query('Label', { fields: ['id'] })
    await expect(operation).rejects.toThrow('Managed database is not connected')
    expect(() => db.sql).toThrow('Database is closed')
  })

  test('uses a null capability when no database is configured', async () => {
    const server = new Server()
      .start({ hostname: '127.0.0.1', logger: new Logger({ silent: true }), port: 0 })

    try {
      const missing = 'No database is configured for this server'
      const db = server.db
      const fail = (): never => { throw new Error('Unexpected callback') }
      for (const operation of [
        db.connect(),
        db.asOwner(fail),
        db.tx(fail),
        db.query('Label', { fields: ['id'] }),
        db.create('Label', {}),
        db.create('Label', []),
        db.edit('Label', {}, {}),
        db.edit('Label', []),
        db.delete('Label', {}),
        db.upsert('Label', {}, {}),
      ]) await expect(operation).rejects.toThrow(missing)
      expect(() => db.sql).toThrow(missing)
    } finally {
      await server.shutdown()
    }

    expect(server.db.closed).toBe(true)
  })

  test('does not install process signal handlers for embedded startup', async () => {
    const sigint = process.listenerCount('SIGINT')
    const sigterm = process.listenerCount('SIGTERM')
    const server = new Server()
      .start({
        hostname: '127.0.0.1',
        logger: new Logger({ silent: true }),
        port: 0,
        signals: false,
      })

    try {
      expect(process.listenerCount('SIGINT')).toBe(sigint)
      expect(process.listenerCount('SIGTERM')).toBe(sigterm)
    } finally {
      await server.shutdown()
    }
  })

  test('rejects a prepared database without a configured Graph', () => {
    const server = new Server()
    const database = new NullDatabase()
    const close = spyOn(database, 'close')
    const artifact = {
      appRole: 'basis_app',
      checksum: 'fixture',
      superuser: true,
      targetHash: 'fixture',
    } as MigrationArtifact

    expect(() => server.start({
      hostname: '127.0.0.1',
      logger: new Logger({ silent: true }),
      port: 0,
      signals: false,
    }, { artifact, database })).toThrow('requires the application Graph')
    expect(close).not.toHaveBeenCalled()
  })

  test('rejects a prepared artifact that disagrees with the configured Graph', () => {
    const graph = new Graph({
      entities: [{ fields: [{ field: 'title', type: 'String' }], name: 'Note' }],
      schema: 'public',
    })
    const server = new Server()
      .root(fixtureRoot)
      .main('./Application.tsx')
      .graph(graph)
    const database = new NullDatabase()
    const close = spyOn(database, 'close')
    const artifact = {
      appRole: 'basis_app',
      checksum: 'fixture',
      superuser: true,
      targetHash: 'not-the-graph',
    } as MigrationArtifact

    expect(() => server.start({
      hostname: '127.0.0.1',
      logger: new Logger({ silent: true }),
      port: 0,
      signals: false,
    }, { artifact, database })).toThrow('does not match the configured application Graph')
    expect(close).not.toHaveBeenCalled()
  })

  test('fails closed on missing, stale, or foreign associations and preserves application errors', async () => {
    const graph = new Graph({
      entities: [{ fields: [{ field: 'title', type: 'String' }], name: 'Note' }],
      schema: 'public',
    })
    const artifact = {
      appRole: 'basis_app',
      checksum: 'fixture',
      superuser: true,
      targetHash: physicalHash(graph.physicalSchema('basis_app', true)),
    } as MigrationArtifact
    const server = new Server()
      .graph(graph)
      .sse('events', () => undefined)
      .api([HttpVerb.Get], 'explode', () => {
        throw new Error('application exploded')
      })
      .start({
        hostname: '127.0.0.1',
        logger: new Logger({ silent: true }),
        port: 0,
        signals: false,
      }, { artifact, database: new NullDatabase(), execution: true })

    const token = 'execution-association-test'
    const foreignToken = 'execution-association-foreign'
    registerExecution({
      asOwner: async () => { throw new Error('unused') },
      assertTopLevel: () => undefined,
      database: {} as never,
      end: () => undefined,
      owner: server.db,
      runRequest: async work => await work(),
      serverDatabase: {} as never,
      settle: async () => undefined,
      token,
      withActor: async (_actor, work) => await work(),
    } as ExecutionAssociation)
    registerExecution({
      asOwner: async () => { throw new Error('unused') },
      assertTopLevel: () => undefined,
      database: {} as never,
      end: () => undefined,
      owner: {},
      runRequest: async work => await work(),
      serverDatabase: {} as never,
      settle: async () => undefined,
      token: foreignToken,
      withActor: async (_actor, work) => await work(),
    } as ExecutionAssociation)

    try {
      const missing = await server.handle(new Request('http://127.0.0.1/api/ping'))
      expect(missing?.status).toBe(409)
      const stale = await server.handle(new Request('http://127.0.0.1/api/ping', {
        headers: { [EXECUTION_HEADER]: 'stale' },
      }))
      expect(stale?.status).toBe(409)
      const foreign = await server.handle(new Request('http://127.0.0.1/api/ping', {
        headers: { [EXECUTION_HEADER]: foreignToken },
      }))
      expect(foreign?.status).toBe(409)
      const socketRequest = new Request('http://127.0.0.1/socket', {
        headers: { [EXECUTION_HEADER]: token, upgrade: 'websocket' },
      })
      socketRequest.headers.set('upgrade', 'websocket')
      const socket = await server.handle(socketRequest)
      expect(socket?.status).toBe(501)
      const events = await server.handle(new Request('http://127.0.0.1/api/events', {
        headers: { [EXECUTION_HEADER]: token },
      }))
      expect(events?.status).toBe(501)
      const exploded = await server.handle(new Request('http://127.0.0.1/api/explode', {
        headers: { [EXECUTION_HEADER]: token },
      }))
      expect(exploded?.status).toBe(500)
    } finally {
      removeExecution(token)
      removeExecution(foreignToken)
      await server.shutdown()
    }
  })

  test('rejects a prepared artifact that conflicts with the configured migration', () => {
    const graph = new Graph({
      entities: [{ fields: [{ field: 'title', type: 'String' }], name: 'Note' }],
      schema: 'public',
    })
    const targetHash = physicalHash(graph.physicalSchema('basis_app', true))
    const configured = {
      appRole: 'basis_app',
      checksum: 'configured',
      superuser: true,
      targetHash,
    } as MigrationArtifact
    const prepared = {
      ...configured,
      checksum: 'prepared',
    } as MigrationArtifact
    const server = new Server()
      .root(fixtureRoot)
      .main('./Application.tsx')
      .graph(graph)
      .migration(configured)
    const database = new NullDatabase()
    const close = spyOn(database, 'close')

    expect(() => server.start({
      hostname: '127.0.0.1',
      logger: new Logger({ silent: true }),
      port: 0,
      signals: false,
    }, { artifact: prepared, database })).toThrow('conflicts with the configured migration')
    expect(close).not.toHaveBeenCalled()
  })

  test('prepared startup connects the prepared database without autonomous release', async () => {
    const graph = new Graph({
      entities: [{ fields: [{ field: 'title', type: 'String' }], name: 'Note' }],
      schema: 'public',
    })
    const artifact = {
      appRole: 'basis_app',
      checksum: 'prepared',
      superuser: true,
      targetHash: physicalHash(graph.physicalSchema('basis_app', true)),
    } as MigrationArtifact
    let connected = false
    let closed = false
    const database = {
      close: async () => { closed = true },
      get closed() { return closed },
      connect: async () => { connected = true },
    } as unknown as Database
    const apply = spyOn(DatabaseRelease.prototype, 'apply').mockImplementation(async () => {
      throw new Error('prepared startup must not run a release')
    })
    const acquire = spyOn(DatabaseRelease.prototype, 'acquireOwnership').mockImplementation(async () => {
      throw new Error('prepared startup must not acquire installation ownership')
    })
    const session = new Identity({ provider: 'test', public: 'client', secret: 'secret' })
    const request = new Request('https://example.test/')
    const headers = new Headers()
    session.set(request, headers, 'user')
    request.headers.set('cookie', headers.get('set-cookie')?.split(';')[0] ?? '')
    const server = new Server()
      .identity(session)
      .root(fixtureRoot)
      .graph(graph)
      .start({
        hostname: '127.0.0.1',
        logger: new Logger({ silent: true }),
        port: 0,
        signals: false,
      }, { artifact, database })

    try {
      // A signed-in reload during startup must not render an anonymous shell.
      await expect(server.handleUI(request)).rejects.toThrow('No administrative database connection is configured')
      await expect(server.ready()).rejects.toThrow('No administrative database connection is configured')
      expect(connected).toBe(true)
      expect(closed).toBe(true)
      expect(apply).not.toHaveBeenCalled()
      expect(acquire).not.toHaveBeenCalled()
    } finally {
      apply.mockRestore()
      acquire.mockRestore()
      await server.shutdown()
    }
  })

  test('shutdown waits for an in-flight release before relinquishing ownership', async () => {
    const graph = new Graph({
      entities: [{ fields: [{ field: 'title', type: 'String' }], name: 'Note' }],
      schema: 'public',
    })
    const root = tempDirectory('basis-release-shutdown')
    writeReleaseFixture(root, graph)
    const apply = deferred<{ applied: string[], changed: boolean, warnings: never[] }>()
    const started = deferred<undefined>()
    let released = false
    let startupRan = false
    const lease = {
      assertOwnership: () => lease,
      release: async () => { released = true },
    } as unknown as InstallationLease
    const acquire = spyOn(DatabaseRelease.prototype, 'acquireOwnership').mockResolvedValue(lease)
    const owned = spyOn(DatabaseRelease.prototype, 'applyOwned').mockImplementation(async () => {
      started.resolve(undefined)
      return await apply.promise
    })
    const autonomous = spyOn(DatabaseRelease.prototype, 'apply').mockImplementation(async () => {
      throw new Error('owned startup must not acquire a second release lease')
    })
    const server = new Server()
      .root(root)
      .graph(graph)
      .lifecycle({ startup: () => { startupRan = true } })
      .start({
        hostname: '127.0.0.1',
        logger: new Logger({ silent: true }),
        port: 0,
        signals: false,
      })
    const connect = spyOn(server.db, 'connect')
    const ready = server.ready().catch(() => undefined)

    try {
      const shutdown = server.shutdown()
      let settled = false
      void shutdown.then(() => { settled = true })
      await started.promise
      expect(settled).toBe(false)
      expect(acquire).toHaveBeenCalledTimes(1)
      expect(owned).toHaveBeenCalledTimes(1)
      expect(autonomous).not.toHaveBeenCalled()
      expect(released).toBe(false)

      apply.resolve({ applied: [], changed: false, warnings: [] })
      await shutdown
      await ready
      expect(released).toBe(true)
      expect(connect).not.toHaveBeenCalled()
      expect(startupRan).toBe(false)
    } finally {
      await server.shutdown()
      connect.mockRestore()
      acquire.mockRestore()
      owned.mockRestore()
      autonomous.mockRestore()
      await rm(root, { force: true, recursive: true })
    }
  })
})

describe('Server logging', () => {
  test('constructs a standard Basis Logger and exposes it', () => {
    const server = new Server()

    expect(server.logger).toBeInstanceOf(Logger)
  })

  test('routes startup and shutdown through the injected logger', () => {
    const { logger, messages } = createRecordingLogger()
    const server = new Server()
      .root(fixtureRoot)
      .main('./Application.tsx')
      .start({ hostname: '127.0.0.1', logger, port: 0, version: 'test-version' })

    try {
      expect(messages.some(message => message.includes('listening http://'))).toBe(true)
    } finally {
      server.stop()
    }

    expect(messages.some(message => message.includes('stopping'))).toBe(true)
  })

  test('does not write lifecycle output through raw console when a logger is injected', () => {
    const { logger } = createRecordingLogger()
    const logged = spyOn(console, 'log').mockImplementation(() => undefined)
    const server = new Server()
      .root(fixtureRoot)
      .main('./Application.tsx')
      .start({ hostname: '127.0.0.1', logger, port: 0, version: 'test-version' })

    try {
      expect(logged).not.toHaveBeenCalled()
    } finally {
      server.stop()
      logged.mockRestore()
    }
  })

  test('attaches SERVICE_NAME, VERSION, and GIT_SHA to the default logger', () => {
    const previous = {
      GIT_SHA: process.env.GIT_SHA,
      SERVICE_NAME: process.env.SERVICE_NAME,
      VERSION: process.env.VERSION,
    }
    process.env.SERVICE_NAME = 'mtg-proxifier'
    process.env.VERSION = '1.2.3'
    process.env.GIT_SHA = 'abc123'

    const captures: string[] = []
    const logged = spyOn(console, 'log').mockImplementation((...values: unknown[]) => {
      captures.push(values.map(String).join(' '))
    })

    try {
      const server = new Server()
      server.logger.info('hello')

      expect(captures.join('\n')).toContain('[mtg-proxifier 1.2.3 abc123]')
    } finally {
      logged.mockRestore()
      restoreEnv(previous)
    }
  })
})

describe('Server WebSocket routes', () => {
  test('accepts upgrades on a registered route', async () => {
    const server = await startServer()

    /*
     * Connect from a native child process: the happy-dom test preload replaces
     * `WebSocket` with a browser stand-in that does not perform a real upgrade.
     */
    const script = `
const ws = new WebSocket('ws://127.0.0.1:${server.port}/echo')
ws.onopen = () => { console.log('connected'); ws.close(); process.exit(0) }
ws.onerror = () => { console.log('failed'); process.exit(1) }
setTimeout(() => { console.log('timeout'); process.exit(2) }, 5000)
    `.trim()

    const result = await runAsync(process.execPath, ['-e', script])

    expect(result.stdout).toContain('connected')
    expect(result.exitCode).toBe(0)

    expect(await server.stop()).toBe(0)
  })
})

const favIconFixture = join(repoRoot, 'testing', 'favicon', 'serve.ts')

describe('Server favicon', () => {
  test('discovers, serves, and links a favicon at the app root', async () => {
    const dir = tempDirectory('basis-favicon')

    try {
      const bytes = new Uint8Array([1, 2, 3, 4])
      await Bun.write(join(dir, 'favicon.png'), bytes)

      const server = await startServer({ ROOT: dir }, favIconFixture)
      const base = `http://127.0.0.1:${server.port}`
      await readHealth(base)

      const shell = await Bun.fetch(base).then(response => response.text())
      expect(shell).toContain('rel="icon"')
      expect(shell).toContain('href="/assets/favicon"')

      const response = await Bun.fetch(`${base}/assets/favicon`)
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toBe('image/png')
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes)

      expect(await server.stop()).toBe(0)
    } finally {
      await rm(dir, { force: true, recursive: true })
    }
  })

  test('serves an IconBase favicon at the standard URL', async () => {
    const server = await startServer({ COLOR: 'ff0000', FAVICON: 'icon', FILLED: 'true' }, favIconFixture)
    const base = `http://127.0.0.1:${server.port}`
    await readHealth(base)

    const shell = await Bun.fetch(base).then(response => response.text())
    expect(shell).toContain('rel="icon"')
    expect(shell).toContain('href="/assets/favicon"')

    const svg = await Bun.fetch(`${base}/assets/favicon`).then(response => response.text())
    expect(svg).toContain('stroke="#ff0000"')

    expect(await server.stop()).toBe(0)
  })

  test('renders Basis and app icons at /icons/{Name}.svg with query options', async () => {
    const server = await startServer({}, favIconFixture)
    const base = `http://127.0.0.1:${server.port}`
    await readHealth(base)

    const basis = await Bun.fetch(`${base}/icons/TriangleRight.svg?color=00ff00`).then(response => response.text())
    expect(basis).toContain('stroke="#00ff00"')

    const custom = await Bun.fetch(`${base}/icons/Custom.svg`).then(response => response.text())
    expect(custom).toContain('<svg')

    expect((await Bun.fetch(`${base}/icons/NotAnIcon.svg`)).status).toBe(404)

    expect(await server.stop()).toBe(0)
  })

  test('injects the favicon link into the development shell', async () => {
    const server = await startServer({ COLOR: '0000ff', FAVICON: 'icon' }, favIconFixture)
    const base = `http://127.0.0.1:${server.port}`
    await readHealth(base)

    const shell = await Bun.fetch(base).then(response => response.text())
    expect(shell).toContain('rel="icon"')
    expect(shell).toContain('href="/assets/favicon"')

    expect(await server.stop()).toBe(0)
  })

  test('defaults to the Basis mark when nothing is configured or discovered', async () => {
    const dir = tempDirectory('basis-nofavicon')

    try {
      const server = await startServer({ ROOT: dir }, favIconFixture)
      const base = `http://127.0.0.1:${server.port}`
      await readHealth(base)

      const shell = await Bun.fetch(base).then(response => response.text())
      expect(shell).toContain('href="/assets/favicon"')

      const svg = await Bun.fetch(`${base}/assets/favicon`).then(response => response.text())
      expect(svg).toContain('<svg')

      expect(await server.stop()).toBe(0)
    } finally {
      await rm(dir, { force: true, recursive: true })
    }
  })
})
