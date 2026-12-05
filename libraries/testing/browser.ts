import { run as runCommand } from 'basis/utilities'
import { createHash } from 'node:crypto'
import { appendFileSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import type { Browser, BrowserContext, BrowserContextOptions, Page } from 'playwright'
import { reapDeadTestContainers, testContainerLabels } from './containers'

/*
 * Run-scoped snapshot runtime.
 *
 * Visual capture is expensive to start and cheap to reuse: one Docker
 * container running the pinned Playwright image, one browser connection, one
 * reusable page for React-element captures, and one short-lived context per
 * application visit. The runtime is memoised on `globalThis`, so every test
 * file in a Bun run resolves the same instance, and the testing preload tears it
 * down exactly once when the run ends.
 *
 * Capture always runs in the container, never in a host browser: local
 * development and CI render in the same image, so a snapshot cannot depend on
 * the host's Chromium build, operating-system libraries, or fonts. The browser
 * is lazy — a run that never captures a screenshot never starts Docker.
 */

/** Environment variable that, when set, receives one line per lifecycle event. */
export const SNAPSHOT_ACTIVITY_LOG = 'BASIS_SNAPSHOT_ACTIVITY_LOG'

/**
 * Remediation shown when the snapshot runtime cannot start.
 *
 * Capture runs Chromium inside the pinned Playwright container, so the runtime
 * needs a working Docker daemon — not a host browser or its system libraries.
 * This is the exact next step for a machine whose Docker is missing or stopped.
 */
export const DOCKER_UNAVAILABLE_HELP =
  'Visual snapshots run Chromium inside Docker. Basis pins ' +
  'mcr.microsoft.com/playwright:v<installed playwright>-noble so local development and CI ' +
  'render in the same browser; it never launches a host browser. Install Docker, make sure ' +
  'the daemon is running, and re-run.'

/**
 * Name the pinned container image for an installed Playwright version.
 * @param version - The installed Playwright version.
 * @returns The container image reference.
 */
export function playwrightImage(version: string): string {
  return `mcr.microsoft.com/playwright:v${version}-noble`
}

/**
 * The pinned container image for the installed Playwright version.
 * @returns The container image reference the runtime will use.
 */
export function snapshotImage(): string {
  return playwrightImage(playwrightMount().version)
}

/**
 * Extract the remote browser endpoint from a container's run-server output.
 * @param log - The container's combined log output.
 * @returns The `ws://` endpoint, or null when no endpoint has been announced.
 */
export function parseServerEndpoint(log: string): string | null {
  return /Listening on (ws:\/\/\S+)/.exec(log)?.[1] ?? null
}

/**
 * Extract the published localhost port from `docker port` output.
 * @param output - The command's standard output, for example `127.0.0.1:32768`.
 * @returns The host port, or null when the port is not published.
 */
export function parsePublishedPort(output: string): number | null {
  const match = /:(\d+)\s*$/m.exec(output.trim())
  return match ? Number(match[1]) : null
}

/**
 * Wrap a container or browser startup failure with actionable remediation.
 * @param cause - The error thrown while starting the runtime.
 * @returns The augmented error.
 */
export function dockerUnavailableError(cause: unknown): Error {
  const detail = cause instanceof Error ? cause.message : String(cause)
  return new Error(`${DOCKER_UNAVAILABLE_HELP}\n\nUnderlying error: ${detail}`, { cause })
}

/** The mounted Playwright package and its core dependency, as host paths. */
interface PlaywrightMount {
  /** Absolute host path of the `playwright-core` package directory. */
  core: string,
  /** Absolute host path of the `playwright` package directory. */
  dir: string,
  /** The installed Playwright version. */
  version: string,
}

/**
 * Resolve the Playwright package the client will mount into the container.
 *
 * The client and the container must run the same Playwright version, so the
 * image tag and the mounted package both come from the installed dependency
 * rather than a constant. Resolution is relative to this module, so it follows
 * the consumer's dependency graph.
 * @returns The package directories and version.
 */
function playwrightMount(): PlaywrightMount {
  const require = createRequire(import.meta.url)
  const manifest = require.resolve('playwright/package.json')
  const dir = dirname(manifest)
  const { version } = JSON.parse(readFileSync(manifest, 'utf-8')) as { version: string }
  const core = dirname(createRequire(manifest).resolve('playwright-core/package.json'))
  return { core, dir, version }
}

/** Docker command result. */
interface DockerResult {
  /** Process exit code. */
  code: number,
  /** Combined standard error. */
  stderr: string,
  /** Combined standard output. */
  stdout: string,
}

/**
 * Run a Docker CLI command and capture its output.
 * @param args - Arguments after `docker`.
 * @returns The exit code and captured output.
 */
function docker(args: string[]): DockerResult {
  const proc = runCommand('docker', args)
  return {
    code: proc.exitCode,
    stderr: proc.stderr,
    stdout: proc.stdout,
  }
}

/** The run-server port inside the container; published to a random host port. */
const RUN_SERVER_PORT = 3000

/**
 * Remove one exact Docker container and require success.
 * @param id - Container id or name.
 * @throws {Error} When Docker reports a non-zero exit.
 */
function removeContainer(id: string): void {
  const result = docker(['rm', '-f', id])
  if (result.code !== 0) {
    throw new Error(result.stderr.trim() || `docker rm exited with ${result.code}`)
  }
}

/**
 * Remove a container after a startup failure while preserving both errors.
 * Throws the original initialization failure with cleanup context appended.
 * @param id - Container id or name.
 * @param error - The original initialization failure.
 */
function cleanupStartupFailure(id: string, error: unknown): never {
  const original = error instanceof Error ? error : new Error(String(error))
  try {
    removeContainer(id)
  } catch (cleanupError) {
    const detail = cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
    original.message = `${original.message}\n\nBasis: container cleanup also failed: ${detail}`
  }
  throw original
}

/**
 * Resolve the stable container name for one mounted Playwright runtime.
 * @param mount - Mounted Playwright package identity.
 * @returns The Docker container name.
 */
function containerName(mount: PlaywrightMount): string {
  const version = mount.version.replace(/[^a-z0-9]+/gi, '-')
  const identity = createHash('sha256')
    .update(`${mount.version}\u0000${mount.dir}\u0000${mount.core}`)
    .digest('hex')
    .slice(0, 12)
  const base = `basis-playwright-${version}-${identity}`
  return `${base}-${process.pid}`
}

/**
 * Wait for one running container to publish its run-server port.
 * @param id - Container id or name.
 * @returns The browser endpoint.
 */
async function endpointFor(id: string): Promise<string> {
  const deadline = Date.now() + READY_TIMEOUT_MS
  while (Date.now() < deadline) {
    const logs = docker(['logs', id])
    const output = `${logs.stdout}${logs.stderr}`
    if (parseServerEndpoint(output)) {
      const port = parsePublishedPort(docker(['port', id, `${RUN_SERVER_PORT}/tcp`]).stdout)
      if (port !== null) return `ws://127.0.0.1:${port}/`
    }
    if (logs.code !== 0) {
      throw dockerUnavailableError(output.trim() || 'the Playwright container exited before it was ready')
    }
    await Bun.sleep(READY_POLL_MS)
  }
  throw dockerUnavailableError(`the Playwright container did not publish an endpoint within ${READY_TIMEOUT_MS}ms`)
}

/** How long to wait for the container to announce its browser endpoint. */
const READY_TIMEOUT_MS = 60_000

/** How often to poll the container log while waiting for its endpoint. */
const READY_POLL_MS = 50

/** Upper bound on the single browser connection. */
const CONNECT_TIMEOUT_MS = 60_000

/**
 * Observe one Playwright container's Docker state.
 * @param name - Container name.
 * @returns The state, or an empty string when absent.
 */
function containerState(name: string): string {
  return docker([
    'ps', '-a', '--filter', `name=^/${name}$`, '--format', '{{.State}}',
  ]).stdout.trim()
}

/**
 * Attach to an existing Playwright container.
 * @param name - Container name.
 * @param state - Observed Docker state.
 * @returns The browser endpoint and container identity.
 */
async function attachContainer(name: string, state: string): Promise<{ endpoint: string, id: string }> {
  if (state !== 'running') {
    const started = docker(['start', name])
    if (started.code !== 0) {
      throw dockerUnavailableError(started.stderr.trim() || `docker start exited with ${started.code}`)
    }
  }
  let endpoint: string
  try {
    endpoint = await endpointFor(name)
  } catch (error) {
    cleanupStartupFailure(name, error)
  }
  record(`container-attach ${name}`)
  return { endpoint, id: name }
}

/**
 * Start the one snapshot container and resolve its published browser endpoint.
 *
 * The container is detached and unnamed (Docker assigns the identity). Its
 * `run-server` listens on a fixed in-container port that is published to a
 * random localhost port, so the browser is reachable without host networking,
 * and the containerised browser reaches the application server through
 * Playwright's loopback exposure on the single connection. Nothing about the
 * container is fixed on the host: no name, no host port, no state outside the
 * returned id.
 * @returns The container id and its browser endpoint.
 */
async function startContainer(): Promise<{ endpoint: string, id: string }> {
  reapDeadTestContainers()
  const mount = playwrightMount()
  const image = playwrightImage(mount.version)
  const name = containerName(mount)
  const state = containerState(name)

  if (state !== '') return await attachContainer(name, state)

  const args = [
    'run', '-d', '--pull', 'missing', '--ipc=host',
    '--name', name,
    ...testContainerLabels(),
    '-p', `127.0.0.1::${RUN_SERVER_PORT}`,
    '-e', 'PLAYWRIGHT_BROWSERS_PATH=/ms-playwright',
    '-v', `${mount.dir}:/opt/pw/node_modules/playwright:ro`,
    '-v', `${mount.core}:/opt/pw/node_modules/playwright-core:ro`,
    image,
    'node', '/opt/pw/node_modules/playwright/cli.js',
    'run-server', '--host', '0.0.0.0', '--port', String(RUN_SERVER_PORT),
  ]

  let run: DockerResult
  try {
    run = docker(args)
  } catch (error) {
    throw dockerUnavailableError(error)
  }
  if (run.code !== 0) {
    /*
     * Two first-time callers can race on the same name. The loser must attach
     * to the winner rather than reporting a name conflict.
     */
    const winner = containerState(name)
    if (winner !== '') return await attachContainer(name, winner)
    throw dockerUnavailableError(run.stderr.trim() || `docker run exited with ${run.code}`)
  }

  const id = run.stdout.trim() || name
  record(`container-start ${id}`)
  let endpoint: string
  try {
    endpoint = await endpointFor(id)
  } catch (error) {
    cleanupStartupFailure(id, error)
  }
  return { endpoint, id }
}
/** The process-wide snapshot runtime, created on first capture. */
interface SnapshotRuntime {
  /** The one connected browser. */
  browser: Browser,
  /** Deterministic context reused for React-element captures. */
  captureContext: BrowserContext | null,
  /** Page reused for React-element captures. */
  capturePage: Page | null,
  /** Serialises element captures so concurrent test files do not interleave. */
  captureQueue: Promise<unknown>,
  /** The running container's id. */
  containerId: string,
}

/** The process-wide runtime registry. */
interface RuntimeRegistry {
  /** The runtime being started or already running. */
  runtime: Promise<SnapshotRuntime> | null,
  /** Whether teardown has run; guards idempotent close and post-close starts. */
  stopped: boolean,
}

/** The `globalThis` property that holds the run-scoped runtime registry. */
const REGISTRY_PROPERTY = '__basisSnapshotRuntime'

/**
 * The process-wide registry, created on first use.
 * @returns The shared registry.
 */
function registry(): RuntimeRegistry {
  const scope = globalThis as unknown as Record<string, unknown>
  const existing = scope[REGISTRY_PROPERTY] as RuntimeRegistry | undefined
  if (existing) return existing

  const created: RuntimeRegistry = { runtime: null, stopped: false }
  scope[REGISTRY_PROPERTY] = created
  return created
}

/**
 * Append a lifecycle event when the activity log is enabled.
 *
 * This is observability for the runtime's lifecycle test, not coordination:
 * with no `BASIS_SNAPSHOT_ACTIVITY_LOG` set it is inert, and a failed write
 * never fails a snapshot.
 * @param event - The event line to record.
 */
function record(event: string): void {
  const path = process.env[SNAPSHOT_ACTIVITY_LOG]
  if (!path) return
  try {
    appendFileSync(path, `${event}\n`)
  } catch {
    // Observability only; a failed log must never fail a snapshot.
  }
}

/**
 * Start the runtime: one container, one browser connection.
 * @returns The running runtime.
 */
async function startRuntime(): Promise<SnapshotRuntime> {
  const { endpoint, id } = await startContainer()

  let browser: Browser
  try {
    const { chromium } = await import('playwright')
    browser = await chromium.connect(endpoint, {
      exposeNetwork: '<loopback>',
      timeout: CONNECT_TIMEOUT_MS,
    })
  } catch (error) {
    cleanupStartupFailure(id, dockerUnavailableError(error))
  }

  record('browser-connect')
  return {
    browser,
    captureContext: null,
    capturePage: null,
    captureQueue: Promise.resolve(),
    containerId: id,
  }
}

/**
 * Resolve the already-prepared runtime without starting anything.
 * @returns The shared runtime.
 * @throws {Error} When the preload did not prepare the browser lane.
 */
function readyRuntime(): Promise<SnapshotRuntime> {
  const scope = registry()
  if (scope.stopped) {
    throw new Error('Basis: the shared browser was already stopped for this run.')
  }
  if (!scope.runtime) {
    throw new Error(
      'Basis: the shared browser is not prepared. Run screenshot or E2E files through the Basis preload.',
    )
  }
  return scope.runtime
}

/**
 * Start the shared browser runtime and await readiness.
 *
 * This is the only path that starts the runtime; every accessor is ready-only.
 */
export async function prepareBrowser(): Promise<void> {
  const scope = registry()
  if (scope.stopped) {
    throw new Error('Basis: the shared browser cannot start after it was stopped.')
  }
  if (!scope.runtime) {
    scope.runtime = startRuntime()
    // Avoid an unhandled rejection when preparation fails and teardown also runs.
    void scope.runtime.catch(() => undefined)
  }
  await scope.runtime
}

/**
 * The one browser every capture in the run shares.
 * @returns The connected browser.
 * @throws {Error} When the preload did not prepare the browser lane.
 */
export async function withBrowser(): Promise<Browser> {
  return (await readyRuntime()).browser
}

/**
 * Close the browser and remove the container, once.
 *
 * Idempotent, so the preload's end-of-run teardown and an interruption handler
 * cannot double-close. A run that never captured never started Docker, so this
 * is a no-op.
 */
export async function closeRuntime(): Promise<void> {
  const scope = registry()
  if (scope.stopped) return
  scope.stopped = true

  const pending = scope.runtime
  scope.runtime = null
  if (!pending) return

  const runtime = await pending.catch(() => null)
  if (!runtime) return

  const errors: Error[] = []
  const attempt = async (label: string, operation: () => Promise<void>): Promise<void> => {
    try {
      await operation()
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      errors.push(new Error(`Basis: ${label} failed during browser cleanup: ${detail}`, { cause: error }))
    }
  }

  await attempt('context closure', async () => {
    await runtime.captureContext?.close()
  })
  await attempt('browser closure', async () => {
    await runtime.browser.close()
  })
  await attempt('container removal', async () => {
    removeContainer(runtime.containerId)
  })
  record('teardown')

  if (errors.length > 0) {
    throw new AggregateError(errors, `Basis: ${errors.length} browser cleanup operation(s) failed`)
  }
}

/** The deterministic context options shared by capture and visits. */
const CONTEXT_OPTIONS: BrowserContextOptions = {
  colorScheme: 'light',
  deviceScaleFactor: 1,
  reducedMotion: 'reduce',
  viewport: { height: 800, width: 1280 },
}

/**
 * Run a React-element capture on the shared page, one at a time.
 *
 * Element captures are standalone documents, so re-creating a context and page
 * per capture is pure overhead — the dominant cost of a large icon matrix.
 * Reusing one page and replacing its document is deterministic, and the queue
 * keeps concurrent test files from interleaving on it. Application `visit`s
 * still open a fresh context on the same browser, so server/browser state cannot
 * leak between them.
 * @param fn - Callback receiving the shared page.
 * @returns The callback's result.
 */
export async function withCapturePage<T>(fn: (page: Page) => Promise<T>): Promise<T> {
  const runtime = await readyRuntime()
  const run = runtime.captureQueue.then(async () => {
    if (!runtime.capturePage || runtime.capturePage.isClosed()) {
      runtime.captureContext ??= await runtime.browser.newContext(CONTEXT_OPTIONS)
      runtime.capturePage = await runtime.captureContext.newPage()
    }
    return await fn(runtime.capturePage)
  })
  runtime.captureQueue = run.then(() => undefined, () => undefined)
  return await run
}

/** A viewport size. */
export interface Viewport {
  /** Viewport height in pixels. */
  height: number,
  /** Viewport width in pixels. */
  width: number,
}

/** Options for {@link withPage}. */
export interface PageOptions {
  /** Additional Playwright context options, merged over the deterministic defaults. */
  context?: BrowserContextOptions,
  /** Viewport size. Defaults to `1280x800`. */
  viewport?: Viewport,
}

/**
 * Open a deterministically configured page on the shared browser, run a
 * callback, then dispose the page and its context.
 * @param fn - Callback receiving the page.
 * @param options - Context options.
 * @returns The callback's result.
 */
export async function withPage<T>(
  fn: (page: Page) => Promise<T>,
  options: PageOptions = {},
): Promise<T> {
  const browser = await withBrowser()
  const context = await browser.newContext({
    ...CONTEXT_OPTIONS,
    ...(options.viewport ? { viewport: options.viewport } : {}),
    ...options.context,
  })
  try {
    return await fn(await context.newPage())
  } finally {
    await context.close()
  }
}
