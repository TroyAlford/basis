import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Graph } from './Graph'
import type { LoadedRelease } from './Release'
import { loadRelease } from './Release'
import type { MigrationArtifact } from './Schema'

/** Optional already-resolved inputs for the application model loader. */
export interface ApplicationModelOptions {
  /** Already-resolved application Graph. */
  readonly graph?: Graph,
  /** Explicit migration directory, or the application root's `migrations/` by default. */
  readonly migrations?: string,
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
 * This is a pure production loader: it imports the root `graph.ts` and reads an
 * explicit migration directory (the root `migrations/` directory by default).
 * Disposable runtime release preparation belongs to the E2E preparation layer,
 * which passes its resolved directory explicitly.
 * @param root - Application project root.
 * @param options - Optional pre-resolved Graph or explicit migration directory.
 * @returns The resolved application model.
 */
export async function loadApplicationModel(
  root: string,
  options: ApplicationModelOptions = {},
): Promise<ApplicationModel> {
  const graph = options.graph ?? await loadApplicationGraph(root)
  const migrations = options.migrations ?? join(root, 'migrations')
  const release = await loadRelease(migrations, graph)
  const artifact = release.migrations.at(-1)
  if (artifact === undefined) throw new Error('No reviewed database migrations exist')
  return { artifact, graph, migrations, release }
}
