import { SQL as BunSQL } from 'bun'
import { dlopen, FFIType } from 'bun:ffi'
import { randomUUID } from 'node:crypto'
import type { FileHandle } from 'node:fs/promises'
import { access, open, readFile, rm } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import type { Directory } from '../../utilities'
import { checksum, deepEquals, directories } from '../../utilities'
import { canonicalDataDigest } from './CanonicalData'
import { MANAGED_APP_ROLE, ManagedPostgresService } from './ManagedPostgresService'
import type { PostgresBackup, PostgresCleanupWarning, PostgresVerification } from './PostgresOperations'
import { ManagedPostgresOperations } from './PostgresOperations'
import type { MigrationArtifact, PhysicalModel } from './Schema'
import { DDL, MigrationError, physicalHash, verifyMigrationArtifact } from './Schema'

/** The checked-in release manifest filename. */
const MANIFEST = 'manifest.json'
/** Shared final physical schema for compact releases. */
const SNAPSHOT = 'latest.json'
/** The release lock filename inside `.basis/database`. */
const LOCK = 'release.lock'

/** The checked-in migration release manifest. */
export interface MigrationManifest {
  /** Ordered migration filenames belonging to this application release. */
  readonly migrations: readonly string[],
  /** Application release version. */
  readonly version: string,
}

/** One loaded, checksum-validated migration release. */
export interface LoadedRelease {
  /** Manifest metadata. */
  readonly manifest: MigrationManifest,
  /** Ordered reviewed artifacts. */
  readonly migrations: readonly MigrationArtifact[],
}

/** One migration row read from the candidate ledger. */
interface LedgerRow {
  /** Applied artifact checksum. */
  readonly checksum: string,
  /** Ledger status. */
  readonly status: string,
  /** Applied artifact version. */
  readonly version: string,
}

/**
 * Match an applied revision, including a full artifact explicitly compacted after deployment.
 * @param sql - The owner connection for checking a converted legacy row.
 * @param row - The ledger entry in deployment order.
 * @param artifact - The reviewed migration at the same position.
 * @returns Whether the stored instructions and identity match.
 */
async function matchesLedger(sql: BunSQL, row: LedgerRow, artifact?: MigrationArtifact): Promise<boolean> {
  if (!artifact || row.status !== 'applied' || row.version !== artifact.version) return false
  if (row.checksum === artifact.checksum) return true
  if (!artifact.catalogHash || row.checksum !== artifact.legacyChecksum) return false
  const original = { ...artifact, checksum: row.checksum }
  delete original.catalogHash
  delete original.legacyChecksum
  delete original.expected
  // Older Bun SQL bindings could store JSON as a JSONB string. Extract either representation.
  const [stored] = await sql<{ instructions: unknown }[]>`
    SELECT (artifact #>> '{}')::JSONB - 'expected' AS instructions
    FROM basis.schema_migration
    WHERE checksum = ${row.checksum}
  `
  return deepEquals(stored?.instructions, JSON.parse(JSON.stringify(original)))
}

/** The current release plan. */
export interface ReleasePlan {
  /** Artifacts already applied to the live database. */
  readonly applied: readonly MigrationArtifact[],
  /** Artifacts waiting for a release. */
  readonly pending: readonly MigrationArtifact[],
  /** Target complete physical hash. */
  readonly targetHash: string,
  /** Whether the live database already matches the requested release. */
  readonly upToDate: boolean,
  /** Application release version. */
  readonly version: string,
}

/** One completed release. */
export interface ReleaseResult {
  /** Migration versions applied by this release, empty for a no-op release. */
  readonly applied: readonly string[],
  /** Automatic pre-release recovery point, when the database had a baseline. */
  readonly backup?: PostgresBackup,
  /** Whether the live database changed. */
  readonly changed: boolean,
  /** Post-commit cleanup warnings. */
  readonly warnings: readonly PostgresCleanupWarning[],
}

/** Stable machine codes for release outcomes. */
export type ReleaseErrorCode =
  | 'MIGRATION_FAILED'
  | 'RELEASE_BACKUP_FAILED'
  | 'RELEASE_CUTOVER_FAILED'
  | 'RELEASE_INVALID'
  | 'RELEASE_LOCKED'
  | 'RELEASE_PLAN_FAILED'
  | 'RELEASE_STATE_INVALID'
  | 'RELEASE_TRANSIENT'
  | 'RELEASE_VERIFICATION_FAILED'

/** Durable, controller-readable failure classification for one release version. */
export interface ReleaseFailure {
  /** Recovery point captured before the failed attempt, when available. */
  readonly backup?: PostgresBackup,
  /** Stable identity of the exact candidate release. */
  readonly candidateId: string,
  /** Stable machine code. */
  readonly code: ReleaseErrorCode,
  /** Human-readable diagnostic. */
  readonly message: string,
  /** Failure timestamp. */
  readonly occurredAt: string,
  /** Cutover phase that failed. */
  readonly phase: string,
  /** Whether a later retry may reasonably succeed. */
  readonly retryable: boolean,
  /** Approved target physical hash. */
  readonly targetHash: string,
  /** Application release version. */
  readonly version: string,
}

/** Internal failure that is confidently deterministic for the candidate. */
class ReleaseDeterministicError extends Error {
  /**
   * Build a deterministic release failure.
   * @param message - Diagnostic.
   * @param cause - Original failure.
   */
  constructor(message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause })
    this.name = 'ReleaseDeterministicError'
  }
}

/** Confident cause classification used before persisting quarantine evidence. */
type FailureDisposition = 'deterministic' | 'transient' | 'unknown'

/** Host/network codes that are safe to retry. */
const TRANSIENT_CODES = new Set([
  'EAGAIN',
  'ERR_POSTGRES_BROKEN_PIPE',
  'ERR_POSTGRES_CONNECTION_CLOSED',
  'ERR_POSTGRES_CONNECTION_REFUSED',
  'ERR_POSTGRES_CONNECTION_TIMEOUT',
  'ERR_POSTGRES_SOCKET',
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'EMFILE',
  'ENETUNREACH',
  'ENFILE',
  'ENOMEM',
  'ENOTFOUND',
  'EPIPE',
  'ETIMEDOUT',
  'EAI_AGAIN',
])

/** PostgreSQL SQLSTATE classes that indicate transient service conditions. */
const TRANSIENT_SQL_CLASSES = new Set(['08', '40', '53', '54', '57', '58'])

/** PostgreSQL SQLSTATE classes that indicate reviewed SQL/schema incompatibility. */
const DETERMINISTIC_SQL_CLASSES = new Set(['0A', '23', '28', '2B', '3D', '3F', '42'])

/**
 * Build the complete cause chain for an error-like value.
 * @param error - Original failure.
 * @returns Error chain, outermost first.
 */
function errorChain(error: unknown): readonly unknown[] {
  const chain: unknown[] = []
  const queue: unknown[] = [error]
  const seen = new Set<unknown>()
  while (queue.length > 0) {
    const value = queue.shift()
    if (value === null || typeof value !== 'object' || seen.has(value)) continue
    seen.add(value)
    chain.push(value)
    const record = value as { cause?: unknown, errors?: unknown }
    if (record.cause !== undefined) queue.push(record.cause)
    if (Array.isArray(record.errors)) queue.push(...record.errors)
  }
  return chain
}

/**
 * Read the first meaningful host/PostgreSQL code.
 * @param value - Error-like value.
 * @returns Code when present.
 */
function errorCode(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as { code?: unknown, errno?: unknown, sqlState?: unknown }
  for (const candidate of [record.sqlState, record.errno, record.code]) {
    if (typeof candidate === 'string' && candidate.length > 0) return candidate
    if (typeof candidate === 'number') return String(candidate)
  }
  return undefined
}

/**
 * Read a PostgreSQL SQLSTATE from an error-like value.
 * @param value - Error-like value.
 * @returns Five-character SQLSTATE when present.
 */
function sqlState(value: unknown): string | undefined {
  const code = errorCode(value)
  return code !== undefined && /^[0-9A-Z]{5}$/u.test(code) ? code : undefined
}

/**
 * Whether a cause is confidently transient.
 * @param value - Error-like value.
 * @returns Whether retrying can reasonably succeed.
 */
function isTransient(value: unknown): boolean {
  const code = errorCode(value)
  if (code !== undefined) {
    if (TRANSIENT_CODES.has(code)) return true
    const state = sqlState(value)
    if (state !== undefined && TRANSIENT_SQL_CLASSES.has(state.slice(0, 2))) return true
  }
  return false
}

/**
 * Whether a cause is confidently deterministic for this candidate.
 * @param value - Error-like value.
 * @returns Whether the same candidate should not be retried without a change.
 */
function isDeterministic(value: unknown): boolean {
  if (value instanceof ReleaseDeterministicError || value instanceof MigrationError) return true
  const state = sqlState(value)
  return state !== undefined && DETERMINISTIC_SQL_CLASSES.has(state.slice(0, 2))
}

/**
 * Classify a release cause without treating unknown failures as terminal.
 * @param error - Original failure.
 * @returns Cause disposition.
 */
function failureDisposition(error: unknown): FailureDisposition {
  const chain = errorChain(error)
  if (chain.some(value => value instanceof ReleaseDeterministicError)) return 'deterministic'
  if (chain.some(isTransient)) return 'transient'
  if (chain.some(isDeterministic)) return 'deterministic'
  return 'unknown'
}

/**
 * Pick a stable code and retry disposition for one failed phase.
 * @param phase - Release phase.
 * @param error - Original failure.
 * @returns Code and retryability.
 */
export function classifyReleaseFailure(phase: string, error: unknown): {
  readonly code: ReleaseErrorCode,
  readonly retryable: boolean,
} {
  if (phase === 'load') return { code: 'RELEASE_INVALID', retryable: false }
  if (phase === 'lock') return { code: 'RELEASE_LOCKED', retryable: true }
  if (phase === 'backup') return { code: 'RELEASE_BACKUP_FAILED', retryable: true }
  if (phase === 'staging') return { code: 'RELEASE_TRANSIENT', retryable: true }
  if (phase === 'cutover') return { code: 'RELEASE_CUTOVER_FAILED', retryable: true }
  const deterministic = failureDisposition(error) === 'deterministic'
  if (phase === 'plan') {
    return deterministic
      ? { code: 'RELEASE_PLAN_FAILED', retryable: false }
      : { code: 'RELEASE_TRANSIENT', retryable: true }
  }
  if (phase === 'migration') {
    return deterministic
      ? { code: 'MIGRATION_FAILED', retryable: false }
      : { code: 'RELEASE_TRANSIENT', retryable: true }
  }
  if (phase === 'verification') {
    return deterministic
      ? { code: 'RELEASE_VERIFICATION_FAILED', retryable: false }
      : { code: 'RELEASE_TRANSIENT', retryable: true }
  }
  return { code: 'RELEASE_STATE_INVALID', retryable: false }
}

/** The permitted retry behavior for a recorded release failure. */
export type ReleaseRetryPlan = 'abort' | 'fresh' | 'reuse-backup'

/**
 * Select retry behavior from the recorded failure and retained backup.
 * @param failure - Durable failure record, when present.
 * @param candidateId - Exact candidate identity for this attempt.
 * @param backupExists - Whether the recorded backup is still available.
 * @returns Abort, retry with the recorded backup, or retry fresh.
 */
export function planReleaseRetry(
  failure: ReleaseFailure | null,
  candidateId: string,
  backupExists: boolean,
): ReleaseRetryPlan {
  if (!failure || failure.candidateId !== candidateId) return 'fresh'
  if (!failure.retryable) return 'abort'
  return failure.backup && backupExists ? 'reuse-backup' : 'fresh'
}

/** Resource obligations after a failed release attempt. */
export interface ReleaseFailureRecoveryPlan {
  /** Whether to persist the failure record. */
  readonly recordFailure: boolean,
  /** Whether to remove the uncommitted candidate container/volume. */
  readonly removeCandidate: boolean,
  /** Whether to restart the stopped source after a pre-promotion failure. */
  readonly restartSource: boolean,
}

/**
 * Select cleanup and restart obligations for a failed release attempt.
 * @param options - Failure phase and observed resources.
 * @param options.candidatePresent - Whether an uncommitted candidate exists.
 * @param options.phase - Release phase that failed.
 * @param options.promoting - Whether promotion had already started.
 * @param options.sourceStopped - Whether the source had been stopped.
 * @returns Resource obligations that must run before recording the failure.
 */
export function planReleaseFailureRecovery(options: {
  readonly candidatePresent: boolean,
  readonly phase: string,
  readonly promoting: boolean,
  readonly sourceStopped: boolean,
}): ReleaseFailureRecoveryPlan {
  return {
    recordFailure: options.phase !== 'lock',
    removeCandidate: !options.promoting && options.candidatePresent,
    restartSource: !options.promoting && options.sourceStopped,
  }
}

/** One coded release failure with durable classification. */
export class ReleaseError extends Error {
  /** Durable failure record. */
  readonly failure: ReleaseFailure
  /** Stable machine code. */
  readonly code: ReleaseErrorCode

  /**
   * Build a release error.
   * @param failure - Durable classification.
   * @param cause - Original failure.
   */
  constructor(failure: ReleaseFailure, cause?: unknown) {
    super(failure.message, cause === undefined ? undefined : { cause })
    this.name = 'ReleaseError'
    this.failure = failure
    this.code = failure.code
  }

  /**
   * Recovery point captured before the failed attempt.
   * @returns Recorded recovery point, if any.
   */
  get backup(): PostgresBackup | undefined {
    return this.failure.backup
  }

  /**
   * Cutover phase that failed.
   * @returns Failed release phase.
   */
  get phase(): string {
    return this.failure.phase
  }

  /**
   * Whether a later retry may reasonably succeed.
   * @returns Whether the failure is retryable.
   */
  get retryable(): boolean {
    return this.failure.retryable
  }

  /**
   * Approved target physical hash.
   * @returns Approved target physical hash.
   */
  get targetHash(): string {
    return this.failure.targetHash
  }

  /**
   * Application release version.
   * @returns Application release version.
   */
  get version(): string {
    return this.failure.version
  }

  /**
   * Exact candidate identity for the failed release.
   * @returns Manifest/artifact identity.
   */
  get candidateId(): string {
    return this.failure.candidateId
  }
}

/** Nonblocking exclusive advisory-lock operation shared by Linux and macOS. */
const LOCK_EXCLUSIVE_NONBLOCKING = 2 | 4
type Flock = (descriptor: number, operation: number) => number
let systemFlock: Flock | null = null
let systemFlockLibrary: ReturnType<typeof dlopen> | null = null

/**
 * Resolve the host's nonblocking advisory lock primitive.
 * @returns The `flock` function.
 * @throws {Error} When the host does not expose a supported Unix advisory lock.
 */
function resolveSystemFlock(): Flock {
  if (systemFlock !== null) return systemFlock
  const libraries = process.platform === 'darwin'
    ? ['libSystem.B.dylib']
    : process.platform === 'linux'
      ? ['libc.so.6', 'libc.so']
      : []
  if (libraries.length === 0) {
    throw new Error('Managed database installation ownership requires Linux or macOS')
  }
  const failures: unknown[] = []
  for (const library of libraries) {
    try {
      systemFlockLibrary = dlopen(library, {
        flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
      })
      systemFlock = systemFlockLibrary.symbols.flock as Flock
      return systemFlock
    } catch (error) {
      failures.push(error)
    }
  }
  throw new Error(
    'Managed database installation ownership requires the host flock advisory lock',
    { cause: new AggregateError(failures) },
  )
}

/**
 * One exclusive ownership lease for a managed installation.
 *
 * The lease uses the existing release lock file, so normal server runtime and
 * the administrative release path cannot own the same installation at once.
 */
export class InstallationLease {
  /** Normalized installation root. */
  readonly installation: string
  readonly #handle: FileHandle
  #released = false

  /**
   * Create a held lease.
   * @param installation - Normalized installation root.
   * @param handle - Open descriptor holding the advisory lock.
   */
  private constructor(installation: string, handle: FileHandle) {
    this.installation = installation
    this.#handle = handle
  }

  /**
   * Acquire the installation ownership lock.
   * @param installation - Installation root to own.
   * @returns The held lease.
   * @throws {Error} When another live process owns the installation.
   */
  static async acquire(installation: string): Promise<InstallationLease> {
    const normalized = resolve(installation)
    const file = await directories('database', normalized).file(LOCK)
    let handle: FileHandle | null = null
    try {
      handle = await open(file, 'a+', 0o600)
      const locked = resolveSystemFlock()(handle.fd, LOCK_EXCLUSIVE_NONBLOCKING)
      if (locked !== 0) {
        const content = await readFile(file, 'utf8').catch(() => null)
        const owner = Number(content?.split('\n')[0])
        const detail = Number.isInteger(owner) && owner > 0 ? ` by process ${owner}` : ''
        throw new Error(`Managed database installation is already owned${detail}`)
      }
      const token = randomUUID()
      await handle.truncate(0)
      await handle.writeFile(`${process.pid}\n${new Date().toISOString()}\n${token}\n`)
      return new InstallationLease(normalized, handle)
    } catch (error) {
      await handle?.close().catch(() => undefined)
      throw error
    }
  }

  /**
   * Assert that this held lease owns the expected installation.
   * @param installation - Installation the caller is about to mutate.
   * @returns This lease.
   */
  assertOwnership(installation: string): this {
    if (this.#released) throw new Error('Managed database installation lease has been released')
    if (resolve(installation) !== this.installation) {
      throw new Error('Managed database installation lease belongs to a different installation')
    }
    return this
  }

  /**
   * Release the ownership lock. Repeated calls are harmless.
   */
  async release(): Promise<void> {
    if (this.#released) return
    this.#released = true
    await this.#handle.close().catch(() => undefined)
  }
}

/** Options for one database release. */
export interface DatabaseReleaseOptions {
  /** Whether historical source hashes may differ from the current catalog. */
  readonly allowSourceDrift?: boolean,
  /** Current application physical model. */
  readonly graph: PhysicalModel,
  /** Managed PostgreSQL image, when the caller selected one. */
  readonly image?: string,
  /**
   * Installation root for managed database state and container identity.
   * Defaults to `BASIS_MANAGED_DATABASE_INSTALL`, then the process directory.
   */
  readonly installation?: string,
  /** Reviewed migrations directory containing `manifest.json`. */
  readonly migrations: string,
}

/**
 * Build the stable identity of one exact reviewed candidate.
 * @param release - Loaded release.
 * @returns Manifest and ordered artifact identity.
 */
function candidateIdentity(release: LoadedRelease): string {
  return checksum({
    migrations: release.migrations.map(artifact => artifact.checksum),
    version: release.manifest.version,
  })
}

/**
 * Load and validate a checked-in migration release.
 * @param directory - Directory containing `manifest.json` and migration files.
 * @param graph - Current application physical model.
 * @returns The ordered release.
 */
export async function loadRelease(directory: string, graph: PhysicalModel): Promise<LoadedRelease> {
  const root = resolve(directory)
  const parsed = JSON.parse(await readFile(join(root, MANIFEST), 'utf8')) as unknown
  if (typeof parsed !== 'object' || parsed === null) throw new Error('Release manifest is not an object')
  const manifest = parsed as Partial<MigrationManifest>
  if (typeof manifest.version !== 'string' || manifest.version.trim() === '') {
    throw new Error('Release manifest version is required')
  }
  if (!Array.isArray(manifest.migrations) || manifest.migrations.length === 0) {
    throw new Error('Release manifest migrations must be a non-empty array')
  }
  const seen = new Set<string>()
  const seenChecksums = new Set<string>()
  const migrations: MigrationArtifact[] = []
  for (const filename of manifest.migrations) {
    if (
      typeof filename !== 'string'
      || basename(filename) !== filename
      || !filename.endsWith('.json')
    ) {
      throw new Error(`Release migration filename is invalid: ${String(filename)}`)
    }
    if (seen.has(filename)) throw new Error(`Release migration is duplicated: ${filename}`)
    seen.add(filename)
    const artifact = JSON.parse(await readFile(join(root, filename), 'utf8')) as MigrationArtifact
    verifyMigrationArtifact(artifact)
    if (artifact.catalogHash && artifact.expected) {
      throw new Error('Compact migrations must keep the full schema in latest.json')
    }
    if (seenChecksums.has(artifact.checksum)) {
      throw new Error(`Release migration checksum is duplicated: ${filename}`)
    }
    seenChecksums.add(artifact.checksum)
    if (artifact.version !== filename.slice(0, -'.json'.length)) {
      throw new Error(`Release migration ${filename} has a different version identity`)
    }
    migrations.push(artifact)
  }
  const target = migrations.at(-1) as MigrationArtifact
  if (target.catalogHash) {
    const expected = JSON.parse(await readFile(join(root, SNAPSHOT), 'utf8'))
    const latest = { ...target, expected }
    verifyMigrationArtifact(latest)
    migrations[migrations.length - 1] = latest
  }
  const expected = graph.physicalSchema(target.appRole, target.superuser)
  if (physicalHash(expected) !== target.targetHash) {
    throw new Error(
      'Release migrations do not reach the configured Graph; ' +
      'review a migration for the complete proposed model',
    )
  }
  return { manifest: manifest as MigrationManifest, migrations }
}

/**
 * Versioned release coordinator for one managed installation.
 *
 * Ordinary server startup holds the installation ownership lease and calls
 * `applyOwned`; standalone administration calls `apply`, which acquires the same
 * lease and therefore rejects an active runtime owner. The coordinator backs up
 * the live database, clones it to disposable candidate storage, applies only the
 * reviewed artifacts to that candidate, verifies the complete Graph/ledger/data
 * contract, and only then promotes the candidate through the managed service.
 */
export class DatabaseRelease {
  readonly #allowSourceDrift: boolean
  readonly #database: Directory
  readonly #graph: PhysicalModel
  readonly #migrations: string
  readonly #service: ManagedPostgresService

  /**
   * Build a release coordinator for the current application working directory.
   * @param options - Physical model and migration directory.
   */
  constructor(options: DatabaseReleaseOptions) {
    const installation = options.installation ?? Bun.env.BASIS_MANAGED_DATABASE_INSTALL
    this.#allowSourceDrift = options.allowSourceDrift === true
    this.#database = directories('database', installation)
    this.#graph = options.graph
    this.#migrations = resolve(options.migrations)
    this.#service = new ManagedPostgresService({
      ...(options.image === undefined ? {} : { image: options.image }),
      ...(installation === undefined ? {} : { installation }),
    })
  }

  /**
   * Inspect the current release state without mutating the database.
   * @returns The applied and pending migration plan.
   */
  async plan(): Promise<ReleasePlan> {
    const release = await loadRelease(this.#migrations, this.#graph)
    const connection = await this.#service.ensure(false)
    const sql = new BunSQL(connection.ownerUrl)
    try {
      await sql.connect()
      return await this.#plan(sql, release)
    } finally {
      await sql.close()
    }
  }

  /**
   * Apply the checked-in release through a disposable, verified candidate.
   *
   * Standalone callers must first take the application offline. The live
   * database is never mutated before a verified candidate is ready for cutover.
   * @returns The committed release result.
   */
  async apply(): Promise<ReleaseResult> {
    return await this.#apply(null)
  }

  /**
   * Acquire exclusive ownership of this release's managed installation.
   * @returns The held installation lease.
   */
  async acquireOwnership(): Promise<InstallationLease> {
    return await InstallationLease.acquire(this.#service.installation)
  }

  /**
   * Apply the checked-in release under an already-held installation lease.
   * @param lease - Confirmed ownership of this coordinator's installation.
   * @returns The committed release result.
   */
  async applyOwned(lease: InstallationLease): Promise<ReleaseResult> {
    return await this.#apply(lease.assertOwnership(this.#service.installation))
  }

  /**
   * Apply the checked-in release through a disposable, verified candidate.
   * @param ownedLease - Already-held installation ownership, or null to acquire it.
   * @returns The committed release result.
   */
  async #apply(ownedLease: InstallationLease | null): Promise<ReleaseResult> {
    let release: LoadedRelease
    try {
      release = await loadRelease(this.#migrations, this.#graph)
    } catch (error) {
      const failure = this.#createFailure('unknown', '', 'load', error, undefined, 'unknown')
      throw new ReleaseError(failure, error)
    }
    const candidateId = candidateIdentity(release)
    let unlock: (() => Promise<void>) | null = null
    let sourceSql: BunSQL | null = null
    let candidateSql: BunSQL | null = null
    let candidate: { container: string, volume: string } | null = null
    let promoting = false
    let sourceStopped = false
    let phase = 'plan'
    let plan: ReleasePlan | null = null
    let backup: PostgresBackup | undefined
    try {
      const recordedFailure = await this.failure()
      if (planReleaseRetry(recordedFailure, candidateId, false) === 'abort' && recordedFailure) {
        throw new ReleaseError(recordedFailure)
      }
      phase = 'lock'
      if (ownedLease === null) unlock = await this.#lock()
      const connection = await this.#service.ensure(false)
      sourceSql = new BunSQL(connection.ownerUrl)
      await sourceSql.connect()
      phase = 'plan'
      plan = await this.#plan(sourceSql, release)
      if (plan.upToDate) {
        await this.clearFailure().catch(() => undefined)
        return { applied: [], changed: false, warnings: [] }
      }
      const target = (plan.pending.at(-1) ?? plan.applied.at(-1)) as MigrationArtifact
      const previousFailure = await this.failure()
      let reusableBackup: PostgresBackup | undefined
      if (previousFailure?.candidateId === candidateId) {
        const retry = planReleaseRetry(
          previousFailure,
          candidateId,
          previousFailure.backup !== undefined && await this.#backupExists(previousFailure.backup),
        )
        if (retry === 'abort') throw new ReleaseError(previousFailure)
        if (retry === 'reuse-backup' && previousFailure.backup) {
          reusableBackup = previousFailure.backup
        }
      }
      phase = 'backup'
      const previous = plan.applied.at(-1)
      backup = reusableBackup ?? (previous
        ? await new ManagedPostgresOperations({ artifact: previous }, this.#service).backup()
        : undefined)

      phase = 'staging'
      const image = await this.#service.containerImage()
      await sourceSql.close()
      sourceSql = null
      const state = await this.#service.containerState()
      if (state === 'running') {
        await this.#service.stopContainer()
        sourceStopped = true
      }
      const candidateVolume = `basis-release-volume-${randomUUID()}`
      const candidateContainer = `basis-release-${randomUUID()}`
      candidate = { container: candidateContainer, volume: candidateVolume }
      await this.#service.createVolume(candidateVolume)
      await this.#service.copyVolume(this.#service.volumeName, candidateVolume, image)
      const secret = await this.#service.secret(false)
      await this.#service.createContainer(candidateContainer, candidateVolume, image, secret.file)
      await this.#service.waitReady(candidateContainer)
      const port = await this.#service.publishedPort(candidateContainer)
      const ownerUrl = this.#service.databaseUrl('basis', secret.password, port)
      await this.#service.provisionApplicationRole(
        ownerUrl,
        target.appRole ?? MANAGED_APP_ROLE,
        port,
        target.schema,
      )
      candidateSql = new BunSQL(ownerUrl)
      await candidateSql.connect()
      phase = 'migration'
      const candidatePlan = await this.#plan(candidateSql, release)
      if (candidatePlan.applied.length !== plan.applied.length) {
        throw new ReleaseDeterministicError('Candidate ledger does not match the live release baseline')
      }
      for (const artifact of candidatePlan.pending) {
        await DDL.apply(candidateSql, artifact, { verifySource: !this.#allowSourceDrift })
      }
      phase = 'verification'
      const readiness = await DDL.readiness(candidateSql, target)
      if (!readiness.ready) {
        throw new ReleaseDeterministicError(`Candidate is not ready: ${readiness.discrepancies.join('; ')}`)
      }
      const ledger = await this.#ledger(candidateSql)
      const incomplete = 'Candidate migration ledger does not contain the complete release history'
      if (ledger.length !== release.migrations.length) {
        throw new ReleaseDeterministicError(incomplete)
      }
      for (const [index, row] of ledger.entries()) {
        if (!await matchesLedger(candidateSql, row, release.migrations[index])) {
          throw new ReleaseDeterministicError(incomplete)
        }
      }
      if (backup) {
        const digest = await canonicalDataDigest(candidateSql)
        if (digest !== backup.dataDigest) {
          throw new ReleaseDeterministicError('Candidate canonical User/Role data does not match the release backup')
        }
      }
      await candidateSql.close()
      candidateSql = null
      const targetVerification: PostgresVerification = {
        artifact: target,
        ...(backup === undefined ? {} : { dataDigest: backup.dataDigest }),
      }
      const recoveryVerification: PostgresVerification | null = previous && backup
        ? { artifact: previous, dataDigest: backup.dataDigest }
        : null
      promoting = true
      phase = 'cutover'
      const warnings = await new ManagedPostgresOperations({
        artifact: target,
      }, this.#service).promoteCandidate(
        candidate,
        image,
        recoveryVerification,
        targetVerification,
      )
      phase = 'commit'
      await this.clearFailure().catch(() => undefined)
      return {
        applied: plan.pending.map(artifact => artifact.version),
        ...(backup === undefined ? {} : { backup }),
        changed: true,
        warnings,
      }
    } catch (error) {
      if (error instanceof ReleaseError) throw error
      await sourceSql?.close().catch(() => undefined)
      await candidateSql?.close().catch(() => undefined)
      const recovery = planReleaseFailureRecovery({
        candidatePresent: candidate !== null,
        phase,
        promoting,
        sourceStopped,
      })
      if (recovery.removeCandidate && candidate) {
        await this.#service.removeContainer(candidate.container).catch(() => undefined)
        await this.#service.removeVolume(candidate.volume).catch(() => undefined)
      }
      let failure = error
      if (recovery.restartSource) {
        await this.#service.startContainer().catch((restartError: unknown) => {
          failure = new AggregateError(
            [error, restartError],
            'Database release failed and the original source could not be restarted',
            { cause: restartError },
          )
        })
      }
      const record = this.#createFailure(
        release.manifest.version,
        plan?.targetHash ?? '',
        phase,
        failure,
        backup,
        candidateId,
      )
      if (recovery.recordFailure) await this.#writeFailure(record).catch(() => undefined)
      throw new ReleaseError(record, error)
    } finally {
      await sourceSql?.close().catch(() => undefined)
      await candidateSql?.close().catch(() => undefined)
      await unlock?.()
    }
  }

  /**
   * Read the durable failure record for the installation.
   * @returns The failure record, or null when absent.
   */
  async failure(): Promise<ReleaseFailure | null> {
    let value: unknown
    try {
      value = await this.#database.json('release-failure.json')
    } catch (error) {
      throw new ReleaseError({
        candidateId: 'unknown',
        code: 'RELEASE_STATE_INVALID',
        message: 'Database release failure record is malformed',
        occurredAt: new Date().toISOString(),
        phase: 'failure-record',
        retryable: false,
        targetHash: '',
        version: 'unknown',
      }, error)
    }
    if (value === null) return null
    if (typeof value !== 'object') {
      throw new ReleaseError({
        candidateId: 'unknown',
        code: 'RELEASE_STATE_INVALID',
        message: 'Database release failure record is malformed',
        occurredAt: new Date().toISOString(),
        phase: 'failure-record',
        retryable: false,
        targetHash: '',
        version: 'unknown',
      })
    }
    return value as ReleaseFailure
  }

  /**
   * Clear the durable failure record after a controller acknowledges it.
   */
  async clearFailure(): Promise<void> {
    await rm(await this.#database.file('release-failure.json'), { force: true })
  }

  /**
   * Classify and persist a release failure.
   * @param version - Release version.
   * @param targetHash - Proposed target hash.
   * @param phase - Release phase.
   * @param error - Original failure.
   * @param backup - Recovery point captured before failure.
   * @param candidateId - Stable candidate identity.
   * @returns Durable failure record.
   */
  #createFailure(
    version: string,
    targetHash: string,
    phase: string,
    error: unknown,
    backup?: PostgresBackup,
    candidateId = 'unknown',
  ): ReleaseFailure {
    const classification = classifyReleaseFailure(phase, error)
    return {
      ...(backup === undefined ? {} : { backup }),
      candidateId,
      code: classification.code,
      message: error instanceof Error ? error.message : String(error),
      occurredAt: new Date().toISOString(),
      phase,
      retryable: classification.retryable,
      targetHash,
      version,
    }
  }

  /**
   * Persist the failure record atomically.
   * @param failure - Failure record.
   */
  async #writeFailure(failure: ReleaseFailure): Promise<void> {
    await this.#database.json('release-failure.json', failure)
  }

  /**
   * Whether a recorded backup still has both its archive and manifest.
   * @param backup - Backup record.
   * @returns Whether the recovery point is present.
   */
  async #backupExists(backup: PostgresBackup): Promise<boolean> {
    try {
      await access(backup.path)
      await access(backup.manifest)
      return true
    } catch {
      return false
    }
  }

  /**
   * Build a plan from an existing owner connection.
   * @param sql - Administrative connection.
   * @param release - Loaded release.
   * @returns The current plan.
   */
  async #plan(sql: BunSQL, release: LoadedRelease): Promise<ReleasePlan> {
    const ledger = await this.#ledger(sql)
    let applied = 0
    for (const row of ledger) {
      const artifact = release.migrations[applied]
      if (!await matchesLedger(sql, row, artifact)) {
        throw new ReleaseDeterministicError(
          'Live migration ledger is incomplete, out of order, or contains a failed migration',
        )
      }
      applied += 1
    }
    const appliedArtifacts = release.migrations.slice(0, applied)
    if (appliedArtifacts.length > 0) {
      const last = appliedArtifacts.at(-1) as MigrationArtifact
      const readiness = await DDL.readiness(sql, last)
      if (!readiness.ready) {
        throw new ReleaseDeterministicError(
          `Live database has drifted from migration ${last.version}: ` +
          readiness.discrepancies.join('; '),
        )
      }
    } else {
      const actual = await DDL.introspect(sql)
      if (actual.tables.some(table => table.name !== 'basis.schema_migration')) {
        throw new ReleaseDeterministicError(
          'Live database has an unmanaged schema; install through a reviewed migration first',
        )
      }
    }
    const target = release.migrations.at(-1) as MigrationArtifact
    return {
      applied: appliedArtifacts,
      pending: release.migrations.slice(applied),
      targetHash: target.targetHash,
      upToDate: applied === release.migrations.length,
      version: release.manifest.version,
    }
  }

  /**
   * Read the ordered migration ledger, if it exists.
   * @param sql - Owner connection.
   * @returns Applied ledger rows.
   */
  async #ledger(sql: BunSQL): Promise<readonly LedgerRow[]> {
    const [present] = await sql<{ present: boolean }[]>`
      SELECT TO_REGCLASS('basis.schema_migration') IS NOT NULL AS present
    `
    if (!present?.present) return []
    return await sql<LedgerRow[]>`
      SELECT version, checksum, status
      FROM basis.schema_migration
      ORDER BY applied_at, id
    `
  }

  /**
   * Acquire the host release lock, rejecting live or concurrent releases.
   * @returns The unlock callback.
   */
  async #lock(): Promise<() => Promise<void>> {
    const lease = await this.acquireOwnership()
    return async () => { await lease.release() }
  }
}
