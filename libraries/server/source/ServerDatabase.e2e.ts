import { tempDirectory } from 'basis/testing'
import { runAsync } from 'basis/utilities'
import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { startServer } from '../../testing/server'
import { Action, Graph, Security } from './Graph'
import { managedDatabaseIdentity } from './ManagedPostgresService'
import type { MigrationArtifact, PhysicalSchema } from './Schema'
import { artifactChecksum, DDL } from './Schema'

const APP_ROLE = 'basis_app'
const repositoryRoot = join(import.meta.dir, '..', '..', '..')
const publicSecurity = {
  [Action.Create]: Security.Public,
  [Action.Delete]: Security.Public,
  [Action.Read]: Security.Public,
  [Action.Update]: Security.Public,
} as const
const EMPTY_PHYSICAL_SCHEMA: PhysicalSchema = {
  constraints: [],
  extensions: [],
  functions: [],
  grants: [
    {
      grantee: 'PUBLIC',
      kind: 'grant',
      name: 'grant:PUBLIC:schema:public:USAGE',
      object: 'schema',
      privilege: 'USAGE',
      sql: '',
      table: 'public',
    },
    {
      grantee: 'pg_database_owner',
      kind: 'grant',
      name: 'grant:pg_database_owner:schema:public:CREATE',
      object: 'schema',
      privilege: 'CREATE',
      sql: '',
      table: 'public',
    },
    {
      grantee: 'pg_database_owner',
      kind: 'grant',
      name: 'grant:pg_database_owner:schema:public:USAGE',
      object: 'schema',
      privilege: 'USAGE',
      sql: '',
      table: 'public',
    },
  ],
  policies: [],
  roles: [],
  schemas: ['public'],
  tables: [],
  triggers: [],
}

/**
 * Build the initial application Graph.
 * @returns The initial Graph.
 */
function initialGraph(): Graph {
  return new Graph({
    entities: [{
      fields: [{ field: 'label', type: 'String' }],
      name: 'StartupNote',
      security: publicSecurity,
    }],
  })
}

/**
 * Build the upgraded application Graph.
 * @returns The upgraded Graph.
 */
function upgradedGraph(): Graph {
  return new Graph({
    entities: [{
      fields: [
        { field: 'label', type: 'String' },
        { default: 0, field: 'sortOrder', type: 'Number' },
      ],
      name: 'StartupNote',
      security: publicSecurity,
    }],
  })
}

/**
 * Create one throwaway application root with a resolvable Basis package.
 * @returns The application root.
 */
function applicationRoot(): string {
  const root = tempDirectory('basis-database-startup')
  symlinkSync(join(repositoryRoot, 'node_modules'), join(root, 'node_modules'), 'dir')
  return root
}

/**
 * Write the application Graph module.
 * @param root - Application root.
 * @param graph - Graph to export.
 */
function writeGraph(root: string, graph: Graph): void {
  writeFileSync(
    join(root, 'graph.ts'),
    `import { Graph } from 'basis/server'

export default new Graph(${JSON.stringify(graph.toJSON(), null, 2)})
`,
  )
}

/**
 * Write the application server module.
 * @param root - Application root.
 * @param fields - Startup observation fields for this application version.
 */
function writeServer(root: string, fields: readonly string[]): void {
  writeFileSync(
    join(root, 'serve.ts'),
    `import { DDL, HttpVerb, loadRelease, Server } from 'basis/server'
import graph from './graph'

const fields = ${JSON.stringify(fields)}
let startupRows: Record<string, unknown>[] = []

const server = new Server()
  .root(import.meta.dir)
  .graph(graph)
  .database()
  .lifecycle({
    startup: async ({ db }) => {
      startupRows = await db.query('StartupNote', { fields, orderBy: 'label' })
    },
  })
  .api([HttpVerb.Get], 'startup', () => Response.json({
    cwd: process.cwd(),
    install: Bun.env.BASIS_MANAGED_DATABASE_INSTALL,
    rows: startupRows,
  }))
  .api([HttpVerb.Get], 'schema', async (_, { request }) => Response.json(await server.db.asOwner(async owner => {
    if (new URL(request.url).searchParams.has('compact')) {
      const release = await loadRelease('migrations', graph)
      return DDL.compact(owner.sql, release.migrations[0])
    }
    await owner.sql.unsafe(
      \`SET search_path TO \${JSON.stringify(graph.schema)}, public, basis, pg_temp\`,
    ).simple()
    return await DDL.introspect(owner.sql)
  })))
  .api([HttpVerb.Get, HttpVerb.Post], 'notes', async (_params, { db, request }) => {
    if (request.method === HttpVerb.Get) {
      return Response.json(await db.query('StartupNote', { fields, orderBy: 'label' }))
    }
    const body = await request.json() as { label?: string }
    const label = body.label ?? ''
    return Response.json(await db.create('StartupNote', { label, name: label }))
  })
  .start({
    hmr: false,
    hostname: '127.0.0.1',
    port: Number(Bun.env.PORT),
    version: Bun.env.APP_VERSION ?? 'test',
  })

await server.ready()
process.stdout.write('ready\\n')
`,
  )
}

/**
 * Write one reviewed migration directory.
 * @param root - Application root.
 * @param artifacts - Ordered artifacts.
 * @param versions - Ordered manifest filenames.
 */
function writeMigrations(root: string, artifacts: readonly MigrationArtifact[], versions: readonly string[]): void {
  const directory = join(root, 'migrations')
  mkdirSync(directory, { recursive: true })
  versions.forEach((version, index) => {
    const artifact = artifacts[index]
    if (artifact === undefined) throw new Error(`missing migration artifact ${index}`)
    writeFileSync(join(directory, `${version}.json`), `${JSON.stringify(artifact, null, 2)}\n`)
  })
  writeFileSync(join(directory, 'manifest.json'), `${JSON.stringify({
    migrations: versions.map(version => `${version}.json`),
    version: 'server-database-e2e',
  }, null, 2)}\n`)
}

/**
 * Generate the reviewed initial artifact from the canonical empty catalog.
 * @param initial - Initial Graph.
 * @returns The reviewed initial artifact.
 */
function prepareInitialArtifact(initial: Graph): MigrationArtifact {
  return DDL.review(DDL.plan({
    actual: EMPTY_PHYSICAL_SCHEMA,
    appRole: APP_ROLE,
    desired: initial,
    superuser: true,
  }), {
    appRole: APP_ROLE,
    schema: initial.schema,
    superuser: true,
    version: '0001-initial',
  })
}

/**
 * Generate the reviewed upgrade artifact from the live schema reported by the
 * installed application.
 * @param actual - Live physical schema returned by the server.
 * @param initial - Initial Graph.
 * @param upgraded - Upgraded Graph.
 * @param initialArtifact - Applied initial artifact.
 * @returns The reviewed upgrade artifact.
 */
function prepareUpgradeArtifact(
  actual: PhysicalSchema,
  initial: Graph,
  upgraded: Graph,
  initialArtifact: MigrationArtifact,
): MigrationArtifact {
  const upgradePlan = DDL.plan({
    actual,
    appRole: APP_ROLE,
    desired: upgraded,
    previous: initial,
    previousPhysical: initialArtifact.expected,
    superuser: true,
  })
  return DDL.review(upgradePlan, {
    appRole: APP_ROLE,
    resolutions: upgradePlan.operations
      .filter(operation => operation.risk === 'data')
      .map(operation => ({
        approved: true,
        operationId: operation.id,
        reason: 'Reviewed column default.',
        sql: operation.sql,
      })),
    schema: upgraded.schema,
    superuser: true,
    version: '0002-upgrade',
  })
}

/**
 * Build a reviewed upgrade whose first operation fails after checksum review.
 * @param actual - Live physical schema of the successful baseline.
 * @param initial - Initial Graph.
 * @param upgraded - Upgraded Graph.
 * @param initialArtifact - Applied initial artifact.
 * @returns The reviewed failing upgrade artifact.
 */
function failingUpgradeArtifact(
  actual: PhysicalSchema,
  initial: Graph,
  upgraded: Graph,
  initialArtifact: MigrationArtifact,
): MigrationArtifact {
  const reviewed = prepareUpgradeArtifact(actual, initial, upgraded, initialArtifact)
  const [first] = reviewed.operations
  if (first === undefined) throw new Error('expected at least one migration operation')
  const operations = [
    { ...first, sql: 'SELECT * FROM "BasisMissingMigrationTable"' },
    ...reviewed.operations.slice(1),
  ]
  const failing = {
    ...reviewed,
    operations,
    version: '0002-failing',
  }
  return {
    ...failing,
    checksum: artifactChecksum(failing),
  }
}

/**
 * Read retained backup files for one installation.
 * @param root - Application root.
 * @returns Backup file names.
 */
function backups(root: string): string[] {
  const directory = join(root, '.basis', 'backups')
  return existsSync(directory) ? readdirSync(directory).sort() : []
}

/**
 * Read candidate release volumes for one managed installation.
 * @param root - Application installation root.
 * @returns Candidate volume names.
 */
async function candidateVolumes(root: string): Promise<string[]> {
  const result = await runAsync('docker', [
    'volume', 'ls',
    '--filter', `label=basis.database=${managedDatabaseIdentity(root)}`,
    '--format', '{{.Name}}',
  ])
  return result.lines.filter(name => name.startsWith('basis-release-volume-')).sort()
}

/**
 * Remove every managed container and volume owned by one throwaway application
 * root, including retained release candidates and recovery volumes.
 * @param root - Application root.
 */
async function removeService(root: string): Promise<void> {
  const identity = managedDatabaseIdentity(root)
  const containers = await runAsync('docker', [
    'ps', '-aq', '--filter', `label=basis.database=${identity}`,
  ])
  for (const container of containers.lines) {
    await runAsync('docker', ['rm', '-f', container]).catch(() => undefined)
  }
  const volumes = await runAsync('docker', [
    'volume', 'ls', '-q', '--filter', `label=basis.database=${identity}`,
  ])
  for (const volume of volumes.lines) {
    await runAsync('docker', ['volume', 'rm', '-f', volume]).catch(() => undefined)
  }
}

test('ordinary Server.start initializes an empty managed database', async () => {
  const root = applicationRoot()
  const initial = initialGraph()
  try {
    const initialArtifact = prepareInitialArtifact(initial)
    writeGraph(root, initial)
    writeServer(root, ['label'])
    writeMigrations(root, [initialArtifact], ['0001-initial'])

    const first = await startServer({
      cwd: root,
      entry: './serve.ts',
      env: { APP_VERSION: 'v1', BASIS_MANAGED_DATABASE_INSTALL: root },
    })
    try {
      expect(await (await fetch(`${first.url}/api/startup`)).json()).toEqual({
        cwd: root,
        install: root,
        rows: [],
      })
      const created = await fetch(`${first.url}/api/notes`, {
        body: JSON.stringify({ label: 'preserved' }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      })
      expect(created.status).toBe(200)
    } finally {
      await first.stop()
    }

    const scheduled = join(root, '.basis', 'scheduled-backups')
    const archives = readdirSync(scheduled).filter(file => file.endsWith('.dump'))
    expect(archives).toHaveLength(1)
    expect(existsSync(join(scheduled, archives[0] + '.json'))).toBe(true)
    const backupsBefore = backups(root)
    const candidatesBefore = await candidateVolumes(root)
    const second = await startServer({
      cwd: root,
      entry: './serve.ts',
      env: { APP_VERSION: 'v1', BASIS_MANAGED_DATABASE_INSTALL: root },
    })
    try {
      expect(await (await fetch(`${second.url}/api/startup`)).json()).toMatchObject({
        cwd: root,
        install: root,
        rows: [{ label: 'preserved' }],
      })
    } finally {
      await second.stop()
    }

    expect(backups(root)).toEqual(backupsBefore)
    expect(readdirSync(scheduled).filter(file => file.endsWith('.dump'))).toEqual(archives)
    expect(await candidateVolumes(root)).toEqual(candidatesBefore)
  } finally {
    await removeService(root)
  }
}, 30_000)

test('ordinary Server.start applies a reviewed upgrade and reuses a current database', async () => {
  const root = applicationRoot()
  const initial = initialGraph()
  const upgraded = upgradedGraph()
  try {
    const initialArtifact = prepareInitialArtifact(initial)
    writeGraph(root, initial)
    writeServer(root, ['label'])
    writeMigrations(root, [initialArtifact], ['0001-initial'])

    const first = await startServer({
      cwd: root,
      entry: './serve.ts',
      env: { APP_VERSION: 'v1', BASIS_MANAGED_DATABASE_INSTALL: root },
    })
    try {
      expect(await (await fetch(`${first.url}/api/startup`)).json()).toMatchObject({ rows: [] })
      const created = await fetch(`${first.url}/api/notes`, {
        body: JSON.stringify({ label: 'preserved' }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      })
      expect(created.status).toBe(200)
      const actual = await (await fetch(`${first.url}/api/schema`)).json() as PhysicalSchema
      const compacted = await (await fetch(`${first.url}/api/schema?compact`)).json() as MigrationArtifact
      expect(compacted.legacyChecksum).toBe(initialArtifact.checksum)
      expect(compacted.expected).toBeUndefined()
      const upgradeArtifact = prepareUpgradeArtifact(actual, initial, upgraded, initialArtifact)
      writeGraph(root, upgraded)
      writeServer(root, ['label', 'sortOrder'])
      writeMigrations(root, [compacted, upgradeArtifact], ['0001-initial', '0002-upgrade'])

      await expect(startServer({
        cwd: root,
        entry: './serve.ts',
        env: { APP_VERSION: 'v2', BASIS_MANAGED_DATABASE_INSTALL: root },
      })).rejects.toThrow(/already owned by process/iu)

      expect(await (await fetch(`${first.url}/api/schema`)).json()).toEqual(actual)
      expect(await (await fetch(`${first.url}/api/notes`)).json()).toEqual([
        { label: 'preserved' },
      ])
    } finally {
      await first.stop()
    }

    const second = await startServer({
      cwd: root,
      entry: './serve.ts',
      env: { APP_VERSION: 'v2', BASIS_MANAGED_DATABASE_INSTALL: root },
    })
    try {
      expect(await (await fetch(`${second.url}/api/startup`)).json()).toMatchObject({
        rows: [{ label: 'preserved', sortOrder: 0 }],
      })
    } finally {
      await second.stop()
    }

    const backupsBefore = backups(root)
    const candidatesBefore = await candidateVolumes(root)
    expect(backupsBefore.length).toBeGreaterThan(0)

    const third = await startServer({
      cwd: root,
      entry: './serve.ts',
      env: { APP_VERSION: 'v2', BASIS_MANAGED_DATABASE_INSTALL: root },
    })
    try {
      expect(await (await fetch(`${third.url}/api/startup`)).json()).toMatchObject({
        rows: [{ label: 'preserved', sortOrder: 0 }],
      })
    } finally {
      await third.stop()
    }

    expect(backups(root)).toEqual(backupsBefore)
    expect(await candidateVolumes(root)).toEqual(candidatesBefore)
  } finally {
    await removeService(root)
  }
}, 30_000)

test('invalid migration history fails readiness before serving the application', async () => {
  const root = applicationRoot()
  try {
    writeGraph(root, initialGraph())
    writeServer(root, ['label'])
    mkdirSync(join(root, 'migrations'), { recursive: true })
    writeFileSync(join(root, 'migrations', 'manifest.json'), `${JSON.stringify({
      migrations: ['missing.json'],
      version: 'invalid-history',
    }, null, 2)}\n`)

    await expect(startServer({
      cwd: root,
      entry: './serve.ts',
      env: { BASIS_MANAGED_DATABASE_INSTALL: root },
    })).rejects.toThrow(/missing\.json|ENOENT|migration/iu)
  } finally {
    await removeService(root)
  }
})

test('failed upgrade migration preserves the prior release and restarts the old application', async () => {
  const root = applicationRoot()
  const initial = initialGraph()
  const upgraded = upgradedGraph()
  try {
    const initialArtifact = prepareInitialArtifact(initial)
    writeGraph(root, initial)
    writeServer(root, ['label'])
    writeMigrations(root, [initialArtifact], ['0001-initial'])

    const baseline = await startServer({
      cwd: root,
      entry: './serve.ts',
      env: { APP_VERSION: 'v1', BASIS_MANAGED_DATABASE_INSTALL: root },
    })
    let actual: PhysicalSchema
    try {
      expect(await (await fetch(`${baseline.url}/api/startup`)).json()).toMatchObject({ rows: [] })
      const created = await fetch(`${baseline.url}/api/notes`, {
        body: JSON.stringify({ label: 'preserved' }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      })
      expect(created.status).toBe(200)
      actual = await (await fetch(`${baseline.url}/api/schema`)).json() as PhysicalSchema
    } finally {
      await baseline.stop()
    }

    const failing = failingUpgradeArtifact(actual, initial, upgraded, initialArtifact)
    writeGraph(root, upgraded)
    writeServer(root, ['label', 'sortOrder'])
    writeMigrations(root, [initialArtifact, failing], ['0001-initial', '0002-failing'])

    await expect(startServer({
      cwd: root,
      entry: './serve.ts',
      env: { APP_VERSION: 'v2', BASIS_MANAGED_DATABASE_INSTALL: root },
    })).rejects.toThrow(/BasisMissingMigrationTable|missing relation|exited before ready/iu)

    expect(existsSync(join(root, '.basis', 'database', 'release-failure.json'))).toBe(true)
    expect(await candidateVolumes(root)).toEqual([])

    writeGraph(root, initial)
    writeServer(root, ['label'])
    writeMigrations(root, [initialArtifact], ['0001-initial'])
    const recovered = await startServer({
      cwd: root,
      entry: './serve.ts',
      env: { APP_VERSION: 'v1', BASIS_MANAGED_DATABASE_INSTALL: root },
    })
    try {
      expect(await (await fetch(`${recovered.url}/api/startup`)).json()).toMatchObject({
        rows: [{ label: 'preserved' }],
      })
    } finally {
      await recovered.stop()
    }
  } finally {
    await removeService(root)
  }
}, 30_000)
