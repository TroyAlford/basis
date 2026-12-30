import { runAsync } from 'basis/utilities'
import { SQL as BunSQL } from 'bun'
import { randomUUID } from 'node:crypto'
import { chmod, readdir, readFile, rm } from 'node:fs/promises'
import { checksum, directories } from '../../utilities'
import { canonicalDataDigest } from './CanonicalData'
import { MANAGED_APP_ROLE, ManagedPostgresService, restoreRecoveryVolume } from './ManagedPostgresService'
import type { MigrationArtifact } from './Schema'
import { DDL, physicalHash } from './Schema'

/** Managed PostgreSQL database name. */
const DATABASE = 'basis'
/** Backup manifest schema version. */
const MANIFEST_VERSION = 1

/** Options for managed operations. */
export interface PostgresOperationsOptions {
  /** Approved physical/migration artifact corresponding to the backed-up version. */
  readonly artifact: MigrationArtifact,
}

/** One completed database backup. */
export interface PostgresBackup {
  /** Approved artifact version, or standalone when there is no reviewed Graph. */
  readonly artifactVersion: string,
  /** SHA-256 archive digest. */
  readonly checksum: string,
  /** Backup creation timestamp. */
  readonly createdAt: string,
  /** Canonical User/Role data digest, or the catalog hash for a standalone SQL backup. */
  readonly dataDigest: string,
  /** Source image recorded in the manifest. */
  readonly image: string,
  /** Sidecar manifest path. */
  readonly manifest: string,
  /** Backup archive path. */
  readonly path: string,
}

/** Restore inputs. */
export interface PostgresRestoreOptions {
  /** Target image; defaults to the source image recorded in the backup. */
  readonly image?: string,
}

/** Restore verification result. */
export interface PostgresRestoreResult {
  /** Approved artifact version verified on the restored database. */
  readonly artifactVersion: string,
  /** Canonical User/Role data digest verified after restore. */
  readonly dataDigest: string,
  /** Image used for the disposable restore. */
  readonly image: string,
  /** Whether the verified restore completed. */
  readonly verified: true,
}

/** One post-commit cleanup warning. */
export interface PostgresCleanupWarning {
  /** Cleanup failure message. */
  readonly message: string,
  /** Resource left behind for later cleanup. */
  readonly resource: string,
}

/** Upgrade result. */
export interface PostgresUpgradeResult {
  /** Recovery point taken before cutover. */
  readonly backup: PostgresBackup,
  /** Target image now running. */
  readonly image: string,
  /** Previous source image. */
  readonly previousImage: string,
  /** Non-fatal post-commit cleanup obligations. */
  readonly warnings: readonly PostgresCleanupWarning[],
}

/** Rollback result. */
export interface PostgresRollbackResult {
  /** Non-fatal post-commit cleanup obligations. */
  readonly warnings: readonly PostgresCleanupWarning[],
}

/** One immutable backup manifest. */
export interface BackupManifest {
  /** Approved physical/migration artifact for the backup version. */
  readonly artifact: MigrationArtifact,
  /** SHA-256 archive digest. */
  readonly checksum: string,
  /** Backup creation timestamp. */
  readonly createdAt: string,
  /** Canonical User/Role data digest. */
  readonly dataDigest: string,
  /** Source image. */
  readonly image: string,
  /** Manifest schema version. */
  readonly version: 1,
}

/** One verification contract for a database state. */
export interface PostgresVerification {
  /** Approved artifact for the state. */
  readonly artifact: MigrationArtifact,
  /** Canonical User/Role data digest for the state, when available. */
  readonly dataDigest?: string,
}

/** The recovery branch selected by the durable cutover boundary. */
export type PostgresCutoverBranch = 'before-detach' | 'committed' | 'detached'

/**
 * Select the recovery branch for a cutover failure.
 * @param sourceDetached - Whether the live source had already been detached.
 * @param sourceCommitted - Whether the target had already committed.
 * @returns The required recovery branch.
 */
export function postgresCutoverBranch(
  sourceDetached: boolean,
  sourceCommitted: boolean,
): PostgresCutoverBranch {
  if (sourceCommitted) return 'committed'
  return sourceDetached ? 'detached' : 'before-detach'
}

/**
 * Finish a durably committed cutover without ever entering rollback.
 * @param markCommitted - Persist the committed phase.
 * @param onCommitted - Record the in-memory committed boundary.
 * @param cleanup - Remove post-commit volumes.
 * @param clearJournal - Remove the cutover journal.
 * @returns Non-fatal cleanup warnings, including a failed journal removal.
 */
export async function finishCommittedCutover(
  markCommitted: () => Promise<void>,
  onCommitted: () => void,
  cleanup: () => Promise<readonly PostgresCleanupWarning[]>,
  clearJournal: () => Promise<void>,
): Promise<readonly PostgresCleanupWarning[]> {
  await markCommitted()
  onCommitted()
  const warnings = [...await cleanup()]
  try {
    await clearJournal()
  } catch (error) {
    warnings.push({
      message: error instanceof Error ? error.message : String(error),
      resource: 'cutover journal',
    })
  }
  return warnings
}

/**
 * Recover a pre-commit failure, clearing the journal and resources only after recovery succeeds.
 * @param recover - Restore the source or its recovery volume.
 * @param clearJournal - Remove the cutover journal.
 * @param removeCandidate - Remove the disposable candidate.
 * @param removeRecovery - Remove the retained recovery volume.
 */
export async function recoverBeforeCommit(
  recover: () => Promise<void>,
  clearJournal: () => Promise<void>,
  removeCandidate: () => Promise<void>,
  removeRecovery: () => Promise<void>,
): Promise<void> {
  await recover()
  await clearJournal()
  await removeCandidate()
  await removeRecovery()
}

/** One candidate volume and container. */
export interface PostgresCandidate {
  /** Candidate container name. */
  readonly container: string,
  /** Candidate volume name. */
  readonly volume: string,
}

/**
 * Validate one parsed backup manifest without touching the filesystem.
 * @param parsed - Parsed sidecar manifest.
 * @returns The validated manifest.
 * @throws {Error} When required verification or provenance fields are absent.
 */
export function validateBackupManifest(parsed: unknown): BackupManifest {
  if (typeof parsed !== 'object' || parsed === null) throw new Error('Backup manifest is not an object')
  const manifest = parsed as Partial<BackupManifest>
  if (manifest.version !== MANIFEST_VERSION) throw new Error('Backup manifest version is unsupported')
  if (typeof manifest.checksum !== 'string' || typeof manifest.dataDigest !== 'string') {
    throw new Error('Backup manifest is missing verification data')
  }
  if (typeof manifest.image !== 'string' || typeof manifest.createdAt !== 'string') {
    throw new Error('Backup manifest is missing provenance')
  }
  if (typeof manifest.artifact !== 'object' || manifest.artifact === null) {
    throw new Error('Backup manifest is missing its approved artifact')
  }
  return manifest as BackupManifest
}

/**
 * Verify the archive checksum against its validated manifest.
 * @param manifest - Validated backup manifest.
 * @param digest - Actual archive digest.
 * @throws {Error} When the digest differs from the manifest.
 */
export function assertBackupChecksum(manifest: BackupManifest, digest: string): void {
  if (digest !== manifest.checksum) {
    throw new Error('Backup archive checksum does not match its manifest')
  }
}

/**
 * Host-run PostgreSQL operations for one managed installation.
 *
 * This class never schedules itself and never starts a daemon. It delegates
 * managed container, volume, credential, and application-role ownership to the
 * package-local service shared with `ManagedDatabase`. Each recovery point is
 * verified through `DDL.readiness` and a canonical User/Role data digest before
 * it can become the running source.
 */
export class ManagedPostgresOperations {
  readonly #artifact: MigrationArtifact
  readonly #service: ManagedPostgresService

  /**
   * Build operations for the current application working directory.
   * @param options - Approved artifact.
   * @param service - Package-local service seam used by focused tests.
   */
  constructor(options: PostgresOperationsOptions, service?: ManagedPostgresService) {
    this.#artifact = options.artifact
    this.#service = service ?? new ManagedPostgresService()
  }

  /**
   * Create a verified backup through the administrative owner.
   * @returns The backup artifact metadata.
   * @throws {Error} When the source is missing, the approved artifact is not ready,
   * or canonical User/Role data changes while the archive is being produced.
   */
  async backup(): Promise<PostgresBackup> {
    return ManagedPostgresOperations.#writeBackup(this.#service, this.#artifact, 'backups')
  }

  /**
   * Back up the running installation, keeping scheduled archives separate from recovery points.
   * @param service - The server's managed installation.
   * @param artifact - Reviewed Graph release, when the application has a Graph.
   * @returns The completed backup.
   */
  static async scheduledBackup(service: ManagedPostgresService, artifact?: MigrationArtifact): Promise<PostgresBackup> {
    const result = await this.#writeBackup(service, artifact, 'scheduled-backups')
    const directory = directories('scheduled-backups', service.installation)
    const files = await readdir(directory.path)
    const manifests = new Set(files)
    const archives = files.filter(file => /^\d{4}-\d{2}-\d{2}T[\d-]+\.\d{3}Z-[a-f0-9]{8}\.dump$/u.test(file)
      && manifests.has(file + '.json')).sort()
    for (const archive of archives.slice(0, -7)) {
      await rm(await directory.file(archive))
      await rm(await directory.file(archive + '.json'))
    }
    return result
  }

  /**
   * Write a custom-format archive and its verification sidecar.
   * @param service - The managed installation.
   * @param artifact - Approved schema, or undefined for a standalone SQL database.
   * @param folder - Dedicated archive directory.
   * @returns The completed archive metadata.
   */
  static async #writeBackup(
    service: ManagedPostgresService,
    artifact: MigrationArtifact | undefined,
    folder: string,
  ): Promise<PostgresBackup> {
    const state = await service.containerState()
    if (state === 'missing') {
      throw new Error(`Managed PostgreSQL service "${service.containerName}" is missing`)
    }
    const ownerUrl = folder === 'scheduled-backups'
      ? await service.ownerUrl() : (await service.ensure(false)).ownerUrl
    const createdAt = new Date().toISOString()
    const stem = `${createdAt.replaceAll(':', '-')}-${randomUUID().slice(0, 8)}`
    const directory = directories(folder, folder === 'scheduled-backups' ? service.installation : undefined)
    const path = await directory.file(`${stem}.dump`)
    const manifest = `${path}.json`
    const sql = new BunSQL(ownerUrl)
    const remote = `/tmp/basis-backup-${randomUUID()}.dump`
    try {
      await sql.connect()
      if (artifact) {
        const readiness = await DDL.readiness(sql, artifact)
        if (!readiness.ready) {
          throw new Error(`Backup source schema is not ready: ${readiness.discrepancies.join('; ')}`)
        }
      }
      const sourceDigest = async () => (artifact
        ? canonicalDataDigest(sql) : physicalHash(await DDL.introspect(sql)))
      const before = await sourceDigest()
      try {
        await ManagedPostgresOperations.#docker([
          'docker', 'exec', service.containerName, 'pg_dump', '-U', DATABASE, '-d', DATABASE,
          '--format=custom', '--file', remote,
        ], 'pg_dump failed')
        await ManagedPostgresOperations.#docker([
          'docker', 'cp', `${service.containerName}:${remote}`, path,
        ], 'docker cp failed')
        await chmod(path, 0o600)
      } finally {
        await ManagedPostgresOperations.#docker([
          'docker', 'exec', service.containerName, 'rm', '-f', remote,
        ], 'backup cleanup failed')
      }
      const after = await sourceDigest()
      if (before !== after) {
        const source = artifact ? 'Canonical User/Role data' : 'Standalone schema'
        throw new Error(source + ' changed during backup; retry while the application is quiescent')
      }
      const image = await service.containerImage()
      const digest = await checksum(Bun.file(path))
      const provenance = { checksum: digest, createdAt, image }
      const record: BackupManifest | { catalogHash: string, version: 2 } = artifact
        ? { ...provenance, artifact, dataDigest: after, version: MANIFEST_VERSION }
        : { ...provenance, catalogHash: after, version: 2 }
      await directory.json(`${stem}.dump.json`, record)
      return {
        artifactVersion: artifact?.version ?? 'standalone',
        checksum: digest,
        createdAt,
        dataDigest: after,
        image,
        manifest,
        path,
      }
    } catch (error) {
      await rm(path, { force: true })
      await rm(manifest, { force: true })
      throw error
    } finally {
      await sql.close()
    }
  }

  /**
   * Restore into disposable storage and verify the approved schema and data.
   * @param backup - Backup archive path.
   * @param options - Target image override.
   * @returns Verification result after disposal.
   */
  async restore(
    backup: string,
    options: PostgresRestoreOptions = {},
  ): Promise<PostgresRestoreResult> {
    const manifest = await this.#readBackup(backup)
    const image = options.image ?? manifest.image
    const restore = await this.#prepareRestore(manifest, image, backup)
    try {
      return {
        artifactVersion: manifest.artifact.version,
        dataDigest: manifest.dataDigest,
        image,
        verified: true,
      }
    } finally {
      await this.#dispose(restore)
    }
  }

  /**
   * Upgrade managed PostgreSQL through a verified logical recovery point.
   *
   * The caller must stop application pools before invoking this method. The
   * source volume is copied to a recovery volume before it is detached, and is
   * restored before the original failure is rethrown if cutover fails.
   * @param targetImage - Target PostgreSQL image.
   * @returns Recovery point and new image.
   */
  async upgrade(targetImage: string): Promise<PostgresUpgradeResult> {
    const previousImage = await this.#service.containerImage()
    const recovery = await this.backup()
    const manifest = await this.#readBackup(recovery.path)
    const target = await this.#prepareRestore(manifest, targetImage, recovery.path)
    const warnings = await this.#cutover(
      target,
      targetImage,
      manifest,
      manifest,
      previousImage,
    )
    return { backup: recovery, image: targetImage, previousImage, warnings }
  }

  /**
   * Restore one recovery point into the managed source volume.
   * The caller must stop application pools before invoking this method.
   * @param backup - Backup archive path.
   * @param image - Image for the restored source container; defaults to current.
   * @returns Cleanup warnings for any post-commit resources left behind.
   */
  async rollback(backup: string, image?: string): Promise<PostgresRollbackResult> {
    const manifest = await this.#readBackup(backup)
    const previousImage = await this.#service.containerImage()
    const targetImage = image ?? manifest.image
    const target = await this.#prepareRestore(manifest, targetImage, backup)
    return {
      warnings: await this.#cutover(
        target,
        targetImage,
        manifest,
        manifest,
        previousImage,
      ),
    }
  }

  /**
   * Promote an independently verified candidate volume into the managed source.
   * The previous source is preserved and verified before detachment.
   * @param candidate - Verified candidate container and volume.
   * @param image - Candidate PostgreSQL image.
   * @param recovery - Verification contract for the previous source.
   * @param target - Verification contract for the candidate.
   * @returns Cleanup warnings for post-commit resources left behind.
   */
  async promoteCandidate(
    candidate: PostgresCandidate,
    image: string,
    recovery: PostgresVerification | null,
    target: PostgresVerification,
  ): Promise<readonly PostgresCleanupWarning[]> {
    const previousImage = await this.#service.containerImage()
    return this.#cutover(candidate, image, recovery, target, previousImage)
  }

  /**
   * Create and verify disposable storage from one backup.
   * @param manifest - Validated backup manifest.
   * @param image - Target image.
   * @param backupPath - Validated archive path.
   * @returns The verified disposable restore handle.
   */
  async #prepareRestore(
    manifest: BackupManifest,
    image: string,
    backupPath: string,
  ): Promise<PostgresCandidate> {
    const secret = await this.#service.secret(false)
    const restore = {
      container: `basis-restore-${randomUUID()}`,
      volume: `basis-restore-volume-${randomUUID()}`,
    }
    try {
      await this.#service.createVolume(restore.volume)
      await this.#service.createContainer(
        restore.container,
        restore.volume,
        image,
        secret.file,
      )
      await this.#service.waitReady(restore.container)
      const port = await this.#service.publishedPort(restore.container)
      const ownerUrl = this.#service.databaseUrl(DATABASE, secret.password, port)
      await this.#service.provisionApplicationRole(
        ownerUrl,
        manifest.artifact.appRole ?? MANAGED_APP_ROLE,
        port,
        manifest.artifact.schema,
      )
      await ManagedPostgresOperations.#docker([
        'docker', 'cp', backupPath, `${restore.container}:/tmp/basis-restore.dump`,
      ], 'backup copy failed')
      await ManagedPostgresOperations.#docker([
        'docker', 'exec', restore.container, 'pg_restore', '-U', DATABASE, '-d', DATABASE,
        '--clean', '--if-exists', '/tmp/basis-restore.dump',
      ], 'pg_restore failed')
      await this.#verify(ownerUrl, manifest)
      return restore
    } catch (error) {
      await this.#dispose(restore)
      throw error
    }
  }

  /**
   * Replace the source with a verified target while retaining the old volume.
   * @param restore - Verified disposable restore.
   * @param image - Target image.
   * @param recovery - Verification contract for the previous source.
   * @param target - Verification contract for the replacement.
   * @param previousImage - Previous source image.
   * @returns Cleanup warnings for any post-commit resources left behind.
   */
  async #cutover(
    restore: PostgresCandidate,
    image: string,
    recovery: PostgresVerification | null,
    target: PostgresVerification,
    previousImage: string,
  ): Promise<readonly PostgresCleanupWarning[]> {
    const state = await this.#service.containerState()
    if (state === 'running') await this.#service.stopContainer()
    const recoveryVolume = `${this.#service.volumeName}-recovery-${randomUUID()}`
    let sourceDetached = false
    let sourceCommitted = false
    try {
      await this.#service.createVolume(recoveryVolume)
      await this.#service.copyVolume(this.#service.volumeName, recoveryVolume, previousImage)
      await this.#verifyRecovery(recoveryVolume, previousImage, recovery)
      await this.#service.beginCutover({
        candidateVolume: restore.volume,
        recoveryVolume,
        sourceImage: previousImage,
      })
      await this.#service.removeContainer()
      await this.#service.removeVolume()
      await this.#assertDetached()
      sourceDetached = true
      await this.#service.markCutover('detached')
      await this.#service.createVolume()
      await this.#service.stopContainer(restore.container)
      await this.#service.removeContainer(restore.container)
      await this.#service.copyVolume(restore.volume, this.#service.volumeName, image)
      const secret = await this.#service.secret(false)
      await this.#service.createContainer(
        this.#service.containerName,
        this.#service.volumeName,
        image,
        secret.file,
      )
      await this.#service.waitReady()
      await this.#verifyService(target)
      return await finishCommittedCutover(
        () => this.#service.markCutover('committed'),
        () => {
          sourceCommitted = true
        },
        () => this.#cleanupCommitted(restore.volume, recoveryVolume),
        () => this.#service.clearCutover(),
      )
    } catch (error) {
      const branch = postgresCutoverBranch(sourceDetached, sourceCommitted)
      if (branch === 'committed') throw error
      const beforeDetach = branch === 'before-detach'
      try {
        await recoverBeforeCommit(
          () => this.#recoverSource(sourceDetached, recoveryVolume, previousImage, recovery),
          () => this.#service.clearCutover(),
          () => (beforeDetach ? this.#dispose(restore) : this.#service.removeVolume(restore.volume)),
          () => this.#service.removeVolume(recoveryVolume),
        )
      } catch (recoveryError) {
        const operation = beforeDetach
          ? 'PostgreSQL cutover failed before detaching the source'
          : 'PostgreSQL upgrade failed'
        throw new Error(
          `${operation} (${error instanceof Error ? error.message : String(error)}) ` +
          `and recovery failed (${recoveryError instanceof Error ? recoveryError.message : String(recoveryError)}); ` +
          `recovery volume "${recoveryVolume}" and candidate volume "${restore.volume}" were preserved`,
          { cause: recoveryError },
        )
      }
      throw error
    }
  }

  /**
   * Clean up post-commit volumes without turning a successful cutover into failure.
   * @param candidateVolume - Disposable candidate volume.
   * @param recoveryVolume - Preserved source volume copy.
   * @returns Non-fatal cleanup warnings for resources that remain.
   */
  async #cleanupCommitted(
    candidateVolume: string,
    recoveryVolume: string,
  ): Promise<readonly PostgresCleanupWarning[]> {
    const warnings: PostgresCleanupWarning[] = []
    for (const resource of [candidateVolume, recoveryVolume]) {
      try {
        await this.#service.removeVolume(resource)
      } catch (error) {
        warnings.push({
          message: error instanceof Error ? error.message : String(error),
          resource,
        })
      }
    }
    return warnings
  }

  /**
   * Prove the copied recovery volume can start and serve the approved schema.
   * @param recoveryVolume - Copied source volume.
   * @param previousImage - Previous source image.
   * @param manifest - Recovery point manifest.
   */
  async #verifyRecovery(
    recoveryVolume: string,
    previousImage: string,
    manifest: PostgresVerification | null,
  ): Promise<void> {
    if (manifest === null) return
    const container = `basis-recovery-${randomUUID()}`
    const secret = await this.#service.secret(false)
    try {
      await this.#service.createContainer(container, recoveryVolume, previousImage, secret.file)
      await this.#service.waitReady(container)
      const port = await this.#service.publishedPort(container)
      await this.#verify(this.#service.databaseUrl(DATABASE, secret.password, port), manifest)
    } finally {
      await this.#service.removeContainer(container)
    }
  }

  /**
   * Restart an intact source or restore its copy, then verify the recovered service.
   * @param detached - Whether the original source volume was removed.
   * @param recoveryVolume - Proven recovery copy.
   * @param previousImage - Previous source image.
   * @param manifest - Recovery point manifest.
   */
  async #recoverSource(
    detached: boolean,
    recoveryVolume: string,
    previousImage: string,
    manifest: PostgresVerification | null,
  ): Promise<void> {
    if (!detached && await this.#service.volumeExists()) {
      const state = await this.#service.containerState()
      if (state === 'missing') {
        const secret = await this.#service.secret(false)
        await this.#service.createContainer(
          this.#service.containerName,
          this.#service.volumeName,
          previousImage,
          secret.file,
        )
        await this.#service.waitReady()
      } else if (state === 'stopped') {
        await this.#service.startContainer()
      } else {
        await this.#service.waitReady()
      }
    } else {
      await restoreRecoveryVolume(this.#service, recoveryVolume, previousImage)
    }
    if (manifest !== null) await this.#verifyService(manifest)
  }

  /**
   * Confirm both the stable container and volume are physically absent.
   * @throws {Error} When either resource still exists.
   */
  async #assertDetached(): Promise<void> {
    if (await this.#service.containerState() !== 'missing') {
      throw new Error('PostgreSQL source container is still present after removal')
    }
    if (await this.#service.volumeExists()) {
      throw new Error('PostgreSQL source volume is still present after removal')
    }
  }

  /**
   * Verify the live stable service against the approved backup version.
   * @param manifest - Recovery point manifest.
   */
  async #verifyService(manifest: PostgresVerification): Promise<void> {
    const ownerUrl = await this.#service.ownerUrl()
    await this.#service.provisionApplicationRole(
      ownerUrl,
      manifest.artifact.appRole ?? MANAGED_APP_ROLE,
      undefined,
      manifest.artifact.schema,
    )
    await this.#verify(ownerUrl, manifest)
  }

  /**
   * Verify schema/security readiness and canonical User/Role data.
   * @param ownerUrl - Administrative owner URL.
   * @param manifest - Recovery point manifest.
   */
  async #verify(ownerUrl: string, manifest: PostgresVerification): Promise<void> {
    const sql = new BunSQL(ownerUrl)
    try {
      await sql.connect()
      const readiness = await DDL.readiness(sql, manifest.artifact)
      if (!readiness.ready) {
        throw new Error(`Restored schema is not ready: ${readiness.discrepancies.join('; ')}`)
      }
      if (manifest.dataDigest !== undefined) {
        const digest = await canonicalDataDigest(sql)
        if (digest !== manifest.dataDigest) {
          throw new Error('Restored canonical User/Role data does not match the backup manifest')
        }
      }
    } finally {
      await sql.close()
    }
  }

  /**
   * Read and validate a backup archive and its sidecar manifest.
   * @param path - Backup archive path.
   * @returns The validated manifest.
   */
  async #readBackup(path: string): Promise<BackupManifest> {
    const manifestPath = `${path}.json`
    const parsed = JSON.parse(await readFile(manifestPath, 'utf8')) as unknown
    const manifest = validateBackupManifest(parsed)
    const digest = await checksum(Bun.file(path))
    assertBackupChecksum(manifest, digest)
    return manifest
  }

  /**
   * Run a Docker command and fail with its stderr.
   * @param args - Command and arguments.
   * @param message - Failure prefix.
   * @returns The command result.
   */
  static async #docker(args: readonly string[], message: string) {
    const [command, ...rest] = args
    const result = await runAsync(command as string, rest)
    if (result.exitCode !== 0) throw new Error(`${message}: ${result.stderr.trim() || result.exitCode}`)
    return result
  }

  /**
   * Remove one disposable container and volume.
   * @param restore - Disposable restore handle.
   */
  async #dispose(restore: Pick<PostgresCandidate, 'container' | 'volume'>): Promise<void> {
    await this.#service.removeContainer(restore.container)
    await this.#service.removeVolume(restore.volume)
  }

}
