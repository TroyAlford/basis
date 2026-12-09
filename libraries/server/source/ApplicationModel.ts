import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { OwnerDatabase } from './Database'
import type { Graph } from './Graph'
import type { LoadedRelease } from './Release'
import { loadRelease } from './Release'
import type { MigrationArtifact } from './Schema'

/** Optional runtime release generation capabilities for a disposable application. */
export interface ApplicationModelOptions {
  /** Run-scoped directory receiving generated migration artifacts. */
  readonly generatedMigrations?: string,
  /** Already-resolved application Graph. */
  readonly graph?: Graph,
  /** Prepared owner capability used by a runtime release generator. */
  readonly owner?: OwnerDatabase,
}

/** One resolved application database model. */
export interface ApplicationModel {
  /** Final reviewed migration artifact, used for readiness and CLI operations. */
  readonly artifact: MigrationArtifact,
  /** Application physical model. */
  readonly graph: Graph,
  /** Checked-in migrations directory. */
  readonly migrations: string,
  /** Complete ordered reviewed release. */
  readonly release: LoadedRelease,
}

/**
 * Resolve an application's canonical Graph.
 *
 * The composition convention is a root `graph.ts` exporting the Graph as
 * `graph` or the default export.
 * @param root - Application project root.
 * @returns The canonical application Graph.
 */
export async function loadApplicationGraph(root: string): Promise<Graph> {
  const graphPath = join(root, 'graph.ts')
  if (!existsSync(graphPath)) {
    throw new Error(`Expected a Basis application graph at ${graphPath}`)
  }

  const module = await import(pathToFileURL(graphPath).href) as { default?: unknown, graph?: unknown }
  const graph = module.default ?? module.graph
  if (
    typeof graph !== 'object'
    || graph === null
    || typeof (graph as Graph).physicalSchema !== 'function'
  ) {
    throw new Error(`Expected ${graphPath} to default-export or export a Basis Graph`)
  }
  return graph as Graph
}

/**
 * Resolve an application's canonical Graph and reviewed migrations.
 *
 * Static applications use a checked-in root `migrations/` directory. A
 * disposable application may instead provide a root `release.ts` exporting
 * `prepareMigrations(directory, owner)`; the prepared E2E environment supplies
 * a run-scoped directory and owner capability, then loads the generated release
 * through the same manifest/checksum path as a checked-in release.
 * @param root - Application project root.
 * @param options - Optional pre-resolved Graph or runtime release generation.
 * @returns The resolved application model.
 */
export async function loadApplicationModel(
  root: string,
  options: ApplicationModelOptions = {},
): Promise<ApplicationModel> {
  const graph = options.graph ?? await loadApplicationGraph(root)
  let migrations = join(root, 'migrations')
  const releasePath = join(root, 'release.ts')
  if (existsSync(releasePath)) {
    const module = await import(pathToFileURL(releasePath).href) as {
      prepareMigrations?: (directory: string, owner: OwnerDatabase) => Promise<void> | void,
    }
    if (typeof module.prepareMigrations !== 'function') {
      throw new Error(`Expected ${releasePath} to export prepareMigrations(directory, owner)`)
    }
    if (options.generatedMigrations === undefined || options.owner === undefined) {
      throw new Error(
        'Basis: a runtime release requires a run-scoped migrations directory and owner capability',
      )
    }
    await module.prepareMigrations(options.generatedMigrations, options.owner)
    migrations = options.generatedMigrations
  }

  const release = await loadRelease(migrations, graph)
  const artifact = release.migrations.at(-1)
  if (artifact === undefined) throw new Error('No reviewed database migrations exist')
  return { artifact, graph, migrations, release }
}
