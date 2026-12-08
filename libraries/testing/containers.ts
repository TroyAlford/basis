import { Logger } from 'basis/logger'
import { run } from 'basis/utilities'
import { resolve, sep } from 'node:path'

/** Label marking a Docker resource as owned by a test run. */
const TEST_LABEL = 'basis.test'
/** Label recording the host process that owns the test resource. */
const OWNER_LABEL = 'basis.test.owner'
/** Label recording the installation directory that owns a managed resource. */
const INSTALL_LABEL = 'basis.install'

/** Quiet logger used by housekeeping sweeps so cleanup never adds test noise. */
const quiet = new Logger({ silent: true })

/** One listed Docker resource and the value of the label being read. */
interface ListedResource {
  /** Container id or volume name. */
  readonly id: string,
  /** The requested label value, or an empty string when absent. */
  readonly label: string,
}

/** Whether the fixture sweep has already run in this process. */
let swept = false

/**
 * Docker labels applied to every run-scoped test container.
 * @returns The `docker` label arguments.
 */
export function testContainerLabels(): readonly string[] {
  return [
    '--label', `${TEST_LABEL}=1`,
    '--label', `${OWNER_LABEL}=${process.pid}`,
  ]
}

/**
 * Whether one host process is still alive.
 * @param pid - Host process id.
 * @returns `true` when the process exists.
 */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * Split one tab-separated `--format` row into a resource id and label value.
 * @param line - One output line.
 * @returns The resource id and label value.
 */
function splitRow(line: string): ListedResource {
  const [id = '', label = ''] = line.split('\t')
  return { id, label }
}

/**
 * List containers matching a filter, with one label value per row.
 * @param filter - Docker label filter expression.
 * @param label - Label key to read.
 * @returns The matching containers.
 * @throws {Error} When Docker cannot list containers.
 */
function listContainers(filter: string, label: string): readonly ListedResource[] {
  const format = `{{.ID}}\t{{.Label "${label}"}}`
  const result = run('docker', ['ps', '-a', '--filter', filter, '--format', format], {
    logger: quiet,
  })
  if (result.exitCode !== 0) {
    throw new Error(result.stderr.trim() || `docker ps exited with ${result.exitCode}`)
  }
  return result.lines.map(splitRow)
}

/**
 * List volumes matching a filter, with one label value per row.
 * @param filter - Docker label filter expression.
 * @param label - Label key to read.
 * @returns The matching volumes.
 * @throws {Error} When Docker cannot list volumes.
 */
function listVolumes(filter: string, label: string): readonly ListedResource[] {
  const format = `{{.Name}}\t{{.Label "${label}"}}`
  const result = run('docker', ['volume', 'ls', '--filter', filter, '--format', format], {
    logger: quiet,
  })
  if (result.exitCode !== 0) {
    throw new Error(result.stderr.trim() || `docker volume ls exited with ${result.exitCode}`)
  }
  return result.lines.map(splitRow)
}

/**
 * Whether a path is one root exactly or lives below it.
 * @param candidate - Candidate installation path.
 * @param root - Temp root the current process owns.
 * @returns `true` when the candidate is inside the root.
 */
function within(candidate: string, root: string): boolean {
  const base = resolve(root)
  const path = resolve(candidate)
  return path === base || path.startsWith(`${base}${sep}`)
}

/**
 * Remove one owned container and record a failure without stopping the sweep.
 * @param id - Container id.
 * @param errors - Collected failures.
 */
function removeContainer(id: string, errors: Error[]): void {
  const result = run('docker', ['rm', '-f', '-v', id], { logger: quiet })
  if (result.exitCode !== 0) {
    errors.push(new Error(result.stderr.trim() || `docker rm exited with ${result.exitCode}`))
  }
}

/**
 * Remove one owned volume and record a failure without stopping the sweep.
 * @param name - Volume name.
 * @param errors - Collected failures.
 */
function removeVolume(name: string, errors: Error[]): void {
  const result = run('docker', ['volume', 'rm', '-f', name], { logger: quiet })
  if (result.exitCode !== 0) {
    errors.push(new Error(result.stderr.trim() || `docker volume rm exited with ${result.exitCode}`))
  }
}

/**
 * Throw collected cleanup failures after every independent operation was attempted.
 * @param errors - Collected failures.
 */
function report(errors: readonly Error[]): void {
  if (errors.length > 0) {
    throw new AggregateError(
      errors,
      `Basis: ${errors.length} container cleanup operation(s) failed: ` +
        errors.map(error => error.message).join('; '),
    )
  }
}

/**
 * Remove test containers whose owning test process is gone.
 *
 * A process cannot handle `SIGKILL`, so the next test run removes abandoned
 * labeled containers and their anonymous volumes. Containers owned by a live
 * process are left alone.
 * @throws {Error} When discovery or removal fails.
 */
export function reapDeadOwners(): void {
  const errors: Error[] = []
  let containers: readonly ListedResource[]
  try {
    containers = listContainers(`label=${TEST_LABEL}=1`, OWNER_LABEL)
  } catch (error) {
    throw error instanceof Error ? error : new Error(String(error))
  }
  for (const { id, label } of containers) {
    const pid = Number(label)
    if (Number.isInteger(pid) && pid > 0 && alive(pid)) continue
    removeContainer(id, errors)
  }
  report(errors)
}

/**
 * Remove managed containers and named volumes owned by this run's temp roots.
 *
 * Managed PostgreSQL resources are labeled with the installation root that
 * owns them. A fixture that runs inside a process-private temp root owns every
 * resource installed below that root, so this sweep removes exactly those
 * containers and volumes at teardown — including the named data volume, which
 * `docker rm -v` does not remove on its own.
 *
 * Discovery and removal failures are collected independently. Callers retain
 * the root when this throws so remediation remains possible.
 * @param roots - Temp roots created by the current process.
 * @throws {Error} When discovery or removal fails.
 */
export function reapInstallRoots(roots: readonly string[]): void {
  if (roots.length === 0) return
  const owned = (installation: string): boolean => (
    installation !== '' && roots.some(root => within(installation, root))
  )
  const errors: Error[] = []

  try {
    for (const { id, label } of listContainers(`label=${INSTALL_LABEL}`, INSTALL_LABEL)) {
      if (owned(label)) removeContainer(id, errors)
    }
  } catch (error) {
    errors.push(error instanceof Error ? error : new Error(String(error)))
  }

  try {
    for (const { id, label } of listVolumes(`label=${INSTALL_LABEL}`, INSTALL_LABEL)) {
      if (owned(label)) removeVolume(id, errors)
    }
  } catch (error) {
    errors.push(error instanceof Error ? error : new Error(String(error)))
  }

  report(errors)
}

/**
 * Reclaim test containers abandoned by an earlier run.
 *
 * Runs at most once per process, from the database and browser fixtures.
 * @throws {Error} When discovery or removal fails.
 */
export function reapDeadTestContainers(): void {
  if (swept) return
  swept = true
  reapDeadOwners()
}
