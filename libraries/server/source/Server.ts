import type { Server as BunServer, ServerWebSocket } from 'bun'
import type { FSWatcher } from 'chokidar'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'
import * as React from 'react'
import { renderToString } from 'react-dom/server'
import { pluginBrowserImports, pluginMarkdown, pluginSASS } from '../../bun-plugins'
import { setServingMode } from '../../bun-plugins/source/servingMode'
import { setVendorSpecifiers } from '../../bun-plugins/source/vendorRuntime'
import type { Identity } from '../../oauth'
import type { HeadCollector } from '../../react/components/Head/Head'
import { HeadProvider } from '../../react/components/Head/Head'
import { IndexHTML } from '../../react/components/IndexHTML/IndexHTML'
import { styleEntries } from '../../react/utilities/style'
import type { BasisRuntime, ILogger, URI } from '../../utilities'
import { assertBasisServerCompatible, directories, HttpVerb, Logger, parseTemplateURI, parseURI, serializeBasisRuntime } from '../../utilities'
import type { HealthStatus } from '../apis/health'
import { health } from '../apis/health'
import { ping } from '../apis/ping'
import type { APIRoute } from '../types/APIRoute'
import type { LifecycleContext, LifecycleDefinition, LifecycleHandler } from '../types/Lifecycle'
import type { RouteContext } from '../types/RouteContext'
import type { RouteRegistrar } from '../types/RouteRegistrar'
import type { Socket, SocketHandlers } from '../types/Socket'
import type { SseHandler } from '../types/SseChannel'
import { runAsRequestActor } from './ActorContext'
import { loadApplicationModel } from './ApplicationModel'
import { Authorization } from './Authorization'
import type { ControllerClass } from './Controller'
import type { ComposedRoute } from './ControllerRoutes'
import { mountController, sortComposedRoutes } from './ControllerRoutes'
import type { CookieChange } from './Cookies'
import { Cookies, serializeCookie } from './Cookies'
import type { Database, DatabaseOptions, ManagedDatabaseOptions, OwnerDatabase } from './Database'
import { createDatabase, databaseOperations, NullDatabase, openAdmin } from './Database'
import { DEV_SHELL_ROUTE, devShellDirectory, VENDOR_MARKER, writeDevShell, writeHydrationEntry } from './DevShell'
import { EXECUTION_HEADER, ExecutionAssociationError, runWithExecution } from './ExecutionAssociation'
import type { FavIconInput, IconOptions, IconRegistry, ResolvedFavIcon } from './FavIcon'
import { FAVICON_URL, favIconResponse, iconResponse, matchIconPath, resolveFavIcon, resolveIcon } from './FavIcon'
import type { Graph } from './Graph'
import { ManagedPostgresService } from './ManagedPostgresService'
import type { OAuthIdentity, OAuthOptions } from './OAuth'
import { OAuth } from './OAuth'
import { ManagedPostgresOperations } from './PostgresOperations'
import { DatabaseRelease, InstallationLease } from './Release'
import type { ScheduleHandler, ScheduleOptions } from './Schedule'
import { Schedule, ScheduleCatchUp, ScheduleStartup } from './Schedule'
import type { MigrationArtifact } from './Schema'
import { DDL, physicalHash } from './Schema'
import type { SocketData } from './Sockets'
import { createSocket, normalizeSocketTemplate } from './Sockets'
import { sseResponse } from './Sse'
import type { StaticMount } from './StaticMount'
import { internalStateRoot, isInternalStatePath, isWithinPath, normalizeMountPrefix, publicStaticFile, serveMount } from './StaticMount'
import type { VendorBuild } from './Vendor'
import { buildVendorBundle, discoverVendorSpecifiers } from './Vendor'

/** Request-scoped data supplied to a {@link Server.context} loader. */
export interface ContextInput<CookieSchema extends Record<string, string> = Record<string, string>> {
  /** Parsed request cookies. */
  readonly cookies: Cookies<CookieSchema>,
  /** Request-scoped database capability. */
  readonly db: Database,
  /** Verified canonical user id, or null for anonymous. */
  readonly identity: string | null,
  /** Server lifecycle logger. */
  readonly logger: ILogger,
  /** The incoming request. */
  readonly request: Request,
}

/** Application context plus optional response metadata. */
export interface ContextResult<AppContext extends object> {
  /** Application context value. */
  readonly context: AppContext,
  /** Response cookies. */
  readonly cookies?: CookieChange | readonly CookieChange[],
  /** Response headers, excluding cookies. */
  readonly headers?: HeadersInit,
}

type ContextLoader<
  AppContext extends object,
  CookieSchema extends Record<string, string>,
> = (
  input: ContextInput<CookieSchema>,
) => ContextResult<AppContext> | Promise<ContextResult<AppContext>>

interface ResolvedContext<AppContext extends object> {
  readonly context: AppContext,
  readonly cookies: readonly CookieChange[],
  readonly headers: Headers,
}

/**
 * Whether an `If-None-Match` header matches the current strong ETag.
 * @param header - The request header value.
 * @param etag - The current strong ETag, including quotes.
 * @returns Whether the client's cached representation is still current.
 */
function matchesETag(header: string | null, etag: string): boolean {
  if (!header) return false
  return header.split(',').some(value => {
    const candidate = value.trim()
    return candidate === '*' || candidate === etag || candidate === `W/${etag}`
  })
}

/** Verified provider identity with optional work after canonical enrollment. */
export interface ServerOAuthIdentity extends OAuthIdentity {
  /**
   * Run application-specific work after the provider subject maps to a live
   * canonical User. The callback receives the restricted server database and
   * the canonical enrolled identity.
   */
  readonly onEnrolled?: (context: {
    readonly db: OwnerDatabase,
    readonly id: string,
  }) => Promise<void> | void,
}

/** Options accepted by {@link Server.oauth}. */
export interface ServerOAuthOptions extends Omit<OAuthOptions, 'identity'> {
  /** Resolve the provider subject and optional post-enrollment contribution. */
  readonly identity: (accessToken: string) => Promise<string | ServerOAuthIdentity | null>,
}

/** Options for {@link Server.start}. */
export interface ServerOptions {
  /**
   * Enable Bun's live HMR server. Defaults to true outside production and
   * false when `NODE_ENV=production`. Preview can set this explicitly while
   * still using production React.
   */
  hmr?: boolean,
  /** Interface to bind. Defaults to `HOST`, then `127.0.0.1`. */
  hostname?: string,
  /**
   * HTTP idle timeout in seconds passed to `Bun.serve` (maximum 255; `0`
   * disables it globally). SSE responses always opt out per request, so this
   * only affects other requests; leave unset for Bun's default.
   */
  idleTimeout?: number,
  /**
   * Log sink for server/HMR lifecycle output. Defaults to a standard Basis
   * {@link Logger} carrying the platform context (`SERVICE_NAME`, `VERSION`,
   * `GIT_SHA`) and colorized output. Inject one to customize or silence it.
   */
  logger?: ILogger,
  /** Port to bind. Defaults to `PORT`, then `80`. Use `0` for an ephemeral port. */
  port?: number,
  /**
   * Trusted public origin used for executable vendor script URLs, for example
   * `https://app.example` behind a TLS-terminating reverse proxy. Defaults to
   * `PUBLIC_ORIGIN`, then the incoming request origin.
   */
  publicOrigin?: string,
  /** Whether `start` installs process SIGINT/SIGTERM handlers. Defaults to true. */
  signals?: boolean,
  /**
   * Release version reported by `/api/health` and embedded as runtime context.
   * Defaults to `VERSION`, then `development`. Alforge supplies this as the
   * authoritative release version from the strict semver release tag (for
   * example `0.6.1`); the exact deployed checkout is a separate `GIT_SHA`, and
   * `package.json.version` is never the source.
   */
  version?: string,
}

/** One prepared database and reviewed migration artifact for embedded startup. */
export interface PreparedServerInput {
  /** The reviewed migration artifact already applied to the database. */
  readonly artifact: MigrationArtifact,
  /** The already connected canonical database capability. */
  readonly database: Database,
  /** Whether to require transactional E2E request associations. */
  readonly execution?: boolean,
}

/**
 * A server for building, serving, and (in development) hot reloading React
 * applications.
 *
 * The server always delegates to Bun's server and serves the SPA shell through
 * an HTML route. Development and explicit previews enable Bun's live HMR; a
 * normal production start uses Bun's production serving mode without HMR.
 * Development uses React Fast Refresh with the development React runtime.
 * Preview and production-React HMR use Basis's production class-component
 * transform, which preserves mounted instances for supported updates and falls
 * back to remount or reload when an update cannot be applied safely.
 *
 * Beyond `api` routes, the server owns first-class SSE (`sse`), WebSocket
 * (`socket`), and static-mount (`mount`) facilities.
 */
export class Server<
  AppContext extends object = Record<string, never>,
  CookieSchema extends Record<string, string> = Record<string, string>,
> implements RouteRegistrar<AppContext> {
  static BadRequest: Response = new Response(null, { status: 400, statusText: 'Bad Request' })
  static NotFound: Response = new Response(null, { status: 404, statusText: 'Not Found' })

  #apis = new Map<string, APIRoute<object, AppContext>>()
  #assets: string | null = null
  #authorization: Authorization | null = null
  #graph: Graph | null = null
  #closing: Promise<void> | null = null
  #database: Database = new NullDatabase()
  #databaseOptions: DatabaseOptions | null = null
  #databaseStartupRun: Promise<void> = Promise.resolve()
  #executionEnabled = false
  #lifecycleShutdown: LifecycleHandler[] = []
  #lifecycleShutdownRun: Promise<void> | null = null
  #lifecycleStartup: LifecycleHandler[] = []
  #lifecycleStartupRun: Promise<void> | null = null
  #stopping = false
  #contextCache = new WeakMap<Request, Promise<ResolvedContext<AppContext>>>()
  #contextLoader: ContextLoader<AppContext, CookieSchema> | null = null
  #mainComponent: React.ComponentType<AppContext> | null = null
  #mainComponentVersion = -1
  #mainBuilds = new Map<number, Promise<React.ComponentType<AppContext>>>()
  #mainPath: string | null = null
  #mainVersion = 0
  #ssrScope = Math.random().toString(16).slice(2)
  #watcher: FSWatcher | null = null
  #favIcon: ResolvedFavIcon | null = null
  #favIconInput: FavIconInput | null = null
  #favIconOptions: IconOptions = {}
  #icons: IconRegistry = {}
  #identity: Identity | null = null
  #initialInstallation = false
  #installationLease: InstallationLease | null = null
  #logger: ILogger = new Logger()
  #mounts: StaticMount[] = []
  #ready: Promise<void> = Promise.resolve()
  #readyError: Error | null = null
  #schedules = new Map<string, Schedule | null>()
  #schemaExpectation: MigrationArtifact | null = null
  #root: string = process.cwd()
  #server: BunServer<SocketData> | null = null
  #sockets = new Map<string, SocketHandlers>()
  #sse = new Map<string, SseHandler>()
  #status: HealthStatus = 'starting'
  #title = 'Document'
  #publicOrigin: string | null = null
  #version = 'development'
  #vendorBuild: VendorBuild | null = null
  #vendorRoot: string | null = null
  #vendorScripts: readonly string[] = []

  constructor() {
    this.#api([HttpVerb.Get], 'health', () => this.#health(), false)
    this.#api([HttpVerb.Get], 'ping', ping, false)
  }

  /**
   * The bound hostname.
   * @returns The bound hostname, or `undefined` before starting.
   */
  get hostname(): string | undefined {
    return this.#server?.hostname
  }

  /**
   * The logger the server uses for lifecycle output.
   *
   * Applications should log through this surface so their messages share the
   * standard format, platform context, and colorized output. Inject a custom
   * logger through {@link ServerOptions.logger} to redirect or silence it.
   * @returns The server's logger.
   */
  get logger(): ILogger {
    return this.#logger
  }

  /**
   * The bound port.
   * @returns The bound port, or `undefined` before starting.
   */
  get port(): number | undefined {
    return this.#server?.port
  }

  /**
   * The canonical authorization capability when configured.
   * @returns The authorization service, or null.
   */
  get auth(): Authorization | null {
    return this.#authorization
  }

  /**
   * The server-owned database capability.
   *
   * A server always has a database capability. When {@link database} has not
   * configured one, this is a {@link NullDatabase} whose calls fail gracefully.
   * @returns The database capability.
   */
  get db(): Database {
    return this.#database
  }

  /**
   * Immutable runtime facts embedded into the SPA shell for the client
   * application context. `SERVICE_NAME`, `VERSION`, and `GIT_SHA` are read from
   * the platform environment; unknown values are `null`.
   * @returns The runtime facts.
   */
  get runtime(): BasisRuntime {
    return {
      gitSha: nonEmpty(Bun.env.GIT_SHA),
      identity: null,
      serviceName: nonEmpty(Bun.env.SERVICE_NAME),
      version: this.#version === 'development' ? nonEmpty(Bun.env.VERSION) : this.#version,
    }
  }

  /**
   * Resolves once the application's initial build succeeds, or rejects when it
   * fails. A managed process can await this before signalling readiness;
   * `/api/health` stays `503` until the same point.
   * @returns A promise that settles when the app is built and ready.
   */
  ready(): Promise<void> {
    return this.#ready
  }

  /**
   * Sets the application context loader for this server.
   *
   * The loader runs once per request and its result is available to API
   * handlers and the server-rendered application.
   * @param loader - Request-scoped context resolver.
   * @returns The server, typed with the resolved context.
   */
  context<C extends object, S extends Record<string, string> = CookieSchema>(
    loader: ContextLoader<C, S>,
  ): Server<C, S> {
    const typed = this as unknown as Server<C, S>
    typed.#contextLoader = loader
    return typed
  }

  /**
   * Registers ordered, awaited startup and shutdown contributions.
   *
   * Each boundary accepts one callback or an array of callbacks, and multiple
   * calls compose in registration order. Startup handlers run after the
   * database, build, watcher, SSR, and vendor infrastructure is ready and
   * before readiness resolves; a startup failure rejects {@link ready}. Do not
   * await {@link ready} from inside a startup handler. Shutdown handlers run
   * before {@link shutdown} disposes the server-owned database; a shutdown
   * failure is logged and later handlers still run. Register contributions
   * before {@link start}.
   * @param definition - The lifecycle contributions to add.
   * @returns The server.
   */
  lifecycle(definition: LifecycleDefinition): this {
    if (this.#server) {
      throw new Error('Basis: register lifecycle handlers before starting the server')
    }
    this.#lifecycleStartup.push(...lifecycleHandlers(definition.startup))
    this.#lifecycleShutdown.push(...lifecycleHandlers(definition.shutdown))
    return this
  }

  /**
   * Register or replace a named cron job before startup. Null suppresses even a built-in job.
   * @param name - Stable job identity, including database-backup for the managed default.
   * @param pattern - Five-field cron expression, or null to remove the job.
   * @param handler - Asynchronous callback or local worker module.
   * @param options - Startup, catch-up and timezone policies.
   * @returns The server.
   */
  schedule(name: string, pattern: string, handler: ScheduleHandler, options?: ScheduleOptions): this
  schedule(name: string, pattern: null): this
  schedule(name: string, pattern: string | null, handler?: ScheduleHandler, options?: ScheduleOptions): this {
    if (this.#server || this.#stopping) throw new Error('Basis: register schedules before starting the server')
    if (pattern === null) this.#schedules.set(name, null)
    else {
      if (!handler) throw new Error('Basis: schedule requires a handler')
      this.#schedules.set(name, new Schedule(name, pattern, handler, options))
    }
    return this
  }

  /**
   * Resolve the verified request identity without inheriting a test actor.
   * @param request - The incoming request.
   * @returns The canonical verified user id, or null.
   */
  async #resolveRequestIdentity(request: Request): Promise<string | null> {
    const verified = this.#identity?.get(request) ?? null
    if (!this.#authorization || !verified) return verified
    // Never treat a signed-in reload as anonymous while the pool is starting.
    await this.#databaseStartupRun
    const authorization = this.#authorization
    return await runAsRequestActor({ id: null }, () => authorization.resolve(verified))
  }

  /**
   * Resolves the application context once for a request.
   * @param request - The incoming request.
   * @param identity - The verified canonical user id, or null.
   * @returns The cached context promise.
   */
  #resolveContext(request: Request, identity: string | null): Promise<ResolvedContext<AppContext>> {
    const cached = this.#contextCache.get(request)
    if (cached) return cached

    const loader = this.#contextLoader
    const resolved = (async () => {
      if (!loader) {
        return { context: {} as AppContext, cookies: [], headers: new Headers() }
      }

      const value: unknown = await loader({
        cookies: new Cookies<CookieSchema>(request.headers.get('cookie')),
        db: this.#database,
        identity,
        logger: this.#logger,
        request,
      })
      if (!isContextResult<AppContext>(value)) {
        throw new Error('Basis: a context loader must return { context }')
      }

      const cookies = value.cookies === undefined
        ? []
        : Array.isArray(value.cookies) ? value.cookies : [value.cookies]
      return { context: value.context, cookies, headers: new Headers(value.headers) }
    })()
    this.#contextCache.set(request, resolved)
    return resolved
  }

  /**
   * Resolve identity and context once, then enrich the response inside the actor scope.
   * Apply application headers and response cookies to both route and SSR responses.
   * @param request - Incoming request, when rendering for a client.
   * @param work - The matched operation.
   * @param requiresContext - Whether the route loads application context.
   * @returns The operation response with any context metadata.
   */
  async #withRequestContext<R extends Request | undefined>(
    request: R,
    work: (context: Omit<RouteContext<AppContext>, 'request'> & { request: R }) => Response | Promise<Response>,
    requiresContext = true,
  ): Promise<Response> {
    const identity = request && requiresContext ? await this.#resolveRequestIdentity(request) : null
    return await runAsRequestActor({ id: identity }, async () => {
      const resolved = request && requiresContext ? await this.#resolveContext(request, identity) : undefined
      const response = await work({
        context: resolved?.context ?? {} as AppContext,
        db: this.#database,
        identity,
        logger: this.#logger,
        request,
      })
      if (!resolved) return response
      for (const [name, value] of resolved.headers) {
        if (name.toLowerCase() === 'set-cookie') {
          throw new Error('Basis: set response cookies through context.cookies, not context.headers')
        }
        response.headers.append(name, value)
      }
      for (const cookie of resolved.cookies) {
        response.headers.append('Set-Cookie', serializeCookie(cookie))
      }
      return response
    })
  }

  /**
   * Processes an API request.
   *
   * API templates match only under `/api`. Root paths are the application's
   * SPA surface, so a template such as `art` matches `/api/art` but never
   * claims `/art`; non-API root paths fall through to the SPA shell.
   * @param uri - The URI to handle.
   * @param request - The incoming request.
   * @returns The API response, or `null` when no template matches.
   */
  async handleAPI(uri: URI, request: Request): Promise<Response | null> {
    if (uri.type !== 'api') return null
    const match = matchRoute(uri.route, this.#apis, route => route.verbs.has(request.method as HttpVerb))
    if (!match) return null
    return this.#withRequestContext(
      request,
      context => match.route.handler(match.params, context),
      match.route.requiresContext,
    )
  }

  /**
   * Handles a request against the registered static mounts.
   * @param uri - The URI to handle.
   * @returns The mounted response, or `null` when no mount claims the path.
   */
  async handleMount(uri: URI): Promise<Response | null> {
    for (const mount of this.#mounts) {
      const response = await serveMount(mount, uri.path)
      if (response !== null) return response
    }
    return null
  }

  /**
   * Processes an SSE request (GET only).
   *
   * SSE streams are a server facility rather than an API or an SPA route, so
   * both the `/api` form and a root-level route remain available.
   * @param uri - The URI to handle.
   * @param request - The incoming request.
   * @returns The event-stream response, a `405`, or `null` when no template matches.
   */
  async handleSse(uri: URI, request: Request): Promise<Response | null> {
    const target = uri.type === 'api' ? uri.route : uri.route ? '' : uri.type
    const match = matchRoute(target, this.#sse)
    if (!match) return null
    if (this.#executionEnabled) {
      return new Response('Basis: SSE execution is not supported in transactional E2E', { status: 501 })
    }
    if (request.method !== 'GET') {
      return new Response(null, {
        headers: { allow: 'GET' },
        status: 405,
        statusText: 'Method Not Allowed',
      })
    }
    return this.#withRequestContext(request, context => (
      sseResponse(match.params, context as RouteContext, match.route)
    ))
  }

  /**
   * Handles an asset request.
   *
   * Vendor artifacts are the standard `/assets/vendor` subtree and are versioned
   * by content hash; other assets retain the server's modification-time
   * versioning.
   * @param uri - The URI to handle.
   * @param request - The incoming request, when available, for conditional vendor requests.
   * @returns The asset response.
   */
  async handleAsset(uri: URI, request?: Request): Promise<Response> {
    const vendorRoute = uri.route === 'vendor' || uri.route.startsWith('vendor/')
    const vendorRoot = this.#vendorRoot ?? path.join(this.#root, 'dist', 'vendor')
    const vendor = vendorRoute && fs.existsSync(vendorRoot)
    const root = vendor ? vendorRoot : this.#assets
    if (!root || isInternalStatePath(uri.route)) return Server.NotFound

    const relative = vendor ? uri.route.slice('vendor'.length).replace(/^\/+/, '') : uri.route
    if (relative.length === 0) return Server.NotFound

    const filePath = path.join(root, relative)
    const internalRoot = internalStateRoot(root)
    if (
      !isWithinPath(filePath, root)
      || isWithinPath(filePath, internalRoot)
    ) {
      return Server.NotFound
    }

    const active = vendor ? this.#activeVendorAsset(filePath) : null
    if (active) return this.#serveVendor(uri, active, null, request, Bun.file(filePath).type)

    const asset = await publicStaticFile(filePath, internalRoot)
    if (!asset) return Server.NotFound

    if (vendor) return this.#serveVendor(uri, null, asset, request, asset.type)

    const version = asset.lastModified.toString()

    try {
      if (uri.query.has('v', version)) {
        return new Response(asset, {
          headers: { 'Content-Type': asset.type, 'ETag': version },
          status: 200,
        })
      } else {
        uri.query.set('v', version)
        return new Response(null, {
          headers: { Location: uri.toString() },
          status: 307,
        })
      }
    } catch {
      return Server.NotFound
    }
  }

  /**
   * Serve one content-versioned vendor artifact.
   * @param uri - The vendor request URI.
   * @param active - The active immutable snapshot, or null for file fallback.
   * @param asset - The resolved vendor file.
   * @param request - The incoming request, when available.
   * @param type - The response content type.
   * @returns The versioned asset, a redirect to the current version, or a 304.
   */
  async #serveVendor(
    uri: URI,
    active: { contents: Uint8Array<ArrayBuffer>, hash: string } | null,
    asset: ReturnType<typeof Bun.file> | null,
    request: Request | undefined,
    type: string,
  ): Promise<Response> {
    try {
      const bytes = active?.contents ?? new Uint8Array(await asset?.arrayBuffer() ?? [])
      const hash = active?.hash ?? createHash('sha256').update(bytes).digest('hex')
      const etag = `"${hash}"`
      const immutable = 'public, max-age=31536000, immutable'

      if (uri.query.get('v') !== hash) {
        uri.query.set('v', hash)
        return new Response(null, {
          headers: { 'Cache-Control': 'no-cache', 'Location': uri.toString() },
          status: 307,
        })
      }

      if (matchesETag(request?.headers.get('if-none-match') ?? null, etag)) {
        return new Response(null, {
          headers: { 'Cache-Control': immutable, 'ETag': etag },
          status: 304,
        })
      }

      return new Response(bytes, {
        headers: { 'Cache-Control': immutable, 'Content-Type': type, 'ETag': etag },
        status: 200,
      })
    } catch {
      return Server.NotFound
    }
  }

  /**
   * Resolve the active immutable bytes for one vendor file or source map.
   * @param filePath - Absolute path being requested.
   * @returns The active hash and contents, or null when no active build owns it.
   */
  #activeVendorAsset(filePath: string): { contents: Uint8Array<ArrayBuffer>, hash: string } | null {
    for (const asset of this.#vendorBuild?.assets ?? []) {
      if (asset.file === filePath) return { contents: asset.contents, hash: asset.hash }
      if (asset.sourceMap?.file === filePath) {
        return { contents: asset.sourceMap.contents, hash: asset.sourceMap.hash }
      }
    }
    return null
  }

  /**
   * Render registered component stylesheets into the document head so the first
   * paint uses the same styles as the hydrated client.
   * @param entries - The request's captured stylesheet registry entries.
   * @returns One style element per captured stylesheet.
   */
  #styleTags(entries: readonly (readonly [string, string])[]): string {
    return entries.map(([id, css]) => {
      const escapedId = id.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
      const safeCss = css.replace(/<\/style/gi, '<\\/style')
      return `<style id="${escapedId}" data-injected-by="style-utility">${safeCss}</style>`
    }).join('')
  }

  /**
   * Handles a UI request.
   *
   * When an {@link Server.identity} capability is configured, the request is
   * verified through it and the signed-in user id is embedded into the runtime
   * facts the SPA shell boots from.
   * @param request - The request being answered, when available.
   * @returns The UI response.
   */
  async handleUI(request?: Request): Promise<Response> {
    return this.#withRequestContext(request, ({ context, identity }) => this.#renderUI(context, identity ?? null))
  }

  /**
   * Render the application shell using the resolved application context.
   * @param context - Application context.
   * @param identity - Verified user identity.
   * @returns The rendered shell.
   */
  async #renderUI(context: AppContext, identity: string | null): Promise<Response> {
    const runtime: BasisRuntime = { ...this.runtime, identity }
    const component = await this.#loadMain()
    const head: HeadCollector = {}
    const rendered = component
      ? React.createElement(HeadProvider, { collector: head }, React.createElement(component, context))
      : null
    const application = rendered ? renderToString(rendered) : ''
    const styleSnapshot = styleEntries()
    const title = head.title || this.#title
    const favicon = `<link rel="icon" href="${FAVICON_URL}" />`
    const runtimeScript = [
      '<script id="basis-runtime" type="application/json">',
      serializeBasisRuntime(runtime),
      '</script>',
    ].join('')
    const bootstrapScript = [
      '<script id="basis-bootstrap" type="application/json">',
      serializeBootstrap(context),
      '</script>',
    ].join('')

    if (!this.#server) {
      const fallback = renderToString(React.createElement(IndexHTML, {
        favicon: false,
        runtime,
        scripts: [],
        title,
      }))
      const html = fallback
        .replace('<div id="root"></div>', `<div id="root">${application}</div>`)
        .replace('</head>', `${this.#styleTags(styleSnapshot)}${runtimeScript}${bootstrapScript}</head>`)
      return new Response(html, {
        headers: { 'Content-Type': 'text/html' },
      })
    }

    const response = await Bun.fetch(this.#devShellURL())
    const origin = this.#publicOrigin ?? ''
    const html = this.#vendorScripts.length > 0
      ? this.#injectVendorScripts(await response.text(), origin)
      : await response.text()
    const headers = new Headers(response.headers)
    headers.delete('content-encoding')
    headers.delete('content-length')
    const NativeResponse = Object.getPrototypeOf(await Bun.fetch('data:text/plain,')) as Response
    const shell = new (NativeResponse.constructor as new (body: BodyInit, init?: ResponseInit) => Response)(html, {
      headers,
      status: response.status,
      statusText: response.statusText,
    })
    return new HTMLRewriter()
      .on('title', {
        element: element => { element.setInnerContent(title) },
      })
      .on('head', {
        element: element => {
          element.append(
            `${this.#styleTags(styleSnapshot)}${favicon}${runtimeScript}${bootstrapScript}`,
            { html: true },
          )
        },
      })
      .on('#root', {
        element: element => { element.setInnerContent(application, { html: true }) },
      })
      .transform(shell)
  }

  /**
   * Inject the standard vendor scripts at the generated shell marker.
   *
   * Bun's HTML bundler treats absolute local paths as files to resolve. Use an
   * absolute HTTP origin so production HTML routes preserve the vendor script
   * as an external request. Development behaves the same way.
   * @param html - The Bun-generated shell HTML.
   * @param origin - The request origin, or an empty string when unavailable.
   * @returns The shell HTML with the vendor script tags in place of the marker.
   */
  #injectVendorScripts(html: string, origin: string): string {
    const scripts = this.#vendorScripts
      .map(src => {
        const url = origin === '' ? src : `${origin}${src}`
        return `<script src="${url.replace(/[&"]/g, char => (char === '&' ? '&amp;' : '&quot;'))}"></script>`
      })
      .join('')
    return html.replace(VENDOR_MARKER, scripts)
  }

  /**
   * Discover and build the application's client vendor bundle.
   *
   * Discovery walks the client graph, follows workspace source, and records bare
   * imports that resolve into node_modules. The bundle is built before the
   * application shell consumes it. This is a startup snapshot; adding or removing
   * a client dependency, or changing an installed package, requires a restart.
   * @param entrypoints - The generated browser entrypoints.
   * @param nodeEnv - Vendor build environment for the current serving mode.
   * @returns The client vendor specifiers.
   */
  async #prepareVendor(
    entrypoints: readonly string[],
    nodeEnv: 'development' | 'production',
  ): Promise<ReadonlySet<string>> {
    if (entrypoints.length === 0) return new Set()

    /*
     * Every server gets its own vendor workspace. Applications and test
     * processes can share a root, and a shared entrypoint or output directory
     * would let one startup read or overwrite another's in-flight build.
     */
    const outdir = path.join(this.#root, 'dist', 'vendor', this.#ssrScope)
    this.#vendorRoot = outdir

    try {
      const specifiers = await discoverVendorSpecifiers({
        entrypoint: entrypoints[0],
        plugins: [pluginSASS(), pluginMarkdown(), pluginBrowserImports()],
        root: this.#root,
      })
      this.#vendorBuild = await buildVendorBundle({
        nodeEnv,
        outdir,
        root: this.#root,
        specifiers,
      })
      return new Set(specifiers)
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error))
      this.#logger.error(`client vendor discovery failed: ${failure.message}`)
      if (nodeEnv === 'production') {
        throw new Error(`client vendor discovery failed: ${failure.message}`, { cause: error })
      }
      this.#vendorBuild = await buildVendorBundle({
        nodeEnv,
        outdir,
        root: this.#root,
        specifiers: [],
      }).catch(() => null)
      return new Set()
    }
  }

  /**
   * Loads the application component from the configured main module.
   * @returns The component, or null when no main was configured.
   */
  async #loadMain(): Promise<React.ComponentType<AppContext> | null> {
    if (!this.#mainPath) return null

    /*
     * A source change can land while a build is running. Never install that
     * build as current; loop until the build version still matches the latest
     * observed source version.
     */
    while (true) {
      const version = this.#mainVersion
      if (this.#mainComponent && this.#mainComponentVersion === version) {
        return this.#mainComponent
      }

      let build = this.#mainBuilds.get(version)
      if (!build) {
        build = this.#buildMain(version)
        this.#mainBuilds.set(version, build)
        void build.finally(() => {
          if (this.#mainBuilds.get(version) === build) this.#mainBuilds.delete(version)
        }).catch(() => undefined)
      }

      let component: React.ComponentType<AppContext>
      try {
        component = await build
      } catch (error) {
        this.#removeSSRVersion(version)
        if (this.#mainVersion !== version) continue
        throw error
      }

      if (this.#mainVersion !== version) {
        this.#removeSSRVersion(version)
        continue
      }

      this.#mainComponent = component
      this.#mainComponentVersion = version
      this.#cleanupSSRArtifacts(version)
      return component
    }
  }

  /**
   * Compile and import one SSR application module version.
   * @param version - The source version snapshot to compile.
   * @returns The exported application component.
   */
  async #buildMain(version: number): Promise<React.ComponentType<AppContext>> {
    if (!this.#mainPath) throw new Error('Basis: main module is not configured')
    const outdir = path.join(this.#root, '.basis', 'ssr', this.#ssrScope, String(version))
    fs.rmSync(outdir, { force: true, recursive: true })
    const result = await Bun.build({
      entrypoints: [this.#mainPath],
      external: ['basis', 'basis/*'],
      format: 'esm',
      naming: 'entry.js',
      outdir,
      packages: 'external',
      sourcemap: 'none',
      target: 'bun',
    })
    if (!result.success) {
      fs.rmSync(outdir, { force: true, recursive: true })
      const details = result.logs.map(log => log.message).join('\n')
      throw new Error(`Basis: server module build failed: ${details}`)
    }

    const module = await import(`${pathToFileURL(path.join(outdir, 'entry.js')).href}?v=${version}`) as {
      Application?: React.ComponentType<AppContext>,
      default?: React.ComponentType<AppContext>,
    }
    const component = module.Application ?? module.default
    if (typeof component !== 'function') {
      throw new Error(`Basis: main module "${this.#mainPath}" must export Application or a default component`)
    }
    return component
  }

  /**
   * Remove one version directory after its build has finished and failed or
   * been superseded.
   * @param version - The source version to remove.
   */
  #removeSSRVersion(version: number): void {
    fs.rmSync(path.join(this.#ssrScopeDir(), String(version)), { force: true, recursive: true })
  }

  /**
   * Remove obsolete version directories while preserving the active version and
   * every build still in flight.
   * @param active - The version now installed as the application component.
   */
  #cleanupSSRArtifacts(active: number): void {
    const directory = this.#ssrScopeDir()
    if (!fs.existsSync(directory)) return

    const keep = new Set<number>([active, ...this.#mainBuilds.keys()])
    for (const entry of fs.readdirSync(directory)) {
      if (!/^\d+$/.test(entry)) continue
      const version = Number(entry)
      if (keep.has(version)) continue
      fs.rmSync(path.join(directory, entry), { force: true, recursive: true })
    }
  }

  /** Remove every server-owned SSR artifact for this server instance. */
  #cleanupSSRArtifactsAll(): void {
    fs.rmSync(this.#ssrScopeDir(), { force: true, recursive: true })
  }

  /** Remove the server-owned hydration and vendor artifacts for this instance. */
  #cleanupScopedArtifacts(): void {
    fs.rmSync(path.join(this.#root, '.basis', 'hydrate', this.#ssrScope), { force: true, recursive: true })
    fs.rmSync(path.join(this.#root, 'dist', 'vendor', this.#ssrScope), { force: true, recursive: true })
  }

  /**
   * The server-owned SSR artifact directory for this server instance.
   * @returns The absolute scope directory.
   */
  #ssrScopeDir(): string {
    return path.join(this.#root, '.basis', 'ssr', this.#ssrScope)
  }

  /**
   * Watches application source so the server-rendered component is rebuilt on
   * the next request after a source change.
   */
  async #watchMain(): Promise<void> {
    if (!this.#mainPath || this.#watcher) return
    const { watch } = await import('chokidar')
    const watcher = watch(this.#root, {
      ignoreInitial: true,
      ignored: [
        /*
         * Dot entries are ignored by basename; a dotted ancestor (a checkout under
         * a hidden directory, or an app under .basis/tmp) must stay watchable.
         */
        /(^|[/\\])\.[^/\\]+$/,
        /(^|[/\\])node_modules([/\\]|$)/,
        // The server's own generated artifacts would otherwise trigger rebuild loops.
        /(^|[/\\])\.basis[/\\](?:hydrate|ssr)([/\\]|$)/,
      ],
    })
    this.#watcher = watcher
    watcher.on('all', (_event, filename) => {
      if (!/\.(?:ts|tsx|js|jsx)$/.test(filename)) return
      this.#mainVersion += 1
    })
    await new Promise<void>(resolveReady => watcher.once('ready', () => resolveReady()))
  }

  /**
   * Serve the configured or discovered favicon, when the server owns its bytes.
   * @param uri - The request URI.
   * @returns The favicon response, or `null` to fall through.
   */
  #handleFavIcon(uri: URI): Promise<Response | null> {
    if (!this.#favIcon || uri.path !== this.#favIcon.path) return Promise.resolve(null)
    return favIconResponse(this.#favIcon, uri.query)
  }

  /**
   * Serve a Basis or app icon as standalone SVG at `/icons/{Name}.svg`.
   * @param uri - The request URI.
   * @returns The icon response, or `null` when the path is not an icon.
   */
  #handleIcon(uri: URI): Response | null {
    const name = matchIconPath(uri.path)
    if (!name) return null

    const icon = resolveIcon(name, this.#icons)
    if (!icon) return Server.NotFound
    return iconResponse(icon, {}, uri.query)
  }

  /**
   * Starts the server.
   *
   * Managed deployments inject `VERSION` (the authoritative release version,
   * for example `0.6.1`) and `GIT_SHA` (the exact deployed checkout). This
   * server echoes `VERSION` on `/api/health` and embeds all three platform facts
   * into the SPA shell as client runtime context.
   *
   * Lifecycle output (startup, shutdown, build failures, HMR) is written
   * through the server's {@link Logger}, which picks up `SERVICE_NAME`,
   * `VERSION`, and `GIT_SHA` automatically.
   * @param options - The options to start the server with.
   * @param options.hmr - Enable live HMR; defaults to true outside production.
   * @param options.hostname - The interface to bind.
   * @param options.idleTimeout - HTTP idle timeout in seconds (`idleTimeout` for `Bun.serve`).
   * @param options.logger - Log sink for lifecycle output.
   * @param options.port - The port to bind.
   * @param options.signals - Whether to install process signal handlers; defaults to true.
   * @param options.publicOrigin - Trusted public origin for vendor scripts.
   * @param options.version - The release version reported by `/api/health`.
   * @param prepared - Prepared database and artifact for embedded startup.
   * @returns The server.
   */
  start = (options: ServerOptions = {}, prepared?: PreparedServerInput): this => {
    const {
      hmr,
      hostname = Bun.env.HOST ?? '127.0.0.1',
      idleTimeout,
      logger,
      port = Number(Bun.env.PORT ?? 80),
      publicOrigin = nonEmpty(Bun.env.PUBLIC_ORIGIN) ?? undefined,
      signals = true,
      version = Bun.env.VERSION ?? 'development',
    } = options
    if (prepared) this.#assertPreparedArtifact(prepared.artifact)
    this.#executionEnabled = prepared?.execution ?? false
    assertBasisServerCompatible()
    this.#databaseStartupRun = Promise.resolve()
    this.#lifecycleStartupRun = null
    this.#lifecycleShutdownRun = null
    this.#stopping = false
    this.#initialInstallation = false
    if (logger) this.#logger = logger
    this.#publicOrigin = publicOrigin ?? null
    this.#version = version
    if (!this.#assets) {
      const assets = path.join(this.#root, 'assets')
      if (fs.existsSync(assets)) this.#assets = assets
    }

    const servingHmr = hmr ?? process.env.NODE_ENV !== 'production'
    /*
     * Live HMR and the React runtime are related but not identical: an explicit
     * preview can enable Bun HMR while still serving production React, and a
     * caller can disable HMR outside `NODE_ENV=production` without inheriting
     * the development React transform.
     */
    const productionRuntime = !servingHmr || process.env.NODE_ENV === 'production'
    setServingMode(productionRuntime ? 'production' : 'development')
    this.#vendorBuild = null
    this.#vendorRoot = null
    this.#vendorScripts = this.#mainPath ? ['/assets/vendor/vendor.js'] : []
    /*
     * The server owns a unique shell directory and hydration entry. Test
     * processes and multiple applications commonly share one root; writing a
     * shared hydrate entry would race its reads during Bun's HTML build.
     */
    const directory = devShellDirectory(JSON.stringify([
      this.#root,
      this.#title,
      this.#mainPath,
      this.#vendorScripts,
      this.#ssrScope,
    ]))
    const entrypoints: string[] = []
    if (this.#mainPath) {
      entrypoints.push(writeHydrationEntry({
        directory: path.join(this.#root, '.basis', 'hydrate', this.#ssrScope),
        mainPath: this.#mainPath,
        monitorRelease: !servingHmr,
      }))
    }
    const vendorReady = entrypoints.length > 0
      ? this.#prepareVendor(entrypoints, productionRuntime ? 'production' : 'development')
      : Promise.resolve(new Set<string>())
    setVendorSpecifiers(vendorReady)

    this.#favIcon = resolveFavIcon(
      this.#favIconInput,
      this.#favIconOptions,
      process.cwd(),
      this.#root,
      this.#assets ? [this.#assets] : [],
    )

    if (prepared) {
      this.#database = prepared.database
      this.#schemaExpectation = prepared.artifact
    } else {
      let databaseOptions: ManagedDatabaseOptions = this.#databaseOptions ?? {}
      if (this.#graph) {
        databaseOptions = {
          ...databaseOptions,
          authorization: true,
          entities: this.#graph.definitions,
          schema: this.#graph.schema,
        }
      }
      if (this.#databaseOptions || this.#graph) {
        this.#database = createDatabase(databaseOptions)
      }
    }
    if (this.#graph) {
      this.#authorization = new Authorization({
        database: this.#database,
        graph: this.#graph,
      })
    }
    const databaseReady = this.#databaseReady(prepared !== undefined)
    this.#databaseStartupRun = databaseReady

    const shell = writeDevShell({ directory, entrypoints, title: this.#title })
    const routes = {
      [DEV_SHELL_ROUTE]: import.meta.require(shell),
    } as Bun.Serve.Routes<SocketData, string>

    this.#readyError = null
    this.#status = 'starting'
    const watcherReady = servingHmr ? this.#watchMain() : Promise.resolve()

    this.#server = Bun.serve({
      development: servingHmr ? { hmr: true } : false,
      fetch: this.handle,
      hostname,
      ...(idleTimeout === undefined ? {} : { idleTimeout }),
      port,
      ...(routes === undefined ? {} : { routes }),
      websocket: {
        close: (ws, code, reason) => {
          this.#sockets.get(ws.data.route)?.close?.(this.#socketFor(ws), code, reason)
        },
        message: (ws, message) => {
          this.#sockets.get(ws.data.route)?.message?.(this.#socketFor(ws), message)
        },
        open: ws => {
          const socket = createSocket(ws)
          ws.data.socket = socket
          this.#sockets.get(ws.data.route)?.open?.(socket)
        },
      },
    } as Bun.Serve.Options<SocketData>)

    if (signals) {
      process.on('SIGINT', this.#handleSignal)
      process.on('SIGTERM', this.#handleSignal)
    }

    // The Bun dev shell builds lazily; prove one build before reporting healthy.
    this.#warmShell(databaseReady, watcherReady, vendorReady)

    this.#logger.info(`listening http://${this.#server.hostname}:${this.#server.port}`)

    return this
  }

  /**
   * Stops accepting new work, runs registered shutdown contributions, and
   * disposes the server-owned database pool.
   *
   * The HTTP server and watcher stop synchronously so new requests are not
   * accepted. Lifecycle shutdown handlers then run before the database pool is
   * closed. Pool teardown is asynchronous; {@link shutdown} waits for the whole
   * sequence. This method keeps its synchronous contract for existing callers.
   * @returns The server.
   */
  stop = (): this => {
    this.#stopping = true
    const stoppingJobs = Promise.all([...this.#schedules.values()].map(job => job?.stop()))
    process.off('SIGINT', this.#handleSignal)
    process.off('SIGTERM', this.#handleSignal)

    this.#logger.info('stopping')

    void this.#watcher?.close()
    this.#watcher = null

    this.#server?.stop()
    this.#server = null
    setServingMode(null)
    setVendorSpecifiers(null)
    this.#vendorBuild = null
    this.#vendorRoot = null

    if (!this.#closing) {
      const closing = (async () => {
        await this.#databaseStartupRun.catch(() => undefined)
        await this.#lifecycleStartupRun?.catch(() => undefined)
        await stoppingJobs
        await this.#runLifecycleShutdown()
        await this.#database.close()
        await this.#releaseInstallationOwnership()
      })()
      void closing.catch((error: unknown) => {
        const failure = error instanceof Error ? error : new Error(String(error))
        this.#logger.error(`database close failed: ${failure.message}`)
      })
      this.#closing = closing
    }

    return this
  }

  /**
   * Stops the server and waits for asynchronous teardown, including lifecycle
   * shutdown contributions and the server-owned database pool.
   * @returns A promise that settles when teardown finishes.
   */
  async shutdown(): Promise<void> {
    this.stop()
    await this.#closing
    await Promise.allSettled([...this.#mainBuilds.values()])
    this.#cleanupSSRArtifactsAll()
    this.#cleanupScopedArtifacts()
  }

  /**
   * Shares the identity capability the server uses to verify requests.
   *
   * Once set, every UI request is verified through the capability and the
   * resulting user id (or `null`) is embedded as `runtime.identity`, so a
   * consumer's frontend reads the signed-in identity from its standard runtime
   * context without a fetch of its own.
   * @param identity - The shared identity capability.
   * @returns The server.
   */
  identity(identity: Identity): this {
    this.#identity = identity
    return this
  }

  /**
   * Mounts a provider-agnostic OAuth sign-in flow.
   *
   * Registers `/api/oauth/login`, `/api/oauth/callback`, `/api/oauth/complete`,
   * and `/api/oauth/logout`, and wires the flow's session capability into the
   * server so the signed-in identity is embedded into the SPA runtime context
   * automatically.
   * @param options - Provider seams, the session capability, and policy.
   * @returns The server.
   */
  oauth(options: ServerOAuthOptions): this {
    const provider = options.session.provider
    const resolve = options.identity
    const flow = new OAuth({
      ...options,
      identity: async accessToken => {
        const resolved = await resolve(accessToken)
        if (resolved === null) return resolved
        const onEnrolled = typeof resolved === 'string' ? undefined : resolved.onEnrolled
        if (!this.#authorization) {
          if (onEnrolled !== undefined) {
            throw new Error('Server OAuth onEnrolled requires canonical Graph authorization')
          }
          return resolved
        }
        const subject = typeof resolved === 'string' ? resolved : resolved.subject
        const profile: { displayName?: string, email?: string } = {}
        if (typeof resolved !== 'string') {
          if (resolved.displayName !== undefined) profile.displayName = resolved.displayName
          if (resolved.email !== undefined) profile.email = resolved.email
        }
        const enrolled = await this.#authorization.enrollIdentity(provider, subject, profile)
        if (enrolled === null || onEnrolled === undefined) return enrolled
        await runAsRequestActor({ id: enrolled }, async () => {
          await onEnrolled({ db: databaseOperations(this.#database), id: enrolled })
        })
        return enrolled
      },
    })
    this.identity(options.session)
    this.#api([HttpVerb.Get], 'oauth/login', (_params, { request }) => flow.login(request), false)
    this.#api([HttpVerb.Get], 'oauth/callback', (_params, { request }) => flow.callback(request), false)
    this.#api([HttpVerb.Get], 'oauth/complete', (_params, { request }) => flow.completion(request), false)
    this.#api([HttpVerb.Get], 'oauth/logout', (_params, { request }) => flow.logout(request), false)
    return this
  }

  /**
   * Configures the canonical application graph and PostgreSQL RLS capability.
   *
   * The graph owns roles and permissions; loading it never mutates PostgreSQL.
   * The database is placed in restricted application-role mode. Bootstrap is
   * explicit through {@link Authorization.bootstrap}; OAuth login never grants
   * administration.
   * @param graph - The application graph.
   * @returns The server.
   */
  graph(graph: Graph): this {
    this.#graph = graph
    return this
  }

  /**
   * Requires the deployed schema to match an approved migration artifact.
   *
   * Readiness runs through the trusted administrative connection at startup and
   * fails closed without applying any migration. {@link DDL.readiness} performs
   * the check; this method only wires it into startup/health.
   * @param artifact - Approved immutable migration artifact.
   * @returns The server.
   */
  migration(artifact: MigrationArtifact): this {
    this.#schemaExpectation = artifact
    return this
  }

  /**
   * Configures the server-owned PostgreSQL capability.
   *
   * The server reconciles its application-scoped managed PostgreSQL service on
   * `start`, discovers its Docker-allocated loopback port, and connects the
   * pool before reporting healthy. The server owns the pool lifecycle; the
   * managed database service outlives it.
   * @param options - Optional image selection for the managed service.
   * @returns The server.
   */
  database(options: DatabaseOptions = {}): this {
    const unsupported = ['adminUrl', 'appRole', 'authorization', 'entities', 'url']
      .filter(key => key in options)
    if (unsupported.length > 0) {
      throw new Error(
        `Server: unsupported database option(s): ${unsupported.join(', ')}. ` +
        'Basis owns its managed PostgreSQL instance; provide the application model through Graph.',
      )
    }
    this.#databaseOptions = options
    return this
  }

  /**
   * Sets the main entrypoint for the server.
   * @param filePath - The path to the entrypoint.
   * @returns The server.
   */
  main(filePath: string): this {
    const absolute = path.isAbsolute(filePath)
      ? filePath
      : path.join(this.#root, filePath)
    this.#checkPath(absolute)

    this.#mainPath = absolute
    this.#mainComponent = null
    return this
  }

  /**
   * Sets the root directory for the server.
   * @param absolutePath - The absolute path to the root directory.
   * @returns The server.
   */
  root(absolutePath: string): this {
    this.#checkPath(absolutePath)
    this.#root = absolutePath
    return this
  }

  /**
   * Sets the SPA document title.
   * @param title - The document title.
   * @returns The server.
   */
  title(title: string): this {
    this.#title = title
    return this
  }

  #checkPath(absolutePath: string): void {
    if (!fs.existsSync(absolutePath)) {
      throw new Error(`Path "${absolutePath}" does not exist`)
    }
  }

  /**
   * Adds an API route to the server.
   * @param verbs - The HTTP methods to handle.
   * @param template - The template URI to handle.
   * @param handler - The handler for the API route.
   * @returns The server.
   */
  api<Params extends object = object>(
    verbs: HttpVerb[],
    template: string,
    handler: (params: Params, context: RouteContext<AppContext>) => Response | Promise<Response>,
  ): this {
    return this.#api(verbs, template, handler)
  }

  /**
   * Mounts a controller class and its declared resource subtree.
   *
   * The class's decorated relative methods and its static `routes` hook compose
   * into the same `/api` route table as {@link Server.api}. Basis registers one
   * route per fully qualified template, constructs a fresh controller for each
   * request with the resolved request context and all matched params, and
   * dispatches to the declared method.
   * @param template - The template URI to mount.
   * @param controller - The controller class to mount.
   * @returns The server.
   */
  controller<Params extends object = object>(
    template: string,
    controller: ControllerClass<AppContext, Params>,
  ): this {
    const routes = new Map<string, ComposedRoute<AppContext>>()

    mountController({
      decoratedTemplates: new Set(),
      explicitTemplates: new Set(),
      path: '',
      routes,
      stack: [],
    }, template, controller)

    for (const [route, { handler, verbs }] of sortComposedRoutes(routes)) {
      this.#api(verbs, route, handler)
    }

    return this
  }

  /**
   * Registers an API route with explicit context requirements.
   * @param verbs - The HTTP methods to handle.
   * @param template - The template URI to handle.
   * @param handler - The handler for the API route.
   * @param requiresContext - Whether the route needs the application context.
   * @returns The server.
   */
  #api<Params extends object = object>(
    verbs: HttpVerb[],
    template: string,
    handler: (params: Params, context: RouteContext<AppContext>) => Response | Promise<Response>,
    requiresContext = true,
  ): this {
    this.#apis.set(template, { handler, requiresContext, verbs: new Set(verbs) })
    return this
  }

  /**
   * Adds a GET-only Server-Sent Events route.
   *
   * The handler receives a bounded {@link SseChannel}; it may return a disposer
   * that runs when the client disconnects.
   * @param template - The template URI to handle.
   * @param handler - The SSE handler.
   * @returns The server.
   */
  sse<Params extends object = object>(template: string, handler: SseHandler<Params>): this {
    this.#sse.set(template, handler)
    return this
  }

  /**
   * Adds a first-class WebSocket route.
   * @param template - The path template to upgrade, for example `hmr` or `/room/:id`.
   * @param handlers - Lifecycle handlers for connected clients.
   * @returns The server.
   */
  socket(template: string, handlers: SocketHandlers): this {
    this.#sockets.set(template, handlers)
    return this
  }

  /**
   * Serves an allow-listed folder under a URL prefix.
   *
   * The server owns traversal protection, allow-list enforcement, content type,
   * and missing-file handling, so a consumer can expose a directory (for
   * example legacy vendor assets) without a bespoke route.
   * @param prefix - URL prefix to mount, for example `/vendor`.
   * @param folder - Folder to serve, absolute or relative to the server root.
   * @param options - Optional allow-list of top-level entries beneath the mount.
   * @param options.allow - Top-level files/folders permitted; all when omitted.
   * @returns The server.
   */
  mount(prefix: string, folder: string, options: { allow?: readonly string[] } = {}): this {
    const absolute = path.isAbsolute(folder) ? folder : path.join(this.#root, folder)
    if (!fs.existsSync(absolute)) {
      throw new Error(`Mount folder "${absolute}" does not exist`)
    }

    this.#mounts.push({
      allow: options.allow ?? null,
      folder: absolute,
      prefix: normalizeMountPrefix(prefix),
    })
    return this
  }

  /**
   * Sets the assets folder for the server.
   * @param folder - The folder to set as the assets folder.
   * @returns The server.
   */
  assets(folder: string): this {
    const absolute = path.isAbsolute(folder) ? folder : path.join(this.#root, folder)
    if (!fs.existsSync(absolute)) {
      throw new Error(`Assets folder "${absolute}" does not exist`)
    }

    this.#assets = absolute
    return this
  }

  /**
   * Configures the favicon the server serves at the standard
   * `/assets/favicon` URL.
   *
   * Accepts a path, a file/blob, or a class extending `IconBase`, and sets what
   * that URL returns. A path or file is served verbatim; an icon is rendered as
   * SVG with the given options (and any request query) applied. When no favicon
   * is configured, the server discovers a `favicon.<ext>` in the working
   * directory, the app root, and any assets mount, defaulting to the Basis mark.
   * @param input - The favicon path, file, or icon.
   * @param options - Icon options (`color`, `filled`, `size`, …), for an icon.
   * @returns The server.
   */
  favicon(input: FavIconInput, options: IconOptions = {}): this {
    this.#favIconInput = input
    this.#favIconOptions = options
    return this
  }

  /**
   * Registers app icons for the `/icons/{Name}.svg` route.
   *
   * Registered icons take precedence over Basis's icon set.
   * @param icons - Icon classes, keyed by the name used in the URL.
   * @returns The server.
   */
  icons(icons: IconRegistry): this {
    Object.assign(this.#icons, icons)
    return this
  }

  /**
   * The loopback URL of the generated development shell. Development always
   * binds a locally reachable interface, so the proxy targets loopback.
   * @returns The URL the server proxies UI requests to.
   */
  #devShellURL(): string {
    return `http://127.0.0.1:${this.#server?.port ?? 0}${DEV_SHELL_ROUTE}`
  }

  /**
   * Tracks the combined startup readiness of the build and database.
   * @param readiness - The pending startup work.
   * @returns The tracked readiness promise.
   */
  #trackReady(readiness: Promise<void>): Promise<void> {
    const tracked = readiness
      .then(() => {
        if (this.#stopping) throw new Error('Basis: startup interrupted by shutdown')
        this.#readyError = null
        this.#status = 'ok'
        if (!this.#executionEnabled) this.#startSchedules()
      })
      .catch((error: unknown) => {
        const failure = this.#stopping
          ? new Error('Basis: startup interrupted by shutdown')
          : error instanceof Error ? error : new Error(String(error))
        this.#readyError = failure
        this.#status = 'error'
        this.#logger.error(`startup failed: ${failure.message}`)
        throw failure
      })
    // Avoid an unhandled rejection when a caller never awaits `ready()`.
    void tracked.catch(() => undefined)
    return tracked
  }

  /** Start jobs after readiness, keeping background work outside request and E2E scopes. */
  #startSchedules(): void {
    const service = this.#installationLease
      ? new ManagedPostgresService({ installation: this.#installationLease.installation })
      : undefined
    if (service && !this.#schedules.has('database-backup')) {
      this.#schedules.set('database-backup', new Schedule('database-backup', '0 2 * * *', async ({ backup }) => {
        await backup()
      }, { catchUp: ScheduleCatchUp.Latest, startup: ScheduleStartup.FirstInstallation }))
    }
    if (!this.#schedules.size) return
    const directory = directories('schedules', service?.installation ?? this.#root)
    const context = {
      backup: async () => {
        if (!service) throw new Error('Basis: a managed database is required for backups')
        return ManagedPostgresOperations.scheduledBackup(service, this.#schemaExpectation ?? undefined)
      },
      db: this.#database,
      logger: this.#logger,
    }
    for (const job of this.#schedules.values()) job?.start(context, directory, this.#initialInstallation)
  }

  /**
   * Build the development shell once so `/api/health` reflects a real build.
   *
   * Development compiles lazily on the first request, so `ready()` and
   * `/api/health` stay `starting` until one build has actually succeeded. A failed
   * build reports `error` rather than a healthy process.
   * @param databaseReady - The pending database startup.
   * @param watcherReady - Resolves when the SSR source watcher is ready.
   * @param vendorReady - Resolves when the client vendor bundle is built.
   */
  #warmShell(
    databaseReady: Promise<void>,
    watcherReady: Promise<void>,
    vendorReady: Promise<ReadonlySet<string>>,
  ): void {
    const buildReady = vendorReady.then(() => Bun.fetch(this.#devShellURL())).then(async response => {
      if (response.ok) return
      const detail = (await response.text()).trim()
      throw new Error(
        `development build failed (${response.status})${detail ? `: ${detail.slice(0, 1_000)}` : ''}`,
      )
    })
    const ssrReady = this.#mainPath ? this.#loadMain().then(() => undefined) : Promise.resolve()
    const infrastructureReady = Promise.all([
      buildReady,
      databaseReady,
      watcherReady,
      ssrReady,
      vendorReady,
    ]).then(() => undefined)
    const startupReady = infrastructureReady.then(() => {
      const startup = this.#runLifecycleStartup()
      this.#lifecycleStartupRun = startup
      return startup
    })
    this.#ready = this.#trackReady(startupReady)
  }

  /**
   * Run ordered startup contributions after infrastructure is ready.
   * @returns A promise that settles after every startup handler completes.
   */
  async #runLifecycleStartup(): Promise<void> {
    if (this.#stopping) throw new Error('Basis: startup interrupted by shutdown')
    const context: LifecycleContext = { db: this.#database, logger: this.#logger }
    for (const handler of this.#lifecycleStartup) {
      await handler(context)
      if (this.#stopping) throw new Error('Basis: startup interrupted by shutdown')
    }
  }

  /**
   * Run ordered shutdown contributions before the database is disposed.
   * @returns A promise that settles after every shutdown handler completes.
   */
  #runLifecycleShutdown(): Promise<void> {
    if (!this.#lifecycleShutdownRun) {
      this.#lifecycleShutdownRun = (async () => {
        const context: LifecycleContext = { db: this.#database, logger: this.#logger }
        for (const handler of this.#lifecycleShutdown) {
          try {
            await handler(context)
          } catch (error) {
            const failure = error instanceof Error ? error : new Error(String(error))
            this.#logger.error(`shutdown handler failed: ${failure.message}`)
          }
        }
      })()
    }
    return this.#lifecycleShutdownRun
  }

  /**
   * Prove one reviewed artifact matches the configured Graph and migration.
   * @param artifact - Reviewed migration artifact.
   */
  #assertPreparedArtifact(artifact: MigrationArtifact): void {
    if (!this.#graph) {
      throw new Error(
        'Server: a prepared database input requires the application Graph configured on the server',
      )
    }
    this.#assertArtifactMatchesGraph(artifact)
    if (
      this.#schemaExpectation !== null
      && this.#schemaExpectation.checksum !== artifact.checksum
    ) {
      throw new Error('Server: the prepared migration artifact conflicts with the configured migration')
    }
  }

  /**
   * Prove one reviewed artifact matches the configured Graph when one exists.
   * @param artifact - Reviewed migration artifact.
   */
  #assertArtifactMatchesGraph(artifact: MigrationArtifact): void {
    if (!this.#graph) return
    const expected = physicalHash(
      this.#graph.physicalSchema(artifact.appRole, artifact.superuser),
    )
    if (expected !== artifact.targetHash) {
      throw new Error(
        'Server: the prepared migration artifact does not match the configured application Graph',
      )
    }
  }

  /**
   * Release, connect, and verify the database before application readiness.
   * @param prepared - Whether the caller supplied an already prepared database.
   * @returns A promise that resolves when the database path is ready.
   */
  #databaseReady(prepared: boolean): Promise<void> {
    if (this.#database instanceof NullDatabase) {
      if (this.#schemaExpectation) {
        return Promise.reject(new Error('Schema readiness requires a database'))
      }
      return Promise.resolve()
    }
    return (async () => {
      try {
        if (!prepared && this.#graph) await this.#releaseDatabase()
        else if (!prepared) {
          const service = new ManagedPostgresService()
          this.#installationLease = await InstallationLease.acquire(service.installation)
          this.#initialInstallation = !await service.volumeExists()
        }
        if (this.#stopping) throw new Error('Basis: startup interrupted by shutdown')
        await this.#database.connect()
        if (!this.#schemaExpectation) {
          if (this.#graph) {
            throw new Error('Graph-backed startup did not resolve a reviewed database release')
          }
          return
        }
        this.#assertArtifactMatchesGraph(this.#schemaExpectation)
        await this.#verifySchemaReadiness(this.#schemaExpectation)
      } catch (error) {
        await this.#database.close().catch((closeError: unknown) => {
          const failure = closeError instanceof Error ? closeError : new Error(String(closeError))
          this.#logger.error(`database close after failed startup failed: ${failure.message}`)
        })
        await this.#releaseInstallationOwnership()
        throw error
      }
    })()
  }

  /**
   * Resolve the app-root reviewed release and run it through the canonical
   * release coordinator before the application pool connects.
   */
  async #releaseDatabase(): Promise<void> {
    const graph = this.#graph
    if (graph === null) return
    const model = await loadApplicationModel(this.#root, { graph })
    if (
      this.#schemaExpectation !== null
      && this.#schemaExpectation.checksum !== model.artifact.checksum
    ) {
      throw new Error(
        'Server: the configured migration artifact conflicts with the reviewed application release',
      )
    }
    const installation = nonEmpty(Bun.env.BASIS_MANAGED_DATABASE_INSTALL)
    const image = this.#databaseOptions?.image
    const release = new DatabaseRelease({
      graph,
      migrations: model.migrations,
      ...(image === undefined ? {} : { image }),
      ...(installation === null ? {} : { installation }),
    })
    const ownership = await release.acquireOwnership()
    this.#installationLease = ownership
    const result = await release.applyOwned(ownership)
    this.#initialInstallation = result.changed && !result.backup
    this.#schemaExpectation = model.artifact
    for (const warning of result.warnings) {
      this.#logger.warn(`database release cleanup (${warning.resource}): ${warning.message}`)
    }
    this.#logger.info(result.changed
      ? `database release applied: ${result.applied.join(', ')}`
      : 'database release is current')
  }

  /**
   * Release this process's managed-installation ownership.
   */
  async #releaseInstallationOwnership(): Promise<void> {
    const lease = this.#installationLease
    this.#installationLease = null
    if (lease === null) return
    try {
      await lease.release()
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error))
      this.#logger.error(`database installation ownership release failed: ${failure.message}`)
    }
  }

  /**
   * Verify the live schema against one reviewed artifact through the trusted
   * administrative connection.
   * @param artifact - Approved immutable migration artifact.
   */
  async #verifySchemaReadiness(artifact: MigrationArtifact): Promise<void> {
    const admin = await openAdmin(this.#database)
    try {
      const result = await DDL.readiness(admin.sql, artifact)
      if (!result.ready) {
        throw new Error(`Schema readiness failed: ${result.discrepancies.join('; ')}`)
      }
    } finally {
      await admin.close()
    }
  }

  /**
   * Builds the health response for the current readiness state.
   * @returns The health response.
   */
  #health(): Response {
    return health({
      error: this.#readyError?.message,
      status: this.#status,
      version: this.#version,
    })
  }

  /**
   * Keep a long-lived SSE response alive past the HTTP idle timeout.
   *
   * Overridable so a host (or a test) can observe or adjust the transport
   * contract; the default disables the idle timeout for this request only.
   * @param request - The SSE request whose stream should not idle out.
   */
  protected keepSseStreamAlive(request: Request): void {
    this.#server?.timeout(request, 0)
  }

  /**
   * Dispatch one already-associated request across both modes.
   * @param request - The incoming request.
   * @returns The response, or `undefined` when a WebSocket upgrade is handled.
   */
  #dispatch = async (request: Request): Promise<Response | undefined> => {
    // Every WebSocket upgrade is dispatched to a registered socket route.
    if (request.headers.get('upgrade') === 'websocket') {
      if (this.#executionEnabled) {
        return new Response(
          'Basis: WebSocket execution is not supported in transactional E2E',
          { status: 501 },
        )
      }
      const uri = parseURI(request.url)
      const match = matchRoute(uri.path, this.#sockets, undefined, normalizeSocketTemplate)
      if (match === null) {
        return new Response('WebSocket route not found', { status: 404 })
      }
      const upgraded = this.#server?.upgrade(request, {
        data: { params: match.params, route: match.template, socket: null },
      })
      if (!upgraded) {
        return new Response('WebSocket upgrade failed', { status: 400 })
      }
      return undefined // Bun handles the upgrade
    }

    const uri = parseURI(request.url)

    const sse = await this.handleSse(uri, request)
    if (sse) {
      /*
       * An SSE stream may be quiet for a long time between events. Bun's HTTP
       * idle timeout would otherwise close it and `EventSource` would
       * reconnect, so opt this request out of the timeout. This is scoped to
       * the SSE request and leaves the global timeout untouched.
       */
      if (sse.headers.get('content-type')?.includes('text/event-stream')) {
        this.keepSseStreamAlive(request)
      }
      return sse
    }

    const api = await this.handleAPI(uri, request)
    if (api) return api

    const mounted = await this.handleMount(uri)
    if (mounted) return mounted

    const favicon = await this.#handleFavIcon(uri)
    if (favicon) return favicon

    const icon = this.#handleIcon(uri)
    if (icon) return icon

    switch (uri.type) {
      case 'api': return Server.BadRequest
      case 'assets': return this.handleAsset(uri, request)
      default: return this.handleUI(request)
    }
  }

  /**
   * Handle one incoming request, enforcing the prepared transactional association.
   * @param request - The incoming request.
   * @returns The response, or `undefined` when a WebSocket upgrade is handled.
   */
  handle = async (request: Request): Promise<Response | undefined> => {
    if (!this.#executionEnabled) return await this.#dispatch(request)

    const token = request.headers.get(EXECUTION_HEADER)
    if (!token) {
      return new Response(
        'Basis: transactional E2E request is missing its execution association',
        { status: 409 },
      )
    }
    try {
      return await runWithExecution(token, this.#database, () => this.#dispatch(request))
    } catch (error) {
      if (error instanceof ExecutionAssociationError) {
        return new Response(`Basis: ${error.message}`, { status: 409 })
      }
      this.#logger.error(
        error instanceof Error ? error.stack ?? error.message : String(error),
      )
      return new Response('Internal Server Error', { status: 500 })
    }
  }

  /**
   * Resolve the socket view for a connection, reusing the one built on open.
   * @param ws - The raw Bun socket.
   * @returns The Basis socket view.
   */
  #socketFor(ws: ServerWebSocket<SocketData>): Socket {
    return ws.data.socket ?? createSocket(ws)
  }

  /** Handles process shutdown signals by stopping, closing the pool, and exiting cleanly. */
  #handleSignal = (): void => {
    void this.shutdown().finally(() => process.exit(0))
  }

}

/**
 * Match a template once in registration order, retaining the original route key.
 * @param pathname - Path in the selected namespace.
 * @param routes - Registered handlers.
 * @param accepts - Optional method filter.
 * @param normalize - Optional socket template normalization.
 * @returns First matching route and its parameters.
 */
function matchRoute<T>(
  pathname: string,
  routes: Map<string, T>,
  accepts?: (handler: T) => boolean,
  normalize?: (route: string) => string,
) {
  if (!pathname) return null
  for (const [template, route] of routes) {
    if (accepts && !accepts(route)) continue
    const params = parseTemplateURI(pathname, normalize ? normalize(template) : template)
    if (params) return { params, route, template }
  }
  return null
}

/**
 * Serialize a request context for embedding in the SPA shell.
 * @param value - The context value.
 * @returns Escaped JSON.
 */
function serializeBootstrap(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

/**
 * Validate the required context result wrapper.
 * @param value - Loader return value.
 * @returns Whether the value is a context result.
 */
function isContextResult<AppContext extends object>(
  value: unknown,
): value is ContextResult<AppContext> {
  return typeof value === 'object' && value !== null && 'context' in value
}

/**
 * Normalize an optional environment value.
 * @param value - Raw environment value.
 * @returns The trimmed value, or `null` when effectively unset.
 */
function nonEmpty(value: string | undefined): string | null {
  if (value === undefined) return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

/**
 * Normalize one lifecycle boundary's callback or callback list.
 * @param handlers - The registered callback or callbacks.
 * @returns The ordered handlers.
 */
function lifecycleHandlers(
  handlers: LifecycleHandler | readonly LifecycleHandler[] | undefined,
): LifecycleHandler[] {
  if (handlers === undefined) return []
  return typeof handlers === 'function' ? [handlers] : [...handlers]
}
