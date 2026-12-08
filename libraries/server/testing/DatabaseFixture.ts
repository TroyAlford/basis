import { createHash, randomUUID } from 'node:crypto'
import { preparedE2E } from '../../testing/e2eEnvironment'
import { tempDirectory } from '../../testing/tempDirectory'
import { runAsActor } from '../source/ActorContext'
import type { DatabaseTransaction, OwnerDatabase } from '../source/Database'
import { databaseOperations as canonicalDatabaseOperations, PostgresDatabase, quoteIdentifier, RollbackSignal, runOwnerScope } from '../source/Database'
import type { EntityDefinitions } from '../source/EntityDefinitions'
import { Graph } from '../source/Graph'
import { installSchema } from './Schema'

/** The Note entity fixture used by ordinary database tests. */
export {
  accountDefinition,
  articleDefinition,
  fixtureGraph,
  fixtureRows,
  noteDefinition,
  numberRowDefinition,
  queryRowDefinition,
  sharedEntities,
  userDefinition,
} from '../../../testing/e2e/graph'
import { FIXTURE_APP_ROLE, FIXTURE_SCHEMA, fixtureGraph, sharedEntities } from '../../../testing/e2e/graph'

/** Schema installation options for a custom-Graph fixture. */
export interface FixtureSchemaOptions {
  /** Restricted application role whose RLS policies should be installed. */
  readonly appRole?: string,
  /** Canonical Graph whose security policies should be installed. */
  readonly graph?: Graph,
}

/** Options for a custom-Graph actor-aware database fixture. */
export interface DatabaseTestOptions {
  /** Commit an owner proof instead of rolling it back. Internal proof option. */
  readonly commit?: boolean,
  /** Entity definitions for an owner proof. Internal proof option. */
  readonly entities?: EntityDefinitions,
  /** Allocate a disposable unique schema for an owner proof. Internal proof option. */
  readonly fresh?: boolean,
  /** Consumer Graph to install with Basis's restricted fixture role. */
  readonly graph?: Graph,
  /** Run the proof through the owner role instead of the app role. Internal proof option. */
  readonly owner?: boolean,
  /** Seed or prepare data as the trusted owner before entering the app role. */
  readonly setup?: (database: DatabaseContext) => Promise<void>,
}

/** The one shared-fixture transaction context. */
export type DatabaseContext = Omit<OwnerDatabase, 'sql'> & {
  /** Run work with explicit owner privileges inside the fixture transaction. */
  asOwner: <T>(work: (database: OwnerDatabase) => Promise<T>) => Promise<T>,
  /** Entity definitions fixed for this fixture scope. */
  readonly entities: EntityDefinitions,
  /** Installation whose managed service is shared with the run. */
  readonly install: string,
  /** Schema fixed for this fixture scope. */
  readonly schema: string,
  /** Reserved transaction connection already scoped to the app role. */
  readonly sql: DatabaseTransaction,
}

/** Fixture orchestration around one canonical database capability. */
interface FixtureContextOptions {
  /** Explicit owner elevation implementation owned by the fixture scope. */
  readonly asOwner?: <T>(work: (database: OwnerDatabase) => Promise<T>) => Promise<T>,
}

/** The canonical operations exposed by one fixture database scope. */
type DatabaseOperations = Omit<OwnerDatabase, 'sql'> & {
  /** Callable Graph transaction capability. */
  readonly sql: DatabaseTransaction,
}

/**
 * Bind the canonical database operations to one narrow fixture projection.
 * @param database - Canonical database capability.
 * @returns Already-bound canonical operations.
 */
function databaseOperations(database: PostgresDatabase): DatabaseOperations {
  const operations = canonicalDatabaseOperations(database)
  return {
    create: operations.create,
    delete: operations.delete,
    edit: operations.edit,
    query: operations.query,
    get sql(): DatabaseTransaction {
      return database.sql as DatabaseTransaction
    },
    tx: operations.tx,
    upsert: operations.upsert,
  }
}

/**
 * Expose canonical database operations plus fixture-only orchestration.
 * @param database - Canonical database capability.
 * @param schema - Schema fixed for this fixture scope.
 * @param install - Installation whose managed service is shared with the run.
 * @param options - Fixture-only owner elevation.
 * @returns The consumer-facing fixture context.
 */
function fixtureContext(
  database: PostgresDatabase,
  schema: string,
  install: string,
  options: FixtureContextOptions = {},
): DatabaseContext {
  const operations = databaseOperations(database)
  const context: DatabaseContext = {
    get asOwner() {
      return options.asOwner ?? (<T>(work: (owner: OwnerDatabase) => Promise<T>) => (
        work(databaseOperations(database))
      ))
    },
    create: operations.create,
    delete: operations.delete,
    edit: operations.edit,
    get entities() {
      const entities = database.entities
      if (!entities) throw new Error('No entity definitions are configured for this database')
      return entities
    },
    get install() {
      return install
    },
    query: operations.query,
    get schema() {
      return schema
    },
    get sql() {
      return operations.sql
    },
    tx: operations.tx,
    upsert: operations.upsert,
  }
  return context
}

/** A started in-process database fixture. */
export interface DatabaseFixture {
  /** The canonical database connected to the shared managed service. */
  readonly database: PostgresDatabase,
  /** Entity definitions attached to the shared database. */
  readonly entities: EntityDefinitions,
  /** Fixture schema installed once by the canonical migrations. */
  readonly fixtureSchema: string,
  /** Installation whose managed service is shared. */
  readonly install: string,
  /** Resolve or create the schema for one exact entity definition set. */
  readonly schemaFor: (entities: EntityDefinitions, options?: FixtureSchemaOptions) => Promise<string>,
  /** Managed service name used for activity evidence. */
  readonly service: string,
}

/** Cached fixture backed by the canonical prepared E2E service. */
let sharedFixture: Promise<DatabaseFixture> | null = null

/** Stable installation identity shared by internal application fixtures. */
let serverInstall: string | null = null

/**
 * The stable installation identity shared by internal application fixtures.
 * @returns The fixture installation path.
 */
export function databaseInstall(): string {
  serverInstall ??= tempDirectory('app-server')
  return serverInstall
}

/**
 * Acquire the run-wide database fixture over the canonical prepared service.
 * @param label - Short caller label retained for diagnostics.
 * @returns The shared running fixture.
 */
async function databaseFixture(label: string): Promise<DatabaseFixture> {
  if (!sharedFixture) sharedFixture = startSharedFixture(label)
  return await sharedFixture
}

/**
 * Build the fixture projection over the canonical prepared E2E service.
 * @param label - Short caller label retained for diagnostics.
 * @returns The shared fixture projection.
 */
async function startSharedFixture(label: string): Promise<DatabaseFixture> {
  const environment = preparedE2E()
  const database = environment.ownerDatabase
  const schemas = new Map<string, Promise<string>>()
  const schemaFor = (
    entities: EntityDefinitions,
    options: FixtureSchemaOptions = {},
  ): Promise<string> => {
    const schema = assertTestSchema(fixtureSchemaName(entities, options.appRole, options.graph))
    let pending = schemas.get(schema)
    if (!pending) {
      pending = ensureSchema(database, schema, entities, options)
      schemas.set(schema, pending)
      void pending.catch(() => schemas.delete(schema))
    }
    return pending
  }
  const fixture: DatabaseFixture = {
    database,
    entities: sharedEntities,
    fixtureSchema: FIXTURE_SCHEMA,
    install: environment.service.installation,
    schemaFor,
    service: environment.service.containerName,
  }
  await fixture.schemaFor(sharedEntities)
  void label
  return fixture
}

/**
 * Run work inside the shared fixture transaction.
 * @param fixture - Running database fixture.
 * @param actor - Verified actor identity, or null for anonymous.
 * @param owner - Whether the work runs in the owner role.
 * @param options - Custom Graph, setup, and internal proof options.
 * @param work - Work using the fixture context.
 * @returns The work result after rollback.
 */
async function runFixtureTransaction<T>(
  fixture: DatabaseFixture,
  actor: string | null,
  owner: boolean,
  options: DatabaseTestOptions,
  work: (database: DatabaseContext) => Promise<T>,
): Promise<T> {
  const fresh = owner && options.fresh === true
  const appRole = FIXTURE_APP_ROLE
  let entities: EntityDefinitions
  let schema: string
  if (owner) {
    entities = options.entities ?? fixture.entities
    schema = fresh ? committedSchemaName() : await fixture.schemaFor(entities)
  } else {
    const custom = options.graph !== undefined || options.entities !== undefined
    entities = options.entities ?? options.graph?.definitions ?? fixtureGraph.definitions
    schema = custom
      ? await fixture.schemaFor(entities, { appRole, graph: options.graph })
      : fixture.fixtureSchema
  }
  if (fresh) {
    await fixture.database.sql.unsafe(`create schema ${quoteIdentifier(schema)}`).simple()
  }
  return runAsActor({ id: actor }, async () => {
    try {
      try {
        const completed = await fixture.database.sql.begin(async transaction => {
          let appRoleActive = false
          let ownerActive = false
          const assertRestricted = (): void => {
            if (ownerActive) {
              throw new Error('Ordinary database access is unavailable during fixture owner elevation')
            }
          }
          const database = new PostgresDatabase({
            entities,
            ...(owner ? {} : { guard: assertRestricted }),
            transaction,
          })
          const asOwner = async <Result>(
            ownerWork: (owner: OwnerDatabase) => Promise<Result>,
          ): Promise<Result> => await runOwnerScope({
            appRole,
            appRoleActive,
            assertRestricted,
            entities: database.entities,
            isOwnerActive: () => ownerActive,
            setOwnerActive: active => {
              ownerActive = active
            },
            transaction,
          }, ownerWork)
          try {
            await database.connect()
            await transaction.unsafe(
              `set local search_path to ${quoteIdentifier(schema)}${owner ? '' : ', public, basis, pg_temp'}`,
            ).simple()
            if (owner) await transaction.unsafe('reset role').simple()
            const context = fixtureContext(database, schema, fixture.install, { asOwner })
            if (!owner) {
              await options.setup?.(context)
              await transaction.unsafe(`set local role ${quoteIdentifier(appRole)}`).simple()
              appRoleActive = true
              await database.connect()
            }
            return {
              result: owner && options.commit
                ? await work(context)
                : await (database.sql as DatabaseTransaction).test(() => work(context)),
            }
          } finally {
            await database.close()
          }
        })
        return completed.result
      } catch (error) {
        if (error instanceof RollbackSignal) return error.value as T
        throw error
      }
    } finally {
      if (fresh) {
        await fixture.database.sql.unsafe(`drop schema if exists ${quoteIdentifier(schema)} cascade`)
          .simple().catch(() => undefined)
      }
    }
  })
}

export function withDatabase<T>(
  label: string,
  callback: (database: DatabaseContext) => Promise<T>,
  options?: DatabaseTestOptions,
): Promise<T>
export function withDatabase<T>(
  label: string,
  actor: string | null,
  callback: (database: DatabaseContext) => Promise<T>,
  options?: DatabaseTestOptions,
): Promise<T>
/**
 * Run one scoped callback inside the shared fixture transaction.
 * @param label - Fixture acquisition label.
 * @param actorOrCallback - Verified actor identity or the scoped callback.
 * @param callbackOrOptions - Scoped callback or callback options.
 * @param maybeOptions - Options for the actor overload.
 * @returns The callback result after rollback.
 */
export async function withDatabase<T>(
  label: string,
  actorOrCallback: string | null | ((database: DatabaseContext) => Promise<T>),
  callbackOrOptions?: ((database: DatabaseContext) => Promise<T>) | DatabaseTestOptions,
  maybeOptions: DatabaseTestOptions = {},
): Promise<T> {
  const inline = typeof actorOrCallback === 'function'
  const actor = inline ? null : actorOrCallback
  const callback = inline
    ? actorOrCallback
    : callbackOrOptions as (database: DatabaseContext) => Promise<T>
  const options = inline
    ? (callbackOrOptions as DatabaseTestOptions | undefined) ?? {}
    : maybeOptions
  const owner = inline || options.owner === true || options.commit === true
  const fixture = await databaseFixture(label)
  return await runFixtureTransaction(fixture, actor, owner, options, callback)
}

/**
 * Ensure the cached schema exists and contains the requested definitions.
 * @param database - Connected fixture pool.
 * @param schema - Stable schema name.
 * @param entities - Canonical definitions.
 * @param options - Schema installation options.
 * @returns The schema identifier once initialization is complete.
 */
async function ensureSchema(
  database: PostgresDatabase,
  schema: string,
  entities: EntityDefinitions,
  options: FixtureSchemaOptions = {},
): Promise<string> {
  assertTestSchema(schema)
  const appRole = options.appRole
  if (appRole !== undefined) await ensureApplicationRole(database, appRole)
  await database.tx(async sql => {
    await sql`
      SELECT PG_ADVISORY_XACT_LOCK(HASHTEXT('basis.test.schema'))
    `
    const present = await sql<{ present: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = ${schema}) AS present
    `
    if (present[0]?.present) return

    await sql.unsafe(`create schema ${quoteIdentifier(schema)}`).simple()
    await sql.unsafe(`set local search_path to ${quoteIdentifier(schema)}, public, basis, pg_temp`).simple()
    const desired = options.graph === undefined
      ? entities
      : new Graph({ ...options.graph.toJSON(), schema })
    await installSchema(sql, desired, {
      appRole,
      schema,
      superuser: appRole === undefined ? undefined : true,
      version: `fixture:${schema}`,
    })
    if (appRole !== undefined) {
      await sql.unsafe(
        `grant usage on schema ${quoteIdentifier(schema)} to ${quoteIdentifier(appRole)}`,
      ).simple()
      await sql.unsafe(
        `grant select, insert, update, delete on all tables in schema ${quoteIdentifier(schema)} ` +
        `to ${quoteIdentifier(appRole)}`,
      ).simple()
    }
  })
  return schema
}

/** Roles already created or normalized by this fixture process. */
const ensuredApplicationRoles = new Map<string, Promise<void>>()

/**
 * Ensure the restricted role used by the fixture graph exists once.
 * @param database - Connected fixture pool.
 * @param roleName - Application role to create or normalize.
 * @returns A promise that settles once the role is ready.
 */
async function ensureApplicationRole(
  database: PostgresDatabase,
  roleName = FIXTURE_APP_ROLE,
): Promise<void> {
  let pending = ensuredApplicationRoles.get(roleName)
  if (!pending) {
    pending = createApplicationRole(database, roleName)
    ensuredApplicationRoles.set(roleName, pending)
    void pending.catch(() => ensuredApplicationRoles.delete(roleName))
  }
  return pending
}

/**
 * Create or normalize one application role.
 * @param database - Connected fixture pool.
 * @param roleName - Application role to create or normalize.
 */
async function createApplicationRole(database: PostgresDatabase, roleName: string): Promise<void> {
  const role = quoteIdentifier(roleName)
  await database.sql.unsafe(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${roleName}') THEN
        CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
          NOINHERIT NOBYPASSRLS;
      ELSE
        ALTER ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
          NOINHERIT NOBYPASSRLS;
      END IF;
    END $$;
  `).simple()
}

/**
 * Derive the schema name for one exact entity definition set.
 * @param entities - Canonical definitions.
 * @param appRole - Restricted application role, when policies are installed.
 * @param graph - Canonical Graph whose security should be installed.
 * @returns A stable schema identifier.
 */
function fixtureSchemaName(entities: EntityDefinitions, appRole?: string, graph?: Graph): string {
  const hash = createHash('sha256')
    .update(
      `${entities.ddl.join('\n')}\nreviewed-install-v1\n${appRole ?? ''}\n` +
      `${graph ? JSON.stringify(graph.toJSON()) : ''}`,
    )
    .digest('hex')
    .slice(0, 16)
  return `basis_fixture_${hash}`
}

/** Schemas Basis never creates through test schema registration. */
const RESERVED_SCHEMAS = new Set([
  'basis',
  'public',
  'pg_catalog',
  'information_schema',
  'pg_temp',
  'pg_toast',
])

/**
 * Fail closed before any test schema registration can claim a reserved schema.
 * @param schema - Proposed test schema.
 * @returns The same schema when it is safe to create.
 * @throws {Error} When the schema is reserved or PostgreSQL-owned.
 */
function assertTestSchema(schema: string): string {
  const normalized = schema.toLowerCase()
  if (RESERVED_SCHEMAS.has(normalized) || normalized.startsWith('pg_')) {
    throw new Error(`Test schema registration refuses reserved schema "${schema}"`)
  }
  return schema
}

/**
 * Create a unique per-proof schema name.
 * @returns A safe schema identifier.
 */
function committedSchemaName(): string {
  return assertTestSchema(`basis_test_${randomUUID().replaceAll('-', '')}`)
}
