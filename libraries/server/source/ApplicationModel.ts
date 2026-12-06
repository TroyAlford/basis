import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Graph } from './Graph'
import type { LoadedRelease } from './Release'
import { loadRelease } from './Release'
import type { MigrationArtifact } from './Schema'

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
 * Resolve an application's canonical Graph and reviewed migrations.
 *
 * The composition convention is a root `graph.ts` plus a root `migrations/`
 * directory. This is shared by the database CLI and the testing preload so both
 * read the same model and migration history.
 * @param root - Application project root.
 * @returns The resolved application model.
 */
export async function loadApplicationModel(root: string): Promise<ApplicationModel> {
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

  const migrations = join(root, 'migrations')
  const release = await loadRelease(migrations, graph as Graph)
  const artifact = release.migrations.at(-1)
  if (artifact === undefined) throw new Error('No reviewed database migrations exist')
  return { artifact, graph: graph as Graph, migrations, release }
}
