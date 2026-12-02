import type { SQL as BunSQL } from 'bun'
import { checksum } from '../../utilities'

/** The category of one physical schema object. */
export type PhysicalKind =
  | 'check' | 'constraint' | 'extension' | 'function' | 'grant' | 'index' | 'policy'
  | 'role' | 'row-security' | 'schema' | 'table' | 'trigger'

/** One typed physical column. */
export interface PhysicalColumn {
  /** Column default expression, when present. */
  readonly default?: string | null,
  /** Stable column name. */
  readonly name: string,
  /** Whether the column accepts NULL. */
  readonly nullable: boolean,
  /** Whether this column is the table's primary key. */
  readonly primaryKey: boolean,
  /** Physical SQL type. */
  readonly sqlType: string,
}

/** One typed physical index. */
export interface PhysicalIndex {
  /** Indexed columns, when compiled from the canonical model. */
  readonly columns?: readonly string[],
  /** Complete catalog definition, when introspected. */
  readonly definition?: string,
  /** Index access method (`btree`, `gin`, ...). */
  readonly method?: string,
  /** Index name. */
  readonly name: string,
  /** Whether each key column uses PostgreSQL's default operator class. */
  readonly operatorClassDefaults?: readonly boolean[],
  /** Operator classes for key columns, when known. */
  readonly operatorClasses?: readonly string[],
  /** Whether the index is owned by a declarative constraint. */
  readonly review?: boolean,
  /** Complete create-index SQL when compiled from a desired model. */
  readonly sql: string,
  /** Owning table name. */
  readonly table: string,
  /** Whether the index is unique. */
  readonly unique?: boolean,
  /** Whether the catalog index is valid. */
  readonly valid?: boolean,
}

/** One typed physical constraint. */
export interface PhysicalConstraint {
  /** FK local column, when this is a foreign key. */
  readonly column?: string,
  /** Complete catalog definition, when introspected. */
  readonly definition?: string,
  /** Constraint name. */
  readonly name: string,
  /** Complete add-constraint SQL. */
  readonly sql: string,
  /** Owning table name. */
  readonly table: string,
  /** FK target table, when this is a foreign key. */
  readonly target?: string,
  /** FK target column, when this is a foreign key. */
  readonly targetColumn?: string,
}

/** One typed physical check constraint. */
export interface PhysicalCheck {
  /** Checked column for a named enum check. */
  readonly column?: string,
  /** Complete catalog definition, when introspected. */
  readonly definition?: string,
  /** Constraint name. */
  readonly name: string,
  /** Complete add-constraint SQL, when compiled from the canonical model. */
  readonly sql?: string,
  /** Canonical allowed values for a named enum check. */
  readonly values?: readonly string[],
}

/** One typed physical table. */
export interface PhysicalTable {
  /** Table-level check constraints. */
  readonly checks?: readonly PhysicalCheck[],
  /** Typed columns. */
  readonly columns: readonly PhysicalColumn[],
  /** Whether RLS is forced for this table. */
  readonly forceRowSecurity?: boolean,
  /** Indexes owned by the table. */
  readonly indexes: readonly PhysicalIndex[],
  /** Table name, qualified with `basis.` for internal tables. */
  readonly name: string,
  /** Primary-key columns. */
  readonly primaryKey: readonly string[],
  /** Whether RLS is enabled for this table. */
  readonly rowSecurity?: boolean,
  /** Complete create-table SQL. */
  readonly sql: string,
}

/** One typed function or function group. */
export interface PhysicalFunction {
  /** Lifecycle function body for definition reconciliation. */
  readonly body?: string,
  /** Complete catalog definition, when introspected. */
  readonly definition?: string,
  /** Whether this is a lifecycle function. */
  readonly lifecycle?: boolean,
  /** Stable object name. */
  readonly name: string,
  /** Required PostgreSQL function names for this compiled object. */
  readonly required: readonly string[],
  /** Function search_path setting. */
  readonly searchPath?: string,
  /** Whether the function is security definer. */
  readonly securityDefiner?: boolean,
  /** Function identity argument signature. */
  readonly signature?: string,
  /** Complete function DDL. */
  readonly sql: string,
}

/** One typed trigger. */
export interface PhysicalTrigger {
  /** Trigger columns, when declared. */
  readonly columns?: readonly string[],
  /** Whether this is a constraint trigger. */
  readonly constraint?: boolean,
  /** Whether this is deferrable. */
  readonly deferrable?: boolean,
  /** Complete catalog definition, when introspected. */
  readonly definition?: string,
  /** Whether the trigger is enabled. */
  readonly enabled?: string,
  /** Trigger function name. */
  readonly functionName?: string,
  /** Whether initially deferred. */
  readonly initDeferred?: boolean,
  /** Trigger name. */
  readonly name: string,
  /** Complete create-trigger SQL. */
  readonly sql: string,
  /** Owning table. */
  readonly table: string,
  /** PostgreSQL trigger type bitmask. */
  readonly type?: number,
}

/** One typed row-level policy. */
export interface PhysicalPolicy {
  /** SQL command the policy applies to. */
  readonly command?: string,
  /** Policy definition, when introspected. */
  readonly definition?: string,
  /** Policy name. */
  readonly name: string,
  /** Whether the policy is permissive or restrictive. */
  readonly permissive?: string,
  /** Roles the policy applies to. */
  readonly roles?: readonly string[],
  /** Complete create-policy SQL. */
  readonly sql: string,
  /** Owning table. */
  readonly table: string,
}

/** One typed physical grant or revoke statement. */
export interface PhysicalGrant {
  /** Function name for function grants. */
  readonly function?: string,
  /** Grant name used for lookup; revoke entries point at this grant. */
  readonly grantName?: string,
  /** Grantee role name. */
  readonly grantee?: string,
  /** Whether this is a grant or a revoke statement. */
  readonly kind?: 'grant' | 'revoke',
  /** Stable object name. */
  readonly name: string,
  /** Object family. */
  readonly object?: 'function' | 'schema' | 'table',
  /** Privilege name. */
  readonly privilege?: string,
  /** Complete grant or revoke SQL. */
  readonly sql: string,
  /** Optional schema or table target. */
  readonly table?: string,
}

/** One graph-managed role row. */
export interface PhysicalRole {
  /** Optional role description. */
  readonly description?: string,
  /** Stable canonical UUID identity. */
  readonly id: string,
  /** Mutable human-readable role name. */
  readonly name: string,
}

/** One typed physical schema snapshot. */
export interface PhysicalSchema {
  /** Constraints. */
  readonly constraints: readonly PhysicalConstraint[],
  /** Installed extensions. */
  readonly extensions: readonly string[],
  /** Functions and function groups. */
  readonly functions: readonly PhysicalFunction[],
  /** Authorization grants and revokes. */
  readonly grants?: readonly PhysicalGrant[],
  /** Policies. */
  readonly policies: readonly PhysicalPolicy[],
  /** Graph-managed role rows. */
  readonly roles?: readonly PhysicalRole[],
  /** Installed schemas. */
  readonly schemas?: readonly string[],
  /** Tables. */
  readonly tables: readonly PhysicalTable[],
  /** Triggers. */
  readonly triggers: readonly PhysicalTrigger[],
}

/** One deterministic schema operation. */
export interface SchemaOperation {
  /** Objects this operation requires first. */
  dependsOn: readonly string[],
  /** Stable operation id. */
  readonly id: string,
  /** Operation category. */
  readonly kind: PhysicalKind | 'add-column' | 'alter-column' | 'drop-column',
  /** Intentional preconditions. */
  readonly preconditions?: readonly string[],
  /** Risk classification. */
  readonly risk: 'data' | 'review' | 'safe',
  /** Intended SQL. */
  readonly sql: string,
  /** Object identifier. */
  readonly target: string,
}

/** One schema planning result. */
export interface SchemaPlan {
  /** Live catalog snapshot used to produce this plan. */
  readonly actual?: PhysicalSchema,
  /** Deterministic hash of the live catalog snapshot. */
  readonly actualHash?: string,
  /** Unresolved rename candidates. */
  readonly ambiguities: readonly string[],
  /** Whether destructive or ambiguous drift blocks execution. */
  readonly blocked: boolean,
  /** Desired compiled physical snapshot. */
  readonly desired?: PhysicalSchema,
  /** Deterministic hash of the desired physical snapshot. */
  readonly desiredHash?: string,
  /** Drift found in the live catalog. */
  readonly drift: readonly string[],
  /** Deterministic operation graph. */
  readonly operations: readonly SchemaOperation[],
}

/** One explicit approval or replacement for a planned operation. */
export interface MigrationResolution {
  /** Whether the operation is approved. */
  readonly approved: boolean,
  /** Stable operation or ambiguity id. */
  readonly operationId: string,
  /** Optional reviewer rationale. */
  readonly reason?: string,
  /** Replacement SQL for a data, destructive, or ambiguous operation. */
  readonly sql?: string,
}

/** Options for turning a read-only plan into an immutable migration artifact. */
export interface MigrationReviewOptions {
  /** Restricted application role used by security DDL. */
  readonly appRole?: string,
  /** Explicit resolutions for data, destructive, or ambiguous operations. */
  readonly resolutions?: readonly MigrationResolution[],
  /** Explicit application schema for DDL execution. */
  readonly schema?: string,
  /** Whether provisioning can force owner RLS. */
  readonly superuser?: boolean,
  /** Immutable human-readable version identifier. */
  readonly version: string,
}

/** A reviewed, immutable migration artifact. */
export interface MigrationArtifact {
  /** Restricted application role used by security DDL. */
  readonly appRole?: string,
  /** Artifact checksum, also used as the ledger id. */
  readonly checksum: string,
  /** Desired physical snapshot used for post-apply verification. */
  readonly expected: PhysicalSchema,
  /** Deterministic operation SQL and dependency graph. */
  readonly operations: readonly SchemaOperation[],
  /** Plan hash before resolutions. */
  readonly planHash: string,
  /** Explicit application schema for DDL execution. */
  readonly schema?: string,
  /** Hash of the live source catalog this artifact applies to. */
  readonly sourceHash: string,
  /** Whether provisioning can force owner RLS. */
  readonly superuser?: boolean,
  /** Hash of the desired physical state. */
  readonly targetHash: string,
  /** Immutable version identifier. */
  readonly version: string,
}

/** Stable migration-domain error codes. */
export type MigrationErrorCode =
  | 'MIGRATION_CHECKSUM'
  | 'MIGRATION_DUPLICATE'
  | 'MIGRATION_NONTRANSACTIONAL'
  | 'MIGRATION_SOURCE_DRIFT'
  | 'MIGRATION_VERIFICATION'

/** One explicit migration-domain failure. */
export class MigrationError extends Error {
  /** Stable machine code. */
  readonly code: MigrationErrorCode

  /**
   * Build a migration-domain error.
   * @param code - Stable machine code.
   * @param message - Diagnostic.
   * @param cause - Original failure.
   */
  constructor(code: MigrationErrorCode, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause })
    this.name = 'MigrationError'
    this.code = code
  }
}

/** One successful migration apply result. */
export interface MigrationApplyResult {
  /** Whether the artifact was applied by this call. */
  readonly applied: true,
  /** Artifact checksum. */
  readonly checksum: string,
  /** Number of executed operations. */
  readonly operationCount: number,
  /** Verified target hash. */
  readonly targetHash: string,
  /** Artifact version. */
  readonly version: string,
}

/** One schema readiness result. */
export interface MigrationReadiness {
  /** Concrete differences from the approved expectation. */
  readonly discrepancies: readonly string[],
  /** Whether the actual catalog matches the approved expectation. */
  readonly ready: boolean,
  /** Expected physical hash. */
  readonly targetHash: string,
}

/** One canonical model that compiles to a physical schema. */
export interface PhysicalModel {
  /**
   * Compile the model's typed physical representation.
   * @param appRole - Restricted application role.
   * @param superuser - Whether provisioning can force owner RLS.
   * @param includeAuthorization - Whether security objects are requested.
   * @returns The physical schema.
   */
  physicalSchema(
    appRole?: string,
    superuser?: boolean,
    includeAuthorization?: boolean,
  ): PhysicalSchema,
}

/** Planning inputs. */
export interface PlanOptions {
  /** Live catalog snapshot. */
  readonly actual: PhysicalSchema,
  /** Restricted app role used by security DDL. */
  readonly appRole?: string,
  /** Desired canonical model. */
  readonly desired: PhysicalModel,
  /** Retained compatibility flag; graph models compile their security objects. */
  readonly includeAuthorization?: boolean,
  /** Previous deployed model, when available. */
  readonly previous?: PhysicalModel,
  /** Historical compiled physical artifact supplied by the approved deployment record. */
  readonly previousPhysical?: PhysicalSchema,
  /** Whether the provisioning connection can force owner RLS. */
  readonly superuser?: boolean,
}

/** Order operations from prerequisites to dependants. */
const PHASE: Readonly<Record<string, number>> = {
  'add-column': 3,
  'alter-column': 3,
  'constraint': 5,
  'drop-column': 3,
  'extension': 0,
  'function': 6,
  'grant': 8,
  'index': 4,
  'policy': 7,
  'role': 9,
  'row-security': 7,
  'schema': 1,
  'table': 2,
  'trigger': 6,
}

/**
 * Introspect the live PostgreSQL schema without mutating it.
 * @param sql - Connected SQL client.
 * @returns The current physical schema.
 */
export async function introspect(sql: BunSQL): Promise<PhysicalSchema> {
  const extensions = await sql<{ name: string }[]>`
    SELECT extname AS name
    FROM pg_extension
    WHERE extname NOT IN ('plpgsql')
    ORDER BY extname
  `
  const schemaRows = await sql<{ name: string }[]>`
    SELECT nspname AS name
    FROM pg_namespace
    WHERE nspname IN ('public', 'basis', CURRENT_SCHEMA())
    ORDER BY nspname
  `
  const tableRows = await sql<{
    force: boolean,
    rowSecurity: boolean,
    schema: string,
    table: string,
  }[]>`
    SELECT
      n.nspname AS "schema",
      c.relname AS "table",
      c.relrowsecurity AS "rowSecurity",
      c.relforcerowsecurity AS force
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind = 'r' AND n.nspname IN (CURRENT_SCHEMA(), 'basis')
    ORDER BY n.nspname, c.relname
  `
  const columnRows = await sql<{
    column: string,
    default: string | null,
    nullable: string,
    schema: string,
    table: string,
    type: string,
  }[]>`
    SELECT
      table_schema AS "schema",
      table_name AS "table",
      column_name AS "column",
      is_nullable AS nullable,
      column_default AS "default",
      data_type AS type
    FROM information_schema.columns
    WHERE table_schema IN (CURRENT_SCHEMA(), 'basis')
    ORDER BY table_schema, table_name, ordinal_position
  `
  const indexRows = await sql<{
    columns: string[] | null,
    definition: string,
    index: string,
    method: string,
    operatorClassDefaults: boolean[] | null,
    operatorClasses: string[] | null,
    schema: string,
    table: string,
    unique: boolean,
    valid: boolean,
  }[]>`
    SELECT
      n.nspname AS "schema",
      t.relname AS "table",
      c.relname AS "index",
      am.amname AS method,
      i.indisunique AS "unique",
      i.indisvalid AS valid,
      pg_get_indexdef(i.indexrelid) AS definition,
      (
        SELECT array_agg(opc.opcname ORDER BY u.ordinality)
        FROM unnest(i.indclass) WITH ORDINALITY u(opcoid, ordinality)
        JOIN pg_opclass opc ON opc.oid = u.opcoid
      ) AS "operatorClasses",
      (
        SELECT array_agg(opc.opcdefault ORDER BY u.ordinality)
        FROM unnest(i.indclass) WITH ORDINALITY u(opcoid, ordinality)
        JOIN pg_opclass opc ON opc.oid = u.opcoid
      ) AS "operatorClassDefaults",
      (
        SELECT array_agg(a.attname ORDER BY u.ordinality)
        FROM unnest(i.indkey) WITH ORDINALITY u(attnum, ordinality)
        JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = u.attnum
      ) AS columns
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_class t ON t.oid = i.indrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_am am ON am.oid = c.relam
    WHERE n.nspname IN (current_schema(), 'basis') AND NOT i.indisprimary
    ORDER BY n.nspname, t.relname, c.relname
  `
  const constraintRows = await sql<{
    constraint: string,
    definition: string,
    schema: string,
    table: string,
  }[]>`
    SELECT
      n.nspname AS "schema",
      c.relname AS "table",
      con.conname AS "constraint",
      PG_GET_CONSTRAINTDEF(con.oid) AS definition
    FROM pg_constraint con
    JOIN pg_class c ON c.oid = con.conrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN (CURRENT_SCHEMA(), 'basis') AND con.contype = 'f'
    ORDER BY n.nspname, c.relname, con.conname
  `
  const primaryRows = await sql<{
    columns: string[],
    schema: string,
    table: string,
  }[]>`
    SELECT
      n.nspname AS "schema",
      c.relname AS "table",
      array_agg(a.attname ORDER BY u.ordinality) AS columns
    FROM pg_constraint con
    JOIN pg_class c ON c.oid = con.conrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN unnest(con.conkey) WITH ORDINALITY u(attnum, ordinality) ON TRUE
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = u.attnum
    WHERE con.contype = 'p' AND n.nspname IN (current_schema(), 'basis')
    GROUP BY n.nspname, c.relname
    ORDER BY n.nspname, c.relname
  `
  const primaryByTable = new Map<string, string[]>()
  for (const row of primaryRows) {
    const name = `${row.schema === 'basis' ? 'basis.' : ''}${row.table}`
    primaryByTable.set(name, row.columns)
  }

  const checkRows = await sql<{
    constraint: string,
    definition: string,
    schema: string,
    table: string,
  }[]>`
    SELECT
      n.nspname AS "schema",
      c.relname AS "table",
      con.conname AS "constraint",
      PG_GET_CONSTRAINTDEF(con.oid) AS definition
    FROM pg_constraint con
    JOIN pg_class c ON c.oid = con.conrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN (CURRENT_SCHEMA(), 'basis') AND con.contype = 'c'
    ORDER BY n.nspname, c.relname, con.conname
  `
  const checksByTable = new Map<string, PhysicalCheck[]>()
  for (const row of checkRows) {
    const name = `${row.schema === 'basis' ? 'basis.' : ''}${row.table}`
    const checks = checksByTable.get(name) ?? []
    const enumCheck = row.constraint.endsWith('_enum_check')
      ? enumCheckDefinition(row.definition)
      : undefined
    checks.push({
      definition: row.definition,
      name: row.constraint,
      ...(enumCheck ?? {}),
    })
    checksByTable.set(name, checks)
  }

  const functionRows = await sql<{
    body: string,
    definition: string,
    name: string,
    searchPath: string | null,
    securityDefiner: boolean,
    signature: string,
  }[]>`
    SELECT
      CASE
        WHEN n.nspname = 'basis' THEN 'basis.' || p.proname
        ELSE p.proname
      END AS name,
      p.prosrc AS body,
      pg_get_functiondef(p.oid) AS definition,
      p.prosecdef AS "securityDefiner",
      pg_get_function_identity_arguments(p.oid) AS signature,
      ARRAY_TO_STRING(p.proconfig, ',') AS "searchPath"
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname IN (current_schema(), 'basis')
      AND NOT EXISTS (
        SELECT 1
        FROM pg_depend d
        WHERE d.classid = 'pg_proc'::REGCLASS AND d.objid = p.oid AND d.deptype = 'e'
      )
    ORDER BY n.nspname, p.proname
  `
  const triggerRows = await sql<{
    columns: string[] | null,
    constraint: number,
    deferrable: boolean,
    enabled: string,
    functionName: string,
    initDeferred: boolean,
    name: string,
    table: string,
    type: number,
  }[]>`
    SELECT
      n.nspname AS "schema",
      c.relname AS "table",
      t.tgname AS name,
      t.tgenabled AS enabled,
      t.tgtype AS type,
      t.tgdeferrable AS "deferrable",
      t.tginitdeferred AS "initDeferred",
      t.tgconstraint AS "constraint",
      p.proname AS "functionName",
      (
        SELECT array_agg(a.attname ORDER BY u.ordinality)
        FROM unnest(t.tgattr::SMALLINT[]) WITH ORDINALITY u(attnum, ordinality)
        JOIN pg_attribute a ON a.attrelid = t.tgrelid AND a.attnum = u.attnum
      ) AS columns
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_proc p ON p.oid = t.tgfoid
    WHERE NOT t.tgisinternal AND n.nspname IN (current_schema(), 'basis')
    ORDER BY n.nspname, c.relname, t.tgname
  `
  const policyRows = await sql<{
    command: string,
    definition: string,
    name: string,
    permissive: string,
    roles: string[],
    schema: string,
    table: string,
  }[]>`
    SELECT
      schemaname AS "schema",
      tablename AS "table",
      policyname AS name,
      cmd AS command,
      permissive,
      roles,
      concat(
        'USING ',
        COALESCE(qual, 'true'),
        ' WITH CHECK ',
        COALESCE(with_check, 'true')
      ) AS definition
    FROM pg_policies
    WHERE schemaname IN (current_schema(), 'basis')
    ORDER BY schemaname, tablename, policyname
  `

  const grantRows = await sql<{
    grantee: string,
    privilege: string,
    schema: string,
    table: string,
  }[]>`
    SELECT grantee, table_schema AS "schema", table_name AS "table", privilege_type AS privilege
    FROM information_schema.role_table_grants
    WHERE table_schema IN (CURRENT_SCHEMA(), 'basis')
    ORDER BY grantee, table_schema, table_name, privilege_type
  `
  const grants: PhysicalGrant[] = grantRows.map(row => {
    const table = row.schema === 'basis' ? `basis.${row.table}` : row.table
    return {
      grantee: row.grantee,
      kind: 'grant' as const,
      name: `grant:${row.grantee}:table:${table}:${row.privilege}`,
      object: 'table' as const,
      privilege: row.privilege,
      sql: '',
      table,
    }
  })

  const schemaGrantRows = await sql<{
    grantee: string,
    privilege: string,
    schema: string,
  }[]>`
    SELECT
      n.nspname AS "schema",
      CASE
        WHEN a.grantee = 0 THEN 'PUBLIC'
        ELSE pg_get_userbyid(a.grantee)
      END AS grantee,
      a.privilege_type AS privilege
    FROM pg_namespace n, aclexplode(n.nspacl) a
    WHERE n.nspname IN ('public', 'basis', current_schema())
    ORDER BY n.nspname, grantee, privilege
  `
  const functionGrantRows = await sql<{
    function: string,
    grantee: string,
    privilege: string,
  }[]>`
    SELECT
      CASE
        WHEN n.nspname = 'basis' THEN 'basis.' || p.proname
        ELSE p.proname
      END AS "function",
      CASE
        WHEN a.grantee = 0 THEN 'PUBLIC'
        ELSE pg_get_userbyid(a.grantee)
      END AS grantee,
      a.privilege_type AS privilege
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace, aclexplode(p.proacl) a
    WHERE n.nspname IN (current_schema(), 'basis')
    ORDER BY "function", grantee, privilege
  `
  for (const row of schemaGrantRows) {
    grants.push({
      grantee: row.grantee,
      kind: 'grant',
      name: `grant:${row.grantee}:schema:${row.schema}:${row.privilege}`,
      object: 'schema',
      privilege: row.privilege,
      sql: '',
      table: row.schema,
    })
  }
  for (const row of functionGrantRows) {
    grants.push({
      function: row.function,
      grantee: row.grantee,
      kind: 'grant',
      name: `grant:${row.grantee}:function:${row.function}:${row.privilege}`,
      object: 'function',
      privilege: row.privilege,
      sql: '',
    })
  }
  const defaultFunctionRows = await sql<{ function: string }[]>`
    SELECT
      CASE
        WHEN n.nspname = 'basis' THEN 'basis.' || p.proname
        ELSE p.proname
      END AS "function"
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname IN (CURRENT_SCHEMA(), 'basis') AND p.proacl IS NULL
  `
  for (const row of defaultFunctionRows) {
    grants.push({
      function: row.function,
      grantee: 'PUBLIC',
      kind: 'grant',
      name: `grant:PUBLIC:function:${row.function}:EXECUTE`,
      object: 'function',
      privilege: 'EXECUTE',
      sql: '',
    })
  }

  const columnsByTable = new Map<string, PhysicalColumn[]>()
  for (const row of columnRows) {
    const name = `${row.schema === 'basis' ? 'basis.' : ''}${row.table}`
    const columns = columnsByTable.get(name) ?? []
    columns.push({
      default: row.default,
      name: row.column,
      nullable: row.nullable === 'YES',
      primaryKey: false,
      sqlType: row.type,
    })
    columnsByTable.set(name, columns)
  }
  const indexesByTable = new Map<string, PhysicalIndex[]>()
  for (const row of indexRows) {
    const name = `${row.schema === 'basis' ? 'basis.' : ''}${row.table}`
    const indexes = indexesByTable.get(name) ?? []
    indexes.push({
      columns: row.columns ?? [],
      definition: row.definition,
      method: row.method,
      name: row.index,
      operatorClassDefaults: row.operatorClassDefaults ?? [],
      operatorClasses: row.operatorClasses ?? [],
      sql: row.definition,
      table: name,
      unique: row.unique,
      valid: row.valid,
    })
    indexesByTable.set(name, indexes)
  }
  const tables: PhysicalTable[] = tableRows.map(row => {
    const name = `${row.schema === 'basis' ? 'basis.' : ''}${row.table}`
    return {
      checks: checksByTable.get(name) ?? [],
      columns: columnsByTable.get(name) ?? [],
      forceRowSecurity: row.force,
      indexes: indexesByTable.get(name) ?? [],
      name,
      primaryKey: primaryByTable.get(name) ?? [],
      rowSecurity: row.rowSecurity,
      sql: '',
    }
  })
  let roles: PhysicalRole[] = []
  const [roleTable] = await sql<{ present: boolean }[]>`
    SELECT TO_REGCLASS('"Role"') IS NOT NULL AS present
  `
  if (roleTable?.present) {
    roles = await sql<{ description: string, id: string, name: string }[]>`
      SELECT r."id", e."name", r."description"
      FROM "Role" r
      JOIN "Entity" e ON e."id" = r."id"
      ORDER BY r."id"
    `
  }

  return {
    constraints: constraintRows.map(row => ({
      definition: row.definition,
      name: row.constraint,
      sql: `ALTER TABLE ${quote(row.schema === 'basis' ? `basis.${row.table}` : row.table)} ` +
        `ADD CONSTRAINT ${quote(row.constraint)} ${row.definition}`,
      table: row.schema === 'basis' ? `basis.${row.table}` : row.table,
    })),
    extensions: extensions.map(row => row.name),
    functions: functionRows.map(row => ({
      body: row.body,
      definition: row.definition,
      name: row.name,
      required: [row.name],
      searchPath: row.searchPath ?? undefined,
      securityDefiner: row.securityDefiner,
      signature: row.signature,
      sql: '',
    })),
    grants,
    policies: policyRows.map(row => ({
      command: row.command,
      definition: row.definition,
      name: row.name,
      permissive: row.permissive,
      roles: row.roles,
      sql: '',
      table: row.schema === 'basis' ? `basis.${row.table}` : row.table,
    })),
    roles,
    schemas: schemaRows.map(row => row.name),
    tables,
    triggers: triggerRows.map(row => ({
      columns: row.columns ?? [],
      constraint: row.constraint !== 0,
      deferrable: row.deferrable,
      definition: '',
      enabled: row.enabled,
      functionName: row.functionName,
      initDeferred: row.initDeferred,
      name: row.name,
      sql: '',
      table: row.table,
      type: row.type,
    })),
  }
}

/**
 * Set required function names from a desired physical schema.
 * @param schema - Desired schema.
 * @returns Required names.
 */
function desiredFunctionNamesForPlan(schema: PhysicalSchema): Set<string> {
  return new Set(schema.functions.flatMap(fn => fn.required))
}

/**
 * Plan a non-mutating schema transition from the live catalog to a desired model.
 * @param options - Previous and desired definitions plus the live catalog.
 * @returns The deterministic plan.
 */
export function plan(options: PlanOptions): SchemaPlan {
  const actualSchema = stripMigrationLedger(options.actual)
  const desired = options.desired.physicalSchema(options.appRole, options.superuser)
  const compiledPrevious = options.previous?.physicalSchema(options.appRole, options.superuser)
  const previous = options.previousPhysical ?? compiledPrevious
  const actualTables = new Map(actualSchema.tables.map(table => [table.name, table]))
  const desiredTables = new Map(desired.tables.map(table => [table.name, table]))
  const previousTablesPhysical = new Map(previous?.tables.map(table => [table.name, table]) ?? [])
  const removedTables = new Set([...previousTablesPhysical.keys()].filter(name => !desiredTables.has(name)))
  const actualFunctions = new Set(actualSchema.functions.flatMap(fn => fn.required))
  const actualTriggers = new Set(actualSchema.triggers.map(trigger => trigger.name))
  const actualPolicies = new Set(actualSchema.policies.map(policy => policy.name))
  const actualExtensions = new Set(actualSchema.extensions)
  const previousTriggers = new Set(previous?.triggers.map(trigger => trigger.name) ?? [])
  const previousFunctions = new Set(previous?.functions.flatMap(fn => fn.required) ?? [])
  const previousConstraints = new Set(previous?.constraints.map(constraint => constraint.name) ?? [])
  const previousPolicies = new Set(
    previous?.policies.map(policy => policy.name),
  )
  const previousFunctionMap = new Map(previous?.functions.map(fn => [fn.name, fn]) ?? [])
  const previousGrantNames = new Set((previous?.grants ?? [])
    .filter(grant => grant.kind !== 'revoke')
    .map(grant => grant.name))
  const operations: SchemaOperation[] = []
  const drift: string[] = []
  const ambiguities: string[] = []
  if (
    options.previousPhysical === undefined
    && actualSchema.policies.length > 0
  ) {
    drift.push('historical compiled physical artifact required for existing deployment planning')
  }

  const desiredExtensions = new Set(desired.extensions)
  for (const extension of desired.extensions) {
    if (!actualExtensions.has(extension)) {
      operations.push({
        dependsOn: [],
        id: `extension:${extension}`,
        kind: 'extension',
        risk: 'safe',
        sql: `CREATE EXTENSION IF NOT EXISTS ${quote(extension)} WITH SCHEMA public`,
        target: extension,
      })
    }
  }
  for (const extension of actualExtensions) {
    if (!desiredExtensions.has(extension)) drift.push(`unexpected extension: ${extension}`)
  }
  const actualSchemas = new Set(actualSchema.schemas ?? [])
  for (const schema of desired.schemas ?? []) {
    if (!actualSchemas.has(schema)) {
      operations.push({
        dependsOn: [],
        id: `schema:${schema}`,
        kind: 'schema',
        risk: 'safe',
        sql: `CREATE SCHEMA IF NOT EXISTS ${quote(schema)}`,
        target: schema,
      })
    }
  }

  const actualGrants = new Map((actualSchema.grants ?? []).map(grant => [grant.name, grant]))
  /*
   * A model with no compiled authorization predicates does not own the graph
   * helpers that may already live in the shared `basis` schema.
   */
  const managesBasisFunctions = desired.functions.some(fn => (
    fn.name.startsWith('basis.policy_') || fn.name.startsWith('basis.validate_')
  )) || [...previousFunctions].some(name => (
    name.startsWith('basis.policy_') || name.startsWith('basis.validate_')
  ))
  const desiredGrants = new Set((desired.grants ?? []).map(grant => grant.name))
  const desiredRevokes = new Set((desired.grants ?? [])
    .filter(grant => grant.kind === 'revoke')
    .map(grant => grant.grantName)
    .filter((name): name is string => Boolean(name)))
  const desiredGrantees = new Set((desired.grants ?? [])
    .map(grant => grant.grantee)
    .filter((grantee): grantee is string => Boolean(grantee) && grantee !== 'PUBLIC'))
  const desiredFunctionNamesForGrants = new Set(desired.functions.flatMap(fn => fn.required))
  const removedFunctionNames = new Set([...previousFunctions]
    .filter(name => !desiredFunctionNamesForGrants.has(name)))
  for (const grant of desired.grants ?? []) {
    const missingFunction = grant.object === 'function' && grant.function !== undefined
      && desiredFunctionNamesForGrants.has(grant.function) && !actualFunctions.has(grant.function)
    const exists = grant.kind === 'revoke'
      ? Boolean((grant.grantName && actualGrants.has(grant.grantName)) || missingFunction)
      : actualGrants.has(grant.name)
    if (!exists && grant.kind !== 'revoke') {
      if (previousGrantNames.has(grant.name)) continue
      operations.push({
        dependsOn: [],
        id: `grant:${grant.name}`,
        kind: 'grant',
        risk: 'review',
        sql: grant.sql,
        target: grant.name,
      })
    } else if (exists && grant.kind === 'revoke') {
      operations.push({
        dependsOn: [],
        id: `grant:${grant.name}`,
        kind: 'grant',
        risk: 'review',
        sql: grant.sql,
        target: grant.name,
      })
    }
  }
  for (const grant of actualGrants.values()) {
    if (desiredGrants.has(grant.name) || desiredRevokes.has(grant.name)) continue
    if (!managesBasisFunctions && grant.function?.startsWith('basis.')) continue
    if (grant.table && removedTables.has(grant.table)) continue
    if (grant.function && removedFunctionNames.has(grant.function)) continue
    if (grant.grantee && desiredGrantees.has(grant.grantee)) {
      drift.push(`unexpected grant: ${grant.name}`)
    }
  }

  const actualRoles = new Map((actualSchema.roles ?? []).map(role => [role.id, role]))
  const previousRoles = new Map((previous?.roles ?? []).map(role => [role.id, role]))
  const desiredRoles = new Map((desired.roles ?? []).map(role => [role.id, role]))
  for (const [id, role] of previousRoles) {
    const actualRole = actualRoles.get(id)
    if (!actualRole) {
      drift.push(`missing deployed role: ${id}`)
    } else if (!sameRole(role, actualRole)) {
      drift.push(`out-of-band role definition change: ${id}`)
    }
  }
  for (const [id, role] of desiredRoles) {
    const actualRole = actualRoles.get(id)
    if (!actualRole) {
      if (previousRoles.has(id)) continue
      operations.push({
        dependsOn: ['table:Entity', 'table:Role'],
        id: `role:${id}`,
        kind: 'role',
        risk: 'review',
        sql: 'INSERT INTO "Entity" ("id", "name", "entity") VALUES ' +
          `(${sqlLiteral(id)}, ${sqlLiteral(role.name)}, 'Role'); ` +
          'INSERT INTO "Role" ("id", "description") VALUES ' +
          `(${sqlLiteral(id)}, ${sqlLiteral(role.description ?? '')})`,
        target: id,
      })
      continue
    }
    if (!sameRole(role, actualRole)) {
      const previousRole = previousRoles.get(id)
      if (!previousRole || sameRole(previousRole, actualRole)) {
        operations.push({
          dependsOn: ['table:Entity', 'table:Role'],
          id: `role:${id}:replace`,
          kind: 'role',
          risk: 'review',
          sql: `UPDATE "Entity" SET "name" = ${sqlLiteral(role.name)} WHERE "id" = ${sqlLiteral(id)}; ` +
            `UPDATE "Role" SET "description" = ${sqlLiteral(role.description ?? '')} ` +
            `WHERE "id" = ${sqlLiteral(id)}`,
          target: id,
        })
      } else {
        drift.push(`role definition changed: ${id}`)
      }
    }
  }
  for (const [id] of actualRoles) {
    if (previousRoles.has(id) || desiredRoles.has(id)) continue
    drift.push(`unexpected role: ${id}`)
  }
  for (const [id] of previousRoles) {
    if (desiredRoles.has(id)) continue
    if (!actualRoles.has(id)) continue
    operations.push({
      dependsOn: ['table:Entity', 'table:Role'],
      id: `drop-role:${id}`,
      kind: 'role',
      risk: 'data',
      sql: `DELETE FROM "Role" WHERE "id" = ${sqlLiteral(id)}; ` +
        `DELETE FROM "Entity" WHERE "id" = ${sqlLiteral(id)}`,
      target: id,
    })
  }

  const previousTables = new Set<string>()
  if (previous) {
    for (const table of previous.tables) {
      if (!table.name.startsWith('basis.')) previousTables.add(table.name)
    }
  }
  const desiredNames = new Set(desired.tables.map(table => table.name))
  const desiredOnly = [...desiredNames].filter(name => !previousTables.has(name) && !name.startsWith('basis.'))
  const previousOnly = [...previousTables].filter(name => !desiredNames.has(name))
  if (previousOnly.length > 0 && desiredOnly.length > 0) {
    for (const previousName of previousOnly) {
      for (const next of desiredOnly) ambiguities.push(`${previousName} -> ${next}`)
    }
  }

  const actualFunctionMapForBaseline = new Map(actualSchema.functions.map(fn => [fn.name, fn]))
  for (const [name, previousTable] of previousTablesPhysical) {
    const actualTable = actualTables.get(name)
    if (!actualTable) continue
    const actualColumns = new Map(actualTable.columns.map(column => [column.name, column]))
    for (const previousColumn of previousTable.columns) {
      const actualColumn = actualColumns.get(previousColumn.name)
      if (!actualColumn) {
        drift.push(`missing deployed column: ${name}.${previousColumn.name}`)
      } else if (!sameType(previousColumn.sqlType, actualColumn.sqlType)
        || previousColumn.nullable !== actualColumn.nullable) {
        drift.push(`out-of-band column definition change: ${name}.${previousColumn.name}`)
      }
    }
    if (previousTable.primaryKey.join(',') !== actualTable.primaryKey.join(',')) {
      drift.push(`out-of-band primary key change: ${name}`)
    }
    if (previousTable.rowSecurity !== undefined && previousTable.rowSecurity !== actualTable.rowSecurity) {
      drift.push(`out-of-band RLS state change: ${name}`)
    }
    const actualIndexes = new Map(actualTable.indexes.map(index => [index.name, index]))
    for (const previousIndex of previousTable.indexes) {
      const actualIndex = actualIndexes.get(previousIndex.name)
      if (!actualIndex) {
        drift.push(`missing deployed index: ${name}.${previousIndex.name}`)
      } else if (
        (previousIndex.unique !== undefined && actualIndex.unique !== previousIndex.unique)
        || (previousIndex.columns !== undefined
          && (actualIndex.columns ?? []).join(',') !== previousIndex.columns.join(','))
      ) {
        drift.push(`out-of-band index definition change: ${name}.${previousIndex.name}`)
      }
    }
  }
  const actualConstraintsForBaseline = new Map(
    actualSchema.constraints.map(constraint => [constraint.name, constraint]),
  )
  for (const previousConstraint of previous?.constraints ?? []) {
    const actualConstraint = actualConstraintsForBaseline.get(previousConstraint.name)
    if (!actualConstraint) {
      drift.push(`missing deployed constraint: ${previousConstraint.name}`)
    } else if (
      previousConstraint.definition !== undefined
      && normalizeDefinition(previousConstraint.definition) !== normalizeDefinition(actualConstraint.definition ?? '')
    ) {
      drift.push(`out-of-band constraint definition change: ${previousConstraint.name}`)
    }
  }
  for (const previousFunction of previous?.functions ?? []) {
    for (const name of previousFunction.required) {
      const actualFunction = actualFunctionMapForBaseline.get(name)
      if (!actualFunction) {
        if (desiredFunctionNamesForPlan(desired).has(name)) {
          drift.push(`missing deployed function: ${name}`)
        }
        continue
      }
      if (previousFunction.body !== undefined && actualFunction.body !== undefined
        && normalizeBody(previousFunction.body) !== normalizeBody(actualFunction.body)) {
        drift.push(`out-of-band function definition change: ${name}`)
      }
      if (previousFunction.securityDefiner !== undefined && actualFunction.securityDefiner !== undefined
        && previousFunction.securityDefiner !== actualFunction.securityDefiner) {
        drift.push(`out-of-band function security change: ${name}`)
      }
      if (previousFunction.signature !== undefined && actualFunction.signature !== undefined
        && normalizeDefinition(previousFunction.signature) !== normalizeDefinition(actualFunction.signature)) {
        drift.push(`out-of-band function signature change: ${name}`)
      }
      if (previousFunction.searchPath !== undefined
        && (actualFunction.searchPath === undefined
          || normalizeSearchPath(previousFunction.searchPath) !== normalizeSearchPath(actualFunction.searchPath))) {
        drift.push(`out-of-band function search path change: ${name}`)
      }
    }
  }
  const actualGrantNames = new Set((actualSchema.grants ?? []).map(grant => grant.name))
  for (const name of previousGrantNames) {
    if (!actualGrantNames.has(name)) drift.push(`missing deployed grant: ${name}`)
  }
  const actualTriggerMapForBaseline = new Map(actualSchema.triggers.map(trigger => [trigger.name, trigger]))
  for (const previousTrigger of previous?.triggers ?? []) {
    const actualTrigger = actualTriggerMapForBaseline.get(previousTrigger.name)
    if (!actualTrigger) {
      drift.push(`missing deployed trigger: ${previousTrigger.name}`)
    } else if (
      (previousTrigger.functionName !== undefined && actualTrigger.functionName !== previousTrigger.functionName)
      || (previousTrigger.type !== undefined && actualTrigger.type !== previousTrigger.type)
      || (previousTrigger.columns !== undefined
        && (actualTrigger.columns ?? []).join(',') !== previousTrigger.columns.join(','))
    ) {
      drift.push(`out-of-band trigger definition change: ${previousTrigger.name}`)
    }
  }
  const actualPolicyMapForBaseline = new Map(actualSchema.policies.map(policy => [policy.name, policy]))
  for (const previousPolicy of previous?.policies ?? []) {
    const actualPolicy = actualPolicyMapForBaseline.get(previousPolicy.name)
    if (!actualPolicy) {
      drift.push(`missing deployed policy: ${previousPolicy.name}`)
    } else if (!sameCatalogPolicy(previousPolicy, actualPolicy)) {
      drift.push(`out-of-band policy definition change: ${previousPolicy.name}`)
    }
  }

  for (const table of desired.tables) {
    const actual = actualTables.get(table.name)
    if (!actual) {
      if (previousTablesPhysical.has(table.name)) {
        drift.push(`missing deployed table: ${table.name}`)
        continue
      }
      operations.push({
        dependsOn: [],
        id: `table:${table.name}`,
        kind: 'table',
        risk: 'safe',
        sql: table.sql,
        target: table.name,
      })
      for (const index of table.indexes) {
        operations.push({
          dependsOn: [`table:${table.name}`],
          id: `index:${table.name}:${index.name}`,
          kind: 'index',
          risk: index.review === true ? 'review' : 'safe',
          sql: index.sql,
          target: `${table.name}.${index.name}`,
        })
      }
      if (table.rowSecurity) {
        operations.push({
          dependsOn: [`table:${table.name}`],
          id: `rls:${table.name}`,
          kind: 'row-security',
          risk: 'review',
          sql: `ALTER TABLE ${quote(table.name)} ENABLE ROW LEVEL SECURITY`,
          target: table.name,
        })
      }
      if (table.forceRowSecurity) {
        operations.push({
          dependsOn: [`table:${table.name}`],
          id: `force-rls:${table.name}`,
          kind: 'row-security',
          risk: 'review',
          sql: `ALTER TABLE ${quote(table.name)} FORCE ROW LEVEL SECURITY`,
          target: table.name,
        })
      }
      continue
    }
    if (actual.primaryKey.join(',') !== table.primaryKey.join(',')) {
      drift.push(`primary key changed: ${table.name}`)
    }
    if (table.rowSecurity && actual.rowSecurity !== true) {
      operations.push({
        dependsOn: [`table:${table.name}`],
        id: `rls:${table.name}`,
        kind: 'row-security',
        risk: 'review',
        sql: `ALTER TABLE ${quote(table.name)} ENABLE ROW LEVEL SECURITY`,
        target: table.name,
      })
    }
    if (table.forceRowSecurity && actual.forceRowSecurity !== true) {
      operations.push({
        dependsOn: [`table:${table.name}`],
        id: `force-rls:${table.name}`,
        kind: 'row-security',
        risk: 'review',
        sql: `ALTER TABLE ${quote(table.name)} FORCE ROW LEVEL SECURITY`,
        target: table.name,
      })
    }
    if (!table.rowSecurity && actual.rowSecurity === true) {
      operations.push({
        dependsOn: [`table:${table.name}`],
        id: `disable-rls:${table.name}`,
        kind: 'row-security',
        risk: 'review',
        sql: `ALTER TABLE ${quote(table.name)} DISABLE ROW LEVEL SECURITY`,
        target: table.name,
      })
    }
    if (!table.forceRowSecurity && actual.forceRowSecurity === true) {
      operations.push({
        dependsOn: [`table:${table.name}`],
        id: `no-force-rls:${table.name}`,
        kind: 'row-security',
        risk: 'review',
        sql: `ALTER TABLE ${quote(table.name)} NO FORCE ROW LEVEL SECURITY`,
        target: table.name,
      })
    }
    const actualColumns = new Map(actual.columns.map(column => [column.name, column]))
    for (const column of table.columns) {
      const existing = actualColumns.get(column.name)
      if (!existing) {
        if (previousTablesPhysical.get(table.name)?.columns.some(candidate => candidate.name === column.name)) {
          drift.push(`missing deployed column: ${table.name}.${column.name}`)
          continue
        }
        operations.push({
          dependsOn: [`table:${table.name}`],
          id: `column:${table.name}:${column.name}`,
          kind: 'add-column',
          risk: column.nullable || column.primaryKey ? 'safe' : 'data',
          sql: columnSql(table.name, column),
          target: `${table.name}.${column.name}`,
        })
        continue
      }
      const previousColumn = previousTablesPhysical.get(table.name)
        ?.columns.find(candidate => candidate.name === column.name)
      if (!sameType(existing.sqlType, column.sqlType)) {
        if (previousColumn && sameType(previousColumn.sqlType, existing.sqlType)) {
          operations.push({
            dependsOn: [`table:${table.name}`],
            id: `column-type:${table.name}:${column.name}`,
            kind: 'alter-column',
            risk: 'data',
            sql: `ALTER TABLE ${quote(table.name)} ALTER COLUMN ${quoteColumn(column.name)} TYPE ${column.sqlType}`,
            target: `${table.name}.${column.name}`,
          })
        } else {
          drift.push(`column type changed: ${table.name}.${column.name} (${existing.sqlType} -> ${column.sqlType})`)
        }
      }
      if (existing.nullable !== column.nullable) {
        if (previousColumn && previousColumn.nullable === existing.nullable) {
          operations.push({
            dependsOn: [`table:${table.name}`],
            id: `column-null:${table.name}:${column.name}`,
            kind: 'alter-column',
            risk: 'review',
            sql: `ALTER TABLE ${quote(table.name)} ALTER COLUMN ${quoteColumn(column.name)} ` +
              (column.nullable ? 'DROP NOT NULL' : 'SET NOT NULL'),
            target: `${table.name}.${column.name}`,
          })
        } else {
          drift.push(`column nullability changed: ${table.name}.${column.name}`)
        }
      }
      const desiredDefault = column.default ?? undefined
      if (!sameDefault(existing.default, desiredDefault)) {
        const previousDefault = previousColumn?.default ?? undefined
        if (previousColumn && sameDefault(previousDefault, existing.default)) {
          operations.push({
            dependsOn: [`table:${table.name}`],
            id: `column-default:${table.name}:${column.name}`,
            kind: 'alter-column',
            risk: 'review',
            sql: `ALTER TABLE ${quote(table.name)} ALTER COLUMN ${quoteColumn(column.name)} ` +
              (desiredDefault === undefined ? 'DROP DEFAULT' : `SET DEFAULT ${desiredDefault}`),
            target: `${table.name}.${column.name}`,
          })
        } else {
          drift.push(`column default changed: ${table.name}.${column.name}`)
        }
      }
    }
    const desiredColumns = new Set(table.columns.map(column => column.name))
    const previousTable = previousTablesPhysical.get(table.name)
    for (const column of actual.columns) {
      if (desiredColumns.has(column.name)) continue
      const previousColumn = previousTable?.columns.find(candidate => candidate.name === column.name)
      if (previousColumn) {
        operations.push({
          dependsOn: [`table:${table.name}`],
          id: `drop-column:${table.name}:${column.name}`,
          kind: 'drop-column',
          risk: 'data',
          sql: `ALTER TABLE ${quote(table.name)} DROP COLUMN ${quoteColumn(column.name)}`,
          target: `${table.name}.${column.name}`,
        })
      } else {
        drift.push(`unexpected column: ${table.name}.${column.name}`)
      }
    }
    const actualIndexes = new Map(actual.indexes.map(index => [index.name, index]))
    for (const index of table.indexes) {
      const existing = actualIndexes.get(index.name)
      if (!existing) {
        if (previousTablesPhysical.get(table.name)?.indexes.some(candidate => candidate.name === index.name)) {
          drift.push(`missing deployed index: ${table.name}.${index.name}`)
          continue
        }
        operations.push({
          dependsOn: [`table:${table.name}`],
          id: `index:${table.name}:${index.name}`,
          kind: 'index',
          risk: 'safe',
          sql: index.sql,
          target: `${table.name}.${index.name}`,
        })
        continue
      }
      if (indexChanged(index, existing)) {
        const previousIndex = previousTablesPhysical.get(table.name)
          ?.indexes.find(candidate => candidate.name === index.name)
        if (previousIndex && !indexChanged(previousIndex, existing)) {
          const dropId = `index-drop:${table.name}:${index.name}`
          operations.push({
            dependsOn: [`table:${table.name}`],
            id: dropId,
            kind: 'index',
            risk: 'review',
            sql: `DROP INDEX ${quote(index.name)}`,
            target: `${table.name}.${index.name}`,
          })
          operations.push({
            dependsOn: [dropId],
            id: `index:${table.name}:${index.name}`,
            kind: 'index',
            risk: index.review === true ? 'review' : 'safe',
            sql: index.sql,
            target: `${table.name}.${index.name}`,
          })
        } else {
          drift.push(`index definition changed: ${table.name}.${index.name}`)
        }
      }
    }
    for (const index of actualIndexes.values()) {
      if (table.indexes.some(desiredIndex => desiredIndex.name === index.name)) continue
      const previousIndex = previousTablesPhysical.get(table.name)
        ?.indexes.find(candidate => candidate.name === index.name)
      if (previousIndex) {
        operations.push({
          dependsOn: [`table:${table.name}`],
          id: `index-drop:${table.name}:${index.name}`,
          kind: 'index',
          risk: 'review',
          sql: `DROP INDEX ${quote(index.name)}`,
          target: `${table.name}.${index.name}`,
        })
      } else {
        drift.push(`unexpected index: ${table.name}.${index.name}`)
      }
    }
    const actualChecks = new Map((actual.checks ?? []).map(check => [check.name, check]))
    const previousChecks = new Map((previousTable?.checks ?? []).map(check => [check.name, check]))
    for (const check of table.checks ?? []) {
      const existing = actualChecks.get(check.name)
      if (!existing) {
        if (previousChecks.has(check.name)) {
          drift.push(`missing deployed check: ${table.name}.${check.name}`)
          continue
        }
        operations.push({
          dependsOn: [`table:${table.name}`],
          id: `check:${table.name}:${check.name}`,
          kind: 'check',
          risk: 'review',
          sql: check.sql ?? '',
          target: `${table.name}.${check.name}`,
        })
        continue
      }
      if (sameCheckValues(check, existing)) continue
      const previousCheck = previousChecks.get(check.name)
      if (previousCheck && sameCheckValues(previousCheck, existing)) {
        const dropId = `check-drop:${table.name}:${check.name}`
        operations.push({
          dependsOn: [`table:${table.name}`],
          id: dropId,
          kind: 'check',
          risk: 'review',
          sql: `ALTER TABLE ${quote(table.name)} DROP CONSTRAINT ${quote(check.name)}`,
          target: `${table.name}.${check.name}`,
        })
        operations.push({
          dependsOn: [dropId],
          id: `check:${table.name}:${check.name}`,
          kind: 'check',
          risk: 'review',
          sql: check.sql ?? '',
          target: `${table.name}.${check.name}`,
        })
      } else {
        drift.push(`check definition changed: ${table.name}.${check.name}`)
      }
    }
    for (const existing of actualChecks.values()) {
      if ((table.checks ?? []).some(check => check.name === existing.name)) continue
      if (!previousChecks.has(existing.name)) continue
      operations.push({
        dependsOn: [`table:${table.name}`],
        id: `check-drop:${table.name}:${existing.name}`,
        kind: 'check',
        risk: 'review',
        sql: `ALTER TABLE ${quote(table.name)} DROP CONSTRAINT ${quote(existing.name)}`,
        target: `${table.name}.${existing.name}`,
      })
    }
  }
  for (const table of actualSchema.tables) {
    if (desiredTables.has(table.name) || ambiguities.some(pair => pair.startsWith(`${table.name} ->`))) continue
    if (previousTables.has(table.name)) {
      operations.push({
        dependsOn: [],
        id: `drop-table:${table.name}`,
        kind: 'table',
        risk: 'data',
        sql: `DROP TABLE ${quote(table.name)}`,
        target: table.name,
      })
    } else {
      drift.push(`unexpected table: ${table.name}`)
    }
  }

  const actualConstraints = new Map(actualSchema.constraints.map(constraint => [constraint.name, constraint]))
  for (const constraint of desired.constraints) {
    const existing = actualConstraints.get(constraint.name)
    if (!existing) {
      if (previousConstraints.has(constraint.name)) {
        drift.push(`missing deployed constraint: ${constraint.name}`)
        continue
      }
      operations.push({
        dependsOn: [],
        id: `constraint:${constraint.name}`,
        kind: 'constraint',
        risk: 'safe',
        sql: constraint.sql,
        target: constraint.name,
      })
      continue
    }
    if (
      constraint.definition !== undefined
      && normalizeDefinition(existing.definition ?? '') !== normalizeDefinition(constraint.definition)
    ) {
      drift.push(`constraint definition changed: ${constraint.name}`)
    }
  }
  const desiredConstraints = new Set(desired.constraints.map(constraint => constraint.name))
  for (const constraint of actualSchema.constraints) {
    if (desiredConstraints.has(constraint.name) || removedTables.has(constraint.table)) continue
    drift.push(`unexpected constraint: ${constraint.name}`)
  }

  const actualFunctionMap = new Map(actualSchema.functions.map(fn => [fn.name, fn]))
  for (const fn of desired.functions) {
    if (!managesBasisFunctions && fn.name.startsWith('basis.') && actualFunctionMap.has(fn.name)) {
      continue
    }
    if (!fn.required.every(name => actualFunctions.has(name))) {
      if (fn.required.some(name => previousFunctions.has(name))) {
        for (const name of fn.required) {
          if (!actualFunctions.has(name) && previousFunctions.has(name)) {
            drift.push(`missing deployed function: ${name}`)
          }
        }
        continue
      }
      operations.push({
        dependsOn: [],
        id: `function:${fn.name}`,
        kind: 'function',
        risk: 'review',
        sql: fn.sql,
        target: fn.name,
      })
      continue
    }
    const actualFunction = actualFunctionMap.get(fn.name)
    const changedBody = fn.body !== undefined && actualFunction?.body !== undefined
      && normalizeBody(actualFunction.body) !== normalizeBody(fn.body)
    const changedSecurity = fn.securityDefiner !== undefined
      && actualFunction?.securityDefiner !== undefined
      && actualFunction.securityDefiner !== fn.securityDefiner
    const changedSignature = fn.signature !== undefined && actualFunction?.signature !== undefined
      && normalizeDefinition(fn.signature) !== normalizeDefinition(actualFunction.signature)
    const changedSearchPath = fn.searchPath !== undefined
      && (actualFunction?.searchPath === undefined
        || normalizeSearchPath(fn.searchPath) !== normalizeSearchPath(actualFunction.searchPath))
    if (actualFunction && (changedBody || changedSecurity || changedSignature || changedSearchPath)) {
      const prior = previousFunctionMap.get(fn.name)
      const priorMatchesActual = prior?.body !== undefined && actualFunction.body !== undefined
        && normalizeBody(prior.body) === normalizeBody(actualFunction.body)
        && (prior.securityDefiner === undefined || actualFunction.securityDefiner === undefined
          || prior.securityDefiner === actualFunction.securityDefiner)
        && (prior.signature === undefined || actualFunction.signature === undefined
          || normalizeDefinition(prior.signature) === normalizeDefinition(actualFunction.signature))
        && (prior.searchPath === undefined
          || (actualFunction.searchPath !== undefined
            && normalizeSearchPath(prior.searchPath) === normalizeSearchPath(actualFunction.searchPath)))
      if (priorMatchesActual) {
        operations.push({
          dependsOn: [],
          id: `function:${fn.name}:replace`,
          kind: 'function',
          risk: 'review',
          sql: fn.sql,
          target: fn.name,
        })
      } else {
        drift.push(`function definition changed: ${fn.name}`)
      }
    }
  }
  const desiredFunctionNames = new Set(desired.functions.flatMap(fn => fn.required))
  for (const name of actualFunctions) {
    if (desiredFunctionNames.has(name)) continue
    if (!managesBasisFunctions && name.startsWith('basis.')) continue
    if (previousFunctions.has(name)) {
      operations.push({
        dependsOn: [],
        id: `drop-function:${name}`,
        kind: 'function',
        risk: 'review',
        sql: `DROP FUNCTION ${quote(name)}(${previousFunctionMap.get(name)?.signature ?? ''})`,
        target: name,
      })
    } else {
      drift.push(`unexpected function: ${name}`)
    }
  }

  const actualTriggerMap = new Map(actualSchema.triggers.map(trigger => [trigger.name, trigger]))
  for (const trigger of desired.triggers) {
    const existing = actualTriggerMap.get(trigger.name)
    if (!existing) {
      if (previousTriggers.has(trigger.name)) {
        drift.push(`missing deployed trigger: ${trigger.name}`)
        continue
      }
      operations.push({
        dependsOn: [`table:${trigger.table}`],
        id: `trigger:${trigger.name}`,
        kind: 'trigger',
        risk: 'review',
        sql: trigger.sql,
        target: trigger.name,
      })
      continue
    }
    if (
      (existing.enabled !== undefined && existing.enabled !== 'O')
      || (trigger.functionName !== undefined && existing.functionName !== trigger.functionName)
      || (trigger.type !== undefined && existing.type !== trigger.type)
      || (trigger.columns !== undefined
        && (existing.columns ?? []).join(',') !== trigger.columns.join(','))
    ) {
      drift.push(`trigger definition changed: ${trigger.name}`)
    }
  }
  const desiredTriggerNames = new Set(desired.triggers.map(trigger => trigger.name))
  for (const name of actualTriggers) {
    if (desiredTriggerNames.has(name)) continue
    const trigger = actualTriggerMap.get(name)
    if (trigger && removedTables.has(trigger.table)) continue
    if (previousTriggers.has(name) && trigger) {
      operations.push({
        dependsOn: [],
        id: `drop-trigger:${name}`,
        kind: 'trigger',
        risk: 'review',
        sql: `DROP TRIGGER ${quote(name)} ON ${quote(trigger.table)}`,
        target: name,
      })
    } else {
      drift.push(`unexpected trigger: ${name}`)
    }
  }

  const actualPolicyMap = new Map(actualSchema.policies.map(policy => [policy.name, policy]))
  for (const policy of desired.policies) {
    const existing = actualPolicyMap.get(policy.name)
    if (!existing) {
      if (previousPolicies.has(policy.name)) {
        drift.push(`missing deployed policy: ${policy.name}`)
        continue
      }
      operations.push({
        dependsOn: [`table:${policy.table}`],
        id: `policy:${policy.name}`,
        kind: 'policy',
        risk: 'review',
        sql: policy.sql,
        target: policy.name,
      })
      continue
    }
    const previousPolicy = previous?.policies.find(candidate => candidate.name === policy.name)
    const generatedChange = previousPolicy !== undefined
      && !samePolicyIdentity(previousPolicy, policy)
    if (generatedChange) {
      if (sameCatalogPolicy(previousPolicy, existing)) {
        operations.push({
          dependsOn: [`table:${policy.table}`],
          id: `policy:${policy.name}:replace`,
          kind: 'policy',
          risk: 'review',
          sql: `DROP POLICY IF EXISTS ${quote(policy.name)} ON ${quote(policy.table)}; ${policy.sql}`,
          target: policy.name,
        })
      } else {
        drift.push(`policy definition changed: ${policy.name}`)
      }
    } else if (!sameCatalogPolicy(policy, existing)) {
      drift.push(`policy definition changed: ${policy.name}`)
    }
  }
  const desiredPolicyNames = new Set(desired.policies.map(policy => policy.name))
  for (const name of actualPolicies) {
    if (desiredPolicyNames.has(name)) continue
    const policy = actualPolicyMap.get(name)
    if (policy && removedTables.has(policy.table)) continue
    const previousPolicy = (previous?.policies ?? []).find(candidate => candidate.name === name)
    if (policy && previousPolicy && sameCatalogPolicy(previousPolicy, policy)) {
      operations.push({
        dependsOn: [],
        id: `drop-policy:${name}`,
        kind: 'policy',
        risk: 'review',
        sql: `DROP POLICY IF EXISTS ${quote(name)} ON ${quote(policy.table)}`,
        target: name,
      })
      continue
    }
    drift.push(`unexpected policy: ${name}`)
  }

  const plannedIds = new Set(operations.map(operation => operation.id))
  const schemaOperation = operations.find(operation => operation.kind === 'schema' && operation.target === 'basis')
  const functionOperations = operations.filter(operation => operation.kind === 'function')
  const tableOperations = new Set(operations
    .filter(operation => operation.kind === 'table')
    .map(operation => operation.target))
  for (const operation of operations) {
    const dependencies = new Set(operation.dependsOn.filter(dependency => plannedIds.has(dependency)))
    if (
      schemaOperation
      && (operation.kind === 'policy' || operation.kind === 'function' || operation.kind === 'grant'
        || (operation.kind === 'table' && operation.target.startsWith('basis.')))
    ) {
      dependencies.add(schemaOperation.id)
    }
    if (operation.kind === 'trigger') {
      const trigger = desired.triggers.find(candidate => candidate.name === operation.target)
      const dependency = functionOperations.find(candidate => candidate.target === trigger?.functionName)
      if (dependency) dependencies.add(dependency.id)
    }
    if (operation.kind === 'policy') {
      for (const dependency of functionOperations) {
        if (dependency.id.startsWith('function:')) dependencies.add(dependency.id)
      }
    }
    if (operation.id.startsWith('drop-function:')) {
      for (const replacement of operations) {
        if (replacement.id.startsWith('policy:') && replacement.id.endsWith(':replace')) {
          dependencies.add(replacement.id)
        }
      }
    }
    if (operation.kind === 'grant') {
      const grant = desired.grants?.find(candidate => candidate.name === operation.target)
      if (grant?.table && tableOperations.has(grant.table)) {
        dependencies.add(`table:${grant.table}`)
      }
      if (grant?.function) {
        const dependency = functionOperations.find(candidate => candidate.target === grant.function)
        if (dependency) dependencies.add(dependency.id)
      }
    }
    if (operation.kind === 'constraint') {
      const constraint = desired.constraints.find(candidate => candidate.name === operation.target)
      if (constraint?.target && tableOperations.has(constraint.target)) {
        dependencies.add(`table:${constraint.target}`)
      }
    }
    if (operation.kind === 'index' || operation.kind === 'constraint'
      || operation.kind === 'trigger' || operation.kind === 'policy'
      || operation.kind === 'row-security' || operation.kind === 'add-column'
      || operation.kind === 'alter-column' || operation.kind === 'drop-column') {
      let tableTarget = operation.target.split(':')[0]?.split('.')[0] ?? ''
      if (operation.kind === 'policy') {
        tableTarget = desired.policies.find(policy => policy.name === operation.target)?.table ?? tableTarget
      }
      if (operation.kind === 'trigger') {
        tableTarget = desired.triggers.find(trigger => trigger.name === operation.target)?.table ?? tableTarget
      }
      if (operation.kind === 'constraint') {
        tableTarget = desired.constraints.find(constraint => constraint.name === operation.target)?.table ?? tableTarget
      }
      if (tableOperations.has(tableTarget)) dependencies.add(`table:${tableTarget}`)
    }
    operation.dependsOn = [...dependencies]
  }
  const ordered = orderMigrationOperations(operations)
  operations.splice(0, operations.length, ...ordered)
  return {
    actual: stripMigrationLedger(actualSchema),
    actualHash: physicalHash(actualSchema, true),
    ambiguities,
    blocked: ambiguities.length > 0 || drift.length > 0,
    desired,
    desiredHash: physicalHash(desired),
    drift,
    operations: operations.map(operation => ({
      ...operation,
      preconditions: operation.kind === 'alter-column'
        ? ['explicit cast/backfill resolution required', 'target table exists']
        : operation.dependsOn.length > 0
          ? operation.dependsOn.map(dependency => `completed:${dependency}`)
          : ['schema is writable'],
    })),
  }
}

/**
 * Order migration operations by phase and stable id.
 * @param operations - Operations with dependency edges.
 * @returns Operations in executable order.
 * @throws {Error} When dependencies cannot be resolved.
 */
export function orderMigrationOperations(
  operations: readonly SchemaOperation[],
): SchemaOperation[] {
  const ordered: SchemaOperation[] = []
  const completed = new Set<string>()
  const pending = [...operations]
  while (pending.length > 0) {
    const ready = pending.filter(operation => (
      operation.dependsOn.every(dependency => completed.has(dependency))
    ))
    if (ready.length === 0) {
      throw new Error(
        `Migration plan has unresolved operation dependencies: ${pending.map(operation => (
          `${operation.id} -> [${operation.dependsOn.filter(dependency => !completed.has(dependency)).join(', ')}]`
        )).join('; ')}`,
      )
    }
    ready.sort((left, right) => (
      (PHASE[left.kind] ?? 99) - (PHASE[right.kind] ?? 99)
      || left.id.localeCompare(right.id)
    ))
    const next = ready[0] as SchemaOperation
    ordered.push(next)
    completed.add(next.id)
    pending.splice(pending.indexOf(next), 1)
  }
  return ordered
}

/**
 * Remove system substrate functions from migration artifact comparison.
 * @param schema - Physical schema snapshot.
 * @returns Snapshot without basis-owned utility functions.
 */
function withoutSubstrateFunctions(schema: PhysicalSchema): PhysicalSchema {
  return {
    ...schema,
    functions: schema.functions.filter(fn => !fn.name.startsWith('basis.')),
    grants: (schema.grants ?? []).filter(grant => !grant.function?.startsWith('basis.')),
  }
}

/**
 * Remove the migration ledger from a physical snapshot before comparing state.
 * @param schema - Physical schema snapshot.
 * @returns Snapshot without the ledger table.
 */
function stripMigrationLedger(schema: PhysicalSchema): PhysicalSchema {
  return {
    ...schema,
    grants: (schema.grants ?? []).filter(grant => grant.table !== 'basis.schema_migration'),
    tables: schema.tables.filter(table => table.name !== 'basis.schema_migration'),
  }
}

/**
 * Hash one physical snapshot in a key-stable form.
 * @param schema - Physical schema snapshot.
 * @param ignoreLedgerSchema - Whether ledger-created basis schema/grants are ignored.
 * @returns Stable SHA-256 digest.
 */
export function physicalHash(schema: PhysicalSchema, ignoreLedgerSchema = false): string {
  const stripped = stripMigrationLedger(schema)
  const canonical = stripped
  if (!ignoreLedgerSchema) return checksum(JSON.stringify(stableValue(canonical)))
  return checksum(JSON.stringify(stableValue({
    ...canonical,
    grants: (canonical.grants ?? []).filter(grant => grant.table !== 'basis'),
    schemas: (canonical.schemas ?? []).filter(name => name !== 'basis'),
  })))
}

/**
 * Recursively order object keys for deterministic JSON.
 * @param value - Arbitrary JSON-compatible value.
 * @returns Stable value.
 */
function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, child]) => [key, stableValue(child)]),
  )
}

/**
 * Turn a read-only plan into an immutable, reviewed migration artifact.
 * @param planResult - The plan to review.
 * @param options - Version and explicit resolutions.
 * @returns The approved artifact.
 * @throws {Error} When drift is present or required resolutions are missing.
 */
export function review(
  planResult: SchemaPlan,
  options: MigrationReviewOptions,
): MigrationArtifact {
  if (planResult.drift.length > 0) {
    throw new Error(`Migration plan has blocking drift: ${planResult.drift.join('; ')}`)
  }
  if (!planResult.actual || !planResult.desired) {
    throw new Error('Migration plan does not contain physical source and target snapshots')
  }
  if (!options.version.trim()) throw new Error('Migration version is required')
  const resolutions = new Map<string, MigrationResolution>()
  for (const resolution of options.resolutions ?? []) {
    if (resolutions.has(resolution.operationId)) {
      throw new Error(`Duplicate migration resolution for ${resolution.operationId}`)
    }
    resolutions.set(resolution.operationId, resolution)
  }
  const operations: SchemaOperation[] = []
  const ambiguityTables = new Set(planResult.ambiguities.flatMap(ambiguity => (
    ambiguity.split(' -> ').map(name => name.trim())
  )))
  for (const operation of planResult.operations) {
    if (ambiguityTables.size > 0 && operation.kind !== 'function' && [...ambiguityTables].some(name => (
      operation.target === name
      || operation.target.startsWith(`${name}:`)
      || operation.target.includes(`:${name}:`)
      || operation.sql.includes('"' + name + '"')
    ))) {
      continue
    }
    const resolution = resolutions.get(operation.id)
    if (resolution && !resolution.approved) {
      throw new Error(`Migration operation ${operation.id} was rejected`)
    }
    if (operation.risk === 'data' && (!resolution?.approved || !resolution.sql)) {
      throw new Error(`Migration operation ${operation.id} requires an explicit approved SQL resolution`)
    }
    operations.push(resolution?.sql === undefined ? operation : { ...operation, sql: resolution.sql })
  }
  for (const ambiguity of planResult.ambiguities) {
    const resolution = resolutions.get(`rename:${ambiguity}`)
    if (!resolution?.approved || !resolution.sql) {
      throw new Error(`Migration ambiguity "${ambiguity}" requires an explicit approved rename SQL resolution`)
    }
    operations.push({
      dependsOn: [],
      id: `rename:${ambiguity}`,
      kind: 'table',
      preconditions: ['explicit rename resolution approved'],
      risk: 'review',
      sql: resolution.sql,
      target: ambiguity,
    })
  }
  const artifact = {
    appRole: options.appRole,
    checksum: '',
    expected: planResult.desired,
    operations,
    planHash: checksum(JSON.stringify(planResult)),
    schema: options.schema,
    sourceHash: planResult.actualHash ?? physicalHash(planResult.actual),
    superuser: options.superuser,
    targetHash: planResult.desiredHash ?? physicalHash(planResult.desired),
    version: options.version,
  } satisfies MigrationArtifact
  artifact.checksum = artifactChecksum(artifact)
  return {
    ...artifact,
    checksum: artifact.checksum,
  }
}

/**
 * Validate the immutable checksum of a reviewed migration artifact.
 * @param artifact - Artifact to validate.
 * @throws {Error} When the checksum does not match the artifact contents.
 */
export function verifyMigrationArtifact(artifact: MigrationArtifact): void {
  if (artifactChecksum(artifact) !== artifact.checksum) {
    throw new MigrationError('MIGRATION_CHECKSUM', 'Migration artifact checksum does not match its contents')
  }
}

/** Options for applying one reviewed migration artifact. */
export interface MigrationApplyOptions {
  /** Verify the live source catalog against the artifact source hash; defaults to true. */
  readonly verifySource?: boolean,
}

/**
 * Install the canonical Basis substrate schema and its stable utility functions.
 *
 * This is not a Graph install. It owns `basis` once and never depends on a
 * Graph model. Callers install Graph schemas afterward.
 * @param sql - Trusted PostgreSQL capability with DDL privileges.
 * @param appRole - Restricted application role granted execute on the utilities.
 */
export async function installBasis(sql: BunSQL, appRole = 'basis_app'): Promise<void> {
  await sql.unsafe('create schema if not exists basis').simple()
  await sql.unsafe('drop function if exists basis.has_role(text) cascade').simple()
  await sql.unsafe('drop function if exists basis.enroll_identity(text, text, text, text) cascade').simple()
  await sql.unsafe('drop function if exists basis.resolve_identity(text) cascade').simple()
  await sql.unsafe(`
    CREATE OR REPLACE FUNCTION basis.has_role(target_schema text, role_id text)
    RETURNS boolean
    LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
    DECLARE
      present boolean;
    BEGIN
      EXECUTE format(
        'SELECT EXISTS (SELECT 1 FROM %I.%I ur ' ||
          'JOIN %I.%I u ON u."id" = ur."user.id" WHERE ur."role.id" = $1 ' ||
          'AND ur."user.id" = nullif(current_setting(''actor.id'', true), '''') ' ||
          'AND u."deletedAt" IS NULL)',
        target_schema,
        'UserRole',
        target_schema,
        'User'
      ) INTO present USING role_id;
      RETURN present;
    END $$;
  `).simple()
  await sql.unsafe('revoke all on function basis.has_role(text, text) from public').simple()
  await sql.unsafe(`
    CREATE OR REPLACE FUNCTION basis.resolve_identity(target_schema text, candidate text)
    RETURNS text
    LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
    DECLARE
      present text;
    BEGIN
      EXECUTE format(
        'SELECT u."id" FROM %I.%I u ' ||
          'WHERE u."id" = $1 AND u."deletedAt" IS NULL AND EXISTS (' ||
            'SELECT 1 FROM %I.%I e ' ||
            'WHERE e."user.id" = u."id" AND e."revoked" = false' ||
          ') LIMIT 1',
        target_schema, 'User', target_schema, 'ExternalIdentity'
      ) INTO present USING candidate;
      RETURN present;
    END $$;
  `).simple()
  await sql.unsafe('revoke all on function basis.resolve_identity(text, text) from public').simple()
  await sql.unsafe(
    `grant execute on function basis.resolve_identity(text, text) to ${JSON.stringify(appRole)}`,
  ).simple()
}

/**
 * Apply one reviewed migration artifact through the administrative connection.
 * @param sql - Trusted PostgreSQL capability with DDL privileges.
 * @param artifact - Reviewed immutable migration artifact.
 * @param options - Apply options; source verification is enabled by default.
 * @returns The apply result.
 * @throws {Error} On source drift, duplicate application, failed SQL, or verification failure.
 */
export async function applyMigration(
  sql: BunSQL,
  artifact: MigrationArtifact,
  options: MigrationApplyOptions = {},
): Promise<MigrationApplyResult> {
  if (artifactChecksum(artifact) !== artifact.checksum) {
    throw new MigrationError('MIGRATION_CHECKSUM', 'Migration artifact checksum does not match its contents')
  }
  if (artifact.operations.some(operation => /\bconcurrently\b/iu.test(operation.sql))) {
    return applyNontransactional(sql, artifact)
  }
  const execute = async (tx: BunSQL): Promise<MigrationApplyResult> => {
    if (artifact.schema) await tx.unsafe(`SET LOCAL search_path TO ${quote(artifact.schema)}`).simple()
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('basis.schema_migration', 0))`
    await tx`CREATE SCHEMA IF NOT EXISTS basis`
    await tx`
      CREATE TABLE IF NOT EXISTS basis.schema_migration (
        id text PRIMARY KEY,
        version text NOT NULL,
        checksum text NOT NULL UNIQUE,
        source_hash text NOT NULL,
        target_hash text NOT NULL,
        artifact jsonb NOT NULL,
        status text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `
    const duplicate = await tx<{ id: string }[]>`
      SELECT id FROM basis.schema_migration
      WHERE checksum = ${artifact.checksum} OR version = ${artifact.version}
      LIMIT 1
    `
    if (duplicate[0]) {
      throw new MigrationError('MIGRATION_DUPLICATE', `Migration ${artifact.version} was already applied`)
    }
    if (options.verifySource !== false) {
      const source = await introspect(tx)
      if (physicalHash(source, true) !== artifact.sourceHash) {
        throw new MigrationError(
          'MIGRATION_SOURCE_DRIFT',
          'Migration source catalog has drifted from the reviewed plan',
        )
      }
    }
    if (artifact.appRole) await installBasis(tx, artifact.appRole)
    for (const operation of artifact.operations) {
      if (/\bconcurrently\b/iu.test(operation.sql)) {
        throw new MigrationError(
          'MIGRATION_NONTRANSACTIONAL',
          `Nontransactional migration operation is not supported: ${operation.id}`,
        )
      }
      await tx.unsafe(operation.sql).simple()
    }
    const actual = withoutSubstrateFunctions(stripMigrationLedger(await introspect(tx)))
    const expected = withoutSubstrateFunctions(artifact.expected)
    const verification = plan({
      actual,
      appRole: artifact.appRole,
      desired: { physicalSchema: () => expected },
      previousPhysical: expected,
      superuser: artifact.superuser,
    })
    if (verification.drift.length > 0 || verification.operations.length > 0) {
      throw new MigrationError(
        'MIGRATION_VERIFICATION',
        `Migration verification failed: ${[
          ...verification.drift,
          ...verification.operations.map(operation => operation.id),
        ].join('; ')}`,
      )
    }
    await tx`
      INSERT INTO basis.schema_migration
        (id, version, checksum, source_hash, target_hash, artifact, status)
      VALUES (
        ${artifact.checksum},
        ${artifact.version},
        ${artifact.checksum},
        ${artifact.sourceHash},
        ${artifact.targetHash},
        ${JSON.stringify(artifact)}::jsonb,
        'applied'
      )
    `
    return {
      applied: true,
      checksum: artifact.checksum,
      operationCount: artifact.operations.length,
      targetHash: artifact.targetHash,
      version: artifact.version,
    }
  }
  return withMigrationContext(sql, execute)
}

let migrationSavepoint = 0

/**
 * Run migration work in the caller transaction when one exists, otherwise start one.
 * @param sql - Administrative SQL capability.
 * @param work - Transaction-scoped migration work.
 * @returns The work result.
 */
async function withMigrationContext<T>(
  sql: BunSQL,
  work: (tx: BunSQL) => Promise<T>,
): Promise<T> {
  const savepoint = `basis_migration_${migrationSavepoint += 1}`
  try {
    await sql.unsafe(`SAVEPOINT ${savepoint}`).simple()
  } catch (error) {
    if (!/transaction/i.test(error instanceof Error ? error.message : String(error))) throw error
    return sql.begin(work)
  }
  try {
    const result = await work(sql)
    await sql.unsafe(`RELEASE SAVEPOINT ${savepoint}`).simple()
    return result
  } catch (error) {
    await sql.unsafe(`ROLLBACK TO SAVEPOINT ${savepoint}`).simple()
    throw error
  }
}

/**
 * Calculate the deterministic checksum of a migration artifact.
 * @param artifact - Reviewed migration artifact.
 * @returns SHA-256 checksum.
 */
export function artifactChecksum(artifact: MigrationArtifact): string {
  return checksum(JSON.stringify({
    appRole: artifact.appRole,
    expected: artifact.expected,
    operations: artifact.operations,
    planHash: artifact.planHash,
    schema: artifact.schema,
    sourceHash: artifact.sourceHash,
    superuser: artifact.superuser,
    targetHash: artifact.targetHash,
    version: artifact.version,
  }))
}

/**
 * Apply an artifact containing PostgreSQL operations that cannot run in a transaction.
 * @param sql - Administrative PostgreSQL capability.
 * @param artifact - Reviewed immutable migration artifact.
 * @returns The apply result.
 */
async function applyNontransactional(
  sql: BunSQL,
  artifact: MigrationArtifact,
): Promise<MigrationApplyResult> {
  const reserved = await sql.reserve()
  try {
    const db = reserved as unknown as BunSQL
    const [previous] = await db<{ path: string }[]>`
      SELECT current_setting('search_path') AS path
    `
    if (artifact.schema) await db`SELECT set_config('search_path', ${artifact.schema}, FALSE)`
    await db`SELECT pg_advisory_lock(hashtextextended('basis.schema_migration', 0))`
    try {
      await db`CREATE SCHEMA IF NOT EXISTS basis`
      await db`
        CREATE TABLE IF NOT EXISTS basis.schema_migration (
          id text PRIMARY KEY,
          version text NOT NULL,
          checksum text NOT NULL UNIQUE,
          source_hash text NOT NULL,
          target_hash text NOT NULL,
          artifact jsonb NOT NULL,
          status text NOT NULL,
          applied_at timestamptz NOT NULL DEFAULT now()
        )
      `
      const duplicate = await db<{ id: string }[]>`
        SELECT id FROM basis.schema_migration
      WHERE checksum = ${artifact.checksum} OR version = ${artifact.version}
      LIMIT 1
      `
      if (duplicate[0]) {
        throw new MigrationError('MIGRATION_DUPLICATE', `Migration ${artifact.version} was already applied`)
      }
      const source = await introspect(db)
      if (physicalHash(source, true) !== artifact.sourceHash) {
        throw new MigrationError(
          'MIGRATION_SOURCE_DRIFT',
          'Migration source catalog has drifted from the reviewed plan',
        )
      }
      if (artifact.appRole) await installBasis(db, artifact.appRole)
      for (const operation of artifact.operations) await db.unsafe(operation.sql).simple()
      const actual = withoutSubstrateFunctions(stripMigrationLedger(await introspect(db)))
      const expected = withoutSubstrateFunctions(artifact.expected)
      const verification = plan({
        actual,
        appRole: artifact.appRole,
        desired: { physicalSchema: () => expected },
        previousPhysical: expected,
        superuser: artifact.superuser,
      })
      if (verification.drift.length > 0 || verification.operations.length > 0) {
        throw new MigrationError(
          'MIGRATION_VERIFICATION',
          `Migration verification failed: ${[
            ...verification.drift,
            ...verification.operations.map(operation => operation.id),
          ].join('; ')}`,
        )
      }
      await db`
        INSERT INTO basis.schema_migration
          (id, version, checksum, source_hash, target_hash, artifact, status)
        VALUES (
          ${artifact.checksum}, ${artifact.version}, ${artifact.checksum},
          ${artifact.sourceHash}, ${artifact.targetHash}, ${JSON.stringify(artifact)}::jsonb,
          'applied'
        )
      `
      return {
        applied: true,
        checksum: artifact.checksum,
        operationCount: artifact.operations.length,
        targetHash: artifact.targetHash,
        version: artifact.version,
      }
    } catch (error) {
      try {
        await db`
          INSERT INTO basis.schema_migration
            (id, version, checksum, source_hash, target_hash, artifact, status)
          VALUES (
            ${artifact.checksum}, ${artifact.version}, ${artifact.checksum},
            ${artifact.sourceHash}, ${artifact.targetHash}, ${JSON.stringify(artifact)}::jsonb,
            'failed'
          )
        `
      } catch {
        // Preserve the original failure; the ledger may not exist yet.
      }
      throw error
    } finally {
      await db`SELECT pg_advisory_unlock(hashtextextended('basis.schema_migration', 0))`
      if (previous?.path !== undefined) {
        await db`SELECT set_config('search_path', ${previous.path}, FALSE)`
      }
    }
  } finally {
    reserved.release()
  }
}

/**
 * Check whether the live catalog matches an approved migration expectation.
 * @param sql - Connected PostgreSQL capability.
 * @param artifact - Approved immutable migration artifact.
 * @returns Readiness status and concrete discrepancies.
 */
export async function readiness(
  sql: BunSQL,
  artifact: MigrationArtifact,
): Promise<MigrationReadiness> {
  if (artifactChecksum(artifact) !== artifact.checksum) {
    throw new MigrationError('MIGRATION_CHECKSUM', 'Migration artifact checksum does not match its contents')
  }
  return withMigrationContext(sql, async tx => {
    if (artifact.schema) await tx.unsafe(`SET LOCAL search_path TO ${quote(artifact.schema)}`).simple()
    const actual = withoutSubstrateFunctions(stripMigrationLedger(await introspect(tx)))
    const expected = withoutSubstrateFunctions(artifact.expected)
    const verification = plan({
      actual,
      appRole: artifact.appRole,
      desired: { physicalSchema: () => expected },
      previousPhysical: expected,
      superuser: artifact.superuser,
    })
    const discrepancies = [
      ...verification.drift,
      ...verification.operations.map(operation => operation.id),
    ]
    return {
      discrepancies,
      ready: discrepancies.length === 0,
      targetHash: artifact.targetHash,
    }
  })
}

/**
 * Hash canonical authoring source for deterministic snapshots.
 * @param source - Canonical JSON source.
 * @returns The SHA-256 hex digest.
 */
export function hash(source: string): string {
  return checksum(source)
}

/**
 * The canonical schema-planning capability.
 */
export const DDL = { apply: applyMigration, hash, introspect, plan, readiness, review }

/**
 * Normalize a function search_path setting.
 * @param value - Search path setting.
 * @returns Comparable search path text.
 */
function normalizeSearchPath(value: string): string {
  return normalizeDefinition(value.replace(/^search_path=/iu, ''))
}

/**
 * Compare two graph-managed role rows.
 * @param left - Previous or desired role.
 * @param right - Actual or desired role.
 * @returns Whether the role metadata is equal.
 */
function sameRole(left: PhysicalRole, right: PhysicalRole): boolean {
  return left.id === right.id
    && left.name === right.name
    && (left.description ?? '') === (right.description ?? '')
}

/**
 * Quote one SQL string literal.
 * @param value - Literal text.
 * @returns Quoted SQL literal.
 */
function sqlLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

/**
 * Compare authoritative generated policy artifacts directly.
 * @param left - Previous or desired generated policy.
 * @param right - Other generated policy.
 * @returns Whether the generated metadata is identical.
 */
function samePolicyIdentity(left: PhysicalPolicy, right: PhysicalPolicy): boolean {
  return left.sql === right.sql
    && left.table === right.table
    && left.definition === right.definition
    && left.command === right.command
    && left.permissive === right.permissive
    && [...left.roles ?? []].sort().join(',') === [...right.roles ?? []].sort().join(',')
}

/**
 * Compare a compiled index statement with PostgreSQL's catalog definition.
 * @param compiled - Canonical create-index SQL.
 * @param catalog - Catalog definition from `pg_get_indexdef`.
 * @returns Whether both describe the same index.
 */
function sameIndexDefinition(compiled: string, catalog: string): boolean {
  const desired = compiled.toLowerCase()
  const actual = catalog.toLowerCase()
  if (actual.includes(' where ') !== desired.includes(' where ')) return false
  if (actual.includes(' nulls not distinct') !== desired.includes(' nulls not distinct')) return false
  const expression = (value: string): boolean => /\b[a-z_][a-z0-9_]*\s*\(/u.test(
    value.replace(/\busing\s+[a-z]+\b/gu, ''),
  )
  return expression(actual) === expression(desired)
}

/**
 * Compare canonical and catalog operator classes.
 * @param expected - Canonical index.
 * @param actual - Catalog index.
 * @returns Whether both indexes use equivalent operator classes.
 */
function sameIndexOperatorClasses(expected: PhysicalIndex, actual: PhysicalIndex): boolean {
  const classes = expected.operatorClasses ?? []
  if (classes.length === 0) {
    if (actual.operatorClassDefaults === undefined) return true
    return actual.operatorClassDefaults.length > 0
      && actual.operatorClassDefaults.every(Boolean)
  }
  return sameOperatorClasses(classes, actual.operatorClasses ?? [])
}

/**
 * Compare canonical and catalog operator-class names.
 * @param expected - Canonical operator classes.
 * @param actual - Catalog operator classes.
 * @returns Whether the operators are equivalent.
 */
function sameOperatorClasses(expected: readonly string[], actual: readonly string[]): boolean {
  const normalize = (value: string): string => value.replace(/^public\./u, '').toLowerCase()
  return expected.map(normalize).join(',') === actual.map(normalize).join(',')
}

/**
 * Compare a compiled policy against PostgreSQL's catalog representation.
 * @param left - Compiled policy.
 * @param right - Catalog or compiled policy.
 * @returns Whether the policy metadata is equivalent at the catalog boundary.
 */
function sameCatalogPolicy(left: PhysicalPolicy, right: PhysicalPolicy): boolean {
  const definition = left.definition === undefined || right.definition === undefined
    ? left.definition === right.definition
    : normalizePolicyDefinition(left.definition) === normalizePolicyDefinition(right.definition)
  const command = left.command === undefined || right.command === undefined
    ? left.command === right.command
    : left.command === right.command
  const permissive = left.permissive === undefined || right.permissive === undefined
    ? left.permissive === right.permissive
    : left.permissive === right.permissive
  const roles = left.roles === undefined || right.roles === undefined
    ? left.roles === right.roles
    : [...left.roles].sort().join(',') === [...right.roles].sort().join(',')
  return definition && command && permissive && roles
}

/**
 * Normalize a PostgreSQL policy expression for catalog comparison.
 *
 * PostgreSQL rewrites equivalent expressions (casts, qualifiers, IS DISTINCT
 * FROM negation, aliases, and redundant parentheses) when storing a policy.
 * This comparison form removes those representation differences while
 * preserving literal contents and predicate values.
 * @param value - Policy definition text.
 * @returns Comparable policy definition.
 */
function normalizePolicyDefinition(value: string): string {
  const literals: string[] = []
  const protectedValue = value.replace(/'(?:''|[^'])*'/gu, literal => {
    literals.push(literal)
    return `\uE000${literals.length - 1}\uE001`
  })
  let normalized = protectedValue.toLowerCase().replace(/[";]/gu, '')
  normalized = normalized.replace(
    new RegExp(
      String.raw`::(?:double\s+precision|character\s+varying|timestamp(?:\s+with(?:out)?\s+time\s+zone)?|` +
      String.raw`time(?:\s+with(?:out)?\s+time\s+zone)?|numeric(?:\([0-9, ]+\))?|` +
      String.raw`[a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)?(?:\([0-9, ]+\))?(?:\[\])*)(?![a-z0-9_])`,
      'giu',
    ),
    '',
  )
  let previous: string
  do {
    previous = normalized
    normalized = normalized.replace(
      /(^|[\s(,=])(?!basis\.)[a-z_][a-z0-9_]*\./gu,
      (_match, prefix: string) => prefix,
    )
  } while (normalized !== previous)
  normalized = normalizeNotDistinct(normalized)
  normalized = stripPolicyParentheses(normalized)
  normalized = normalized.replace(/\s+/gu, '')
  return normalized.replace(/\uE000(\d+)\uE001/gu, (_match, index: string) => literals[Number(index)] ?? '')
}

/** SQL words that introduce a grouping parenthesis rather than a function call. */
const POLICY_GROUP_WORDS = new Set([
  'and', 'by', 'check', 'else', 'from', 'in', 'not', 'on', 'or', 'select',
  'then', 'using', 'when', 'where',
])

/**
 * Remove only redundant grouping parentheses from a policy expression.
 * @param expression - Policy expression with whitespace retained between tokens.
 * @returns Expression with redundant groups removed.
 */
/**
 * Rewrite PostgreSQL's `NOT (x IS DISTINCT FROM y)` form.
 * @param value - Normalized policy definition.
 * @returns The equivalent definition without the leading `NOT`.
 */
function normalizeNotDistinct(value: string): string {
  let result = value
  let cursor = 0
  while (true) {
    const start = result.indexOf('not (', cursor)
    if (start === -1) return result
    let depth = 1
    let index = start + 5
    while (index < result.length && depth > 0) {
      if (result[index] === '(') depth += 1
      else if (result[index] === ')') depth -= 1
      index += 1
    }
    if (depth !== 0) return result
    const close = index - 1
    const inner = result.slice(start + 5, close)
    const marker = ' is distinct from '
    const separator = inner.indexOf(marker)
    if (separator === -1) {
      cursor = close + 1
      continue
    }
    const rewritten = `${inner.slice(0, separator)} is not distinct from ${inner.slice(separator + marker.length)}`
    result = result.slice(0, start) + rewritten + result.slice(close + 1)
    cursor = start + rewritten.length
  }
}

/**
 * Remove redundant grouping parentheses from a normalized policy expression.
 * @param expression - Policy expression.
 * @returns Expression with redundant groups removed.
 */
function stripPolicyParentheses(expression: string): string {
  let result = ''
  let index = 0
  while (index < expression.length) {
    const character = expression[index] as string
    if (character !== '(') {
      result += character
      index += 1
      continue
    }
    let depth = 0
    let end = index
    for (; end < expression.length; end += 1) {
      if (expression[end] === '(') depth += 1
      else if (expression[end] === ')') {
        depth -= 1
        if (depth === 0) break
      }
    }
    if (end >= expression.length) {
      result += expression.slice(index)
      break
    }
    const content = expression.slice(index + 1, end)
    const before = /([A-Za-z_][A-Za-z0-9_]*)\s*$/u.exec(expression.slice(0, index))?.[1]?.toLowerCase()
    const after = /^\s*([A-Za-z_][A-Za-z0-9_]*)/u.exec(expression.slice(end + 1))?.[1]?.toLowerCase()
    const functionCall = before !== undefined && !POLICY_GROUP_WORDS.has(before)
    const inner = stripPolicyParentheses(content)
    if (functionCall) {
      result += `(${inner})`
    } else {
      const operator = topLevelPolicyOperator(inner)
      const keep = operator === 'or'
        ? before === 'and' || before === 'not' || after === 'and'
        : operator === 'and' && before === 'not'
      result += keep ? `(${inner})` : inner
    }
    index = end + 1
  }
  return result
}

/**
 * Read the lowest-precedence top-level boolean operator in one expression.
 * @param expression - Parenthesis-stripped expression.
 * @returns `or`, `and`, `not`, or undefined.
 */
function topLevelPolicyOperator(expression: string): string | undefined {
  let depth = 0
  let or = false
  let and = false
  let not = false
  for (let index = 0; index < expression.length; index += 1) {
    const character = expression[index]
    if (character === '(') depth += 1
    else if (character === ')') depth = Math.max(0, depth - 1)
    else if (/[A-Za-z_]/u.test(character as string) && depth === 0) {
      const word = /^([A-Za-z_][A-Za-z0-9_]*)/u.exec(expression.slice(index))?.[1]?.toLowerCase()
      if (word === 'or') or = true
      else if (word === 'and') and = true
      else if (word === 'not') not = true
      index += (word?.length ?? 1) - 1
    }
  }
  return or ? 'or' : and ? 'and' : not ? 'not' : undefined
}

/**
 * Normalize a function body without altering string literals.
 * @param value - Function body.
 * @returns Comparable body text.
 */
function normalizeBody(value: string): string {
  return value.replaceAll('\r\n', '\n').trim()
}

/**
 * Normalize SQL for defensive catalog comparison.
 * @param value - SQL or catalog expression.
 * @returns Comparable text.
 */
function normalizeDefinition(value: string): string {
  let normalized = ''
  let quoted = false
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index] as string
    if (character === "'") {
      normalized += character
      if (quoted && value[index + 1] === "'") {
        normalized += "'"
        index += 1
        continue
      }
      quoted = !quoted
      continue
    }
    if (quoted) {
      normalized += character
      continue
    }
    if (character === '"' || /\s/u.test(character)) continue
    normalized += character.toLowerCase()
  }
  return normalized.replaceAll('initiallyimmediate', '')
}

/** One token in a constrained PostgreSQL default expression. */
interface DefaultToken {
  /** Token kind. */
  readonly kind: 'identifier' | 'literal' | 'number' | 'symbol' | 'word',
  /** Exact token text. */
  readonly value: string,
}

/**
 * Tokenize one constrained PostgreSQL default expression.
 * @param value - Default expression.
 * @returns Tokens with literal contents preserved exactly.
 */
function tokenizeDefault(value: string): readonly DefaultToken[] {
  const tokens: DefaultToken[] = []
  let index = 0
  while (index < value.length) {
    const character = value[index] as string
    if (/\s/u.test(character)) {
      index += 1
      continue
    }
    if (character === "'") {
      const start = index
      index += 1
      while (index < value.length) {
        if (value[index] !== "'") {
          index += 1
          continue
        }
        if (value[index + 1] === "'") {
          index += 2
          continue
        }
        index += 1
        break
      }
      tokens.push({ kind: 'literal', value: value.slice(start, index) })
      continue
    }
    if (character === '"') {
      const start = index
      index += 1
      while (index < value.length) {
        if (value[index] !== '"') {
          index += 1
          continue
        }
        if (value[index + 1] === '"') {
          index += 2
          continue
        }
        index += 1
        break
      }
      tokens.push({ kind: 'identifier', value: value.slice(start, index) })
      continue
    }
    if (character === ':' && value[index + 1] === ':') {
      tokens.push({ kind: 'symbol', value: '::' })
      index += 2
      continue
    }
    if (/[A-Za-z_]/u.test(character)) {
      const start = index
      index += 1
      while (index < value.length && /[A-Za-z0-9_$]/u.test(value[index] as string)) index += 1
      tokens.push({ kind: 'word', value: value.slice(start, index) })
      continue
    }
    if (/[0-9]/u.test(character)) {
      const start = index
      index += 1
      while (index < value.length && /[0-9.eE+-]/u.test(value[index] as string)) index += 1
      tokens.push({ kind: 'number', value: value.slice(start, index) })
      continue
    }
    tokens.push({ kind: 'symbol', value: character })
    index += 1
  }
  return tokens
}

/**
 * Decode one standard PostgreSQL string literal.
 * @param value - Quoted literal token.
 * @returns Literal contents.
 */
function decodeDefaultLiteral(value: string): string {
  return value.slice(1, -1).replaceAll("''", "'")
}

/**
 * Encode one standard PostgreSQL string literal.
 * @param value - Literal contents.
 * @returns Quoted literal token.
 */
function encodeDefaultLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

/**
 * Sort JSON object keys recursively for canonical comparison.
 * @param value - Parsed JSON value.
 * @returns Canonically ordered value.
 */
function canonicalJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(item => canonicalJson(item))
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.keys(value as Record<string, unknown>)
      .sort()
      .map(key => [key, canonicalJson((value as Record<string, unknown>)[key])]),
  )
}

/**
 * Canonicalize one literal according to its explicit cast.
 * @param value - Quoted literal token.
 * @param type - Cast type without schema or whitespace.
 * @returns Canonical quoted literal, or undefined when the literal stays textual.
 */
function canonicalTypedLiteral(value: string, type: string): string | undefined {
  const text = decodeDefaultLiteral(value)
  if (type === 'json' || type === 'jsonb') {
    try {
      return encodeDefaultLiteral(JSON.stringify(canonicalJson(JSON.parse(text))))
    } catch {
      return undefined
    }
  }
  if (type === 'timestamptz' || type === 'timestampwithtimezone') {
    const milliseconds = Date.parse(text)
    if (Number.isFinite(milliseconds)) {
      return encodeDefaultLiteral(new Date(milliseconds).toISOString())
    }
  }
  return undefined
}

/**
 * Normalize one PostgreSQL default expression for comparison.
 * @param value - Catalog or authored default expression.
 * @returns Comparable expression text.
 */
function defaultKey(value: string | null | undefined): string {
  if (value === undefined || value === null) return ''
  const tokens = tokenizeDefault(value)
  const output: DefaultToken[] = []
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] as DefaultToken
    if (token.value !== '::') {
      output.push({
        kind: token.kind,
        value: token.kind === 'word' ? token.value.toLowerCase() : token.value,
      })
      continue
    }
    const type: string[] = []
    index += 1
    while (index < tokens.length) {
      const candidate = tokens[index] as DefaultToken
      if (
        candidate.kind === 'word'
        || candidate.kind === 'identifier'
        || candidate.value === '['
        || candidate.value === ']'
        || candidate.value === '.'
      ) {
        type.push(candidate.value)
        index += 1
        continue
      }
      break
    }
    index -= 1
    const previous = output.at(-1)
    if (previous?.kind === 'literal') {
      const canonical = canonicalTypedLiteral(previous.value, type.join('').toLowerCase())
      if (canonical !== undefined) output[output.length - 1] = { kind: 'literal', value: canonical }
    }
  }
  let normalized = output.map(token => token.value).join('')
  while (normalized.startsWith('(') && normalized.endsWith(')')) {
    normalized = normalized.slice(1, -1)
  }
  return normalized
}

/**
 * Whether two default expressions describe the same default.
 * @param left - Existing default.
 * @param right - Desired default.
 * @returns Whether they are equivalent.
 */
function sameDefault(left: string | null | undefined, right: string | null | undefined): boolean {
  return defaultKey(left) === defaultKey(right)
}

/**
 * Extract the strict semantics of one introspected enum check definition.
 *
 * The accepted shape is exactly a nullable guard plus one allowed-value
 * condition on the same column: `col IS NULL OR col IN (...)`,
 * `col = ANY (ARRAY[...])`, or the single-value `col = 'value'` form. Any extra
 * clause, wrong column, changed null guard, or unrecognized shape is rejected.
 * @param definition - PostgreSQL `pg_get_constraintdef` output.
 * @returns The checked column and allowed values, or undefined for any other shape.
 */
function enumCheckDefinition(
  definition: string,
): { readonly column: string, readonly values: readonly string[] } | undefined {
  const expression = stripOuterParens(definition.trim().replace(/^CHECK\s+/iu, ''))
  // Long anchored shape patterns stay single-line so the exact accepted grammar is auditable.

  const guard = /^\(?\s*"?([A-Za-z0-9_.]+)"?\s+IS\s+NULL\s*\)?\s+OR\s+\(?\s*"?([A-Za-z0-9_.]+)"?\s*/iu.exec(expression)
  if (!guard) return undefined
  const column = guard[1] as string
  if (guard[2] !== column) return undefined
  // eslint-disable-next-line @stylistic/max-len
  const value = /^(?:=\s*ANY\s*\(\s*ARRAY\s*\[([\s\S]+?)\]\s*\)|IN\s*\(([\s\S]+?)\)|=\s*'((?:[^']|'')*)'(?:\s*::[A-Za-z0-9_ ."]+)?)\s*\)?$/iu
    .exec(expression.slice(guard[0].length))
  if (!value) return undefined
  const valuesPart = value[1] ?? value[2] ?? (value[3] === undefined ? undefined : `'${value[3]}'`)
  if (!valuesPart) return undefined
  const values = enumLiterals(valuesPart)
  return values.length === 0 ? undefined : { column, values }
}

/**
 * Parse one comma-separated list of enum literals with only optional casts.
 * @param source - Literal list without surrounding brackets.
 * @returns The decoded values, or an empty array when extra tokens are present.
 */
function enumLiterals(source: string): readonly string[] {
  const values: string[] = []
  let remainder = source
  const literal = /'((?:[^']|'')*)'/gu
  let match: RegExpExecArray | null
  while ((match = literal.exec(source)) !== null) {
    values.push((match[1] as string).replaceAll("''", "'"))
    remainder = remainder.replace(match[0], '')
  }
  const residual = remainder
    .replace(/::[A-Za-z0-9_ ."]+/gu, '')
    .replaceAll(',', '')
    .trim()
  return residual === '' ? values : []
}

/**
 * Remove balanced parentheses that wrap the entire expression.
 * @param value - SQL expression.
 * @returns The unwrapped expression.
 */
function stripOuterParens(value: string): string {
  let result = value
  while (result.startsWith('(') && result.endsWith(')') && wrapsWholeExpression(result)) {
    result = result.slice(1, -1).trim()
  }
  return result
}

/**
 * Whether the first parenthesis closes at the final character.
 * @param value - SQL expression beginning and ending with parentheses.
 * @returns Whether the outer pair encloses the whole expression.
 */
function wrapsWholeExpression(value: string): boolean {
  let depth = 0
  let quoted = false
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index] as string
    if (character === "'") quoted = !quoted
    if (quoted) continue
    if (character === '(') depth += 1
    if (character === ')') {
      depth -= 1
      if (depth === 0) return index === value.length - 1
    }
  }
  return false
}

/**
 * Whether one desired enum check's semantics match the live check.
 * @param desired - Desired check.
 * @param actual - Live check.
 * @returns Whether both describe the same checked column and allowed-value set.
 */
function sameCheckValues(desired: PhysicalCheck, actual: PhysicalCheck): boolean {
  if (!desired.values) return true
  if (!actual.values || !desired.column || actual.column !== desired.column) return false
  const wanted = [...desired.values].sort().join('\u0000')
  const found = [...actual.values].sort().join('\u0000')
  return wanted === found
}

/**
 * Whether one desired index differs from a live index.
 * @param index - Desired index.
 * @param existing - Live index.
 * @returns Whether the index must be replaced.
 */
function indexChanged(index: PhysicalIndex, existing: PhysicalIndex): boolean {
  return existing.valid === false
    || (index.unique !== undefined && existing.unique !== index.unique)
    || (index.columns !== undefined && (existing.columns ?? []).join(',') !== index.columns.join(','))
    || (existing.method !== undefined && (index.method ?? 'btree') !== existing.method)
    || !sameIndexOperatorClasses(index, existing)
    || (existing.definition !== undefined && !sameIndexDefinition(index.sql, existing.definition))
}

/**
 * Build one add-column statement.
 * @param table - Owning table.
 * @param column - Typed column.
 * @returns The ALTER TABLE statement.
 */
function columnSql(table: string, column: PhysicalColumn): string {
  const nullable = column.nullable || column.primaryKey ? '' : ' NOT NULL'
  const defaultSql = column.default === undefined || column.default === null ? '' : ` DEFAULT ${column.default}`
  return `ALTER TABLE ${quote(table)} ADD COLUMN ${quoteColumn(column.name)} ${column.sqlType}${nullable}${defaultSql}`
}

/**
 * Compare two physical SQL type names.
 * @param left - Catalog type.
 * @param right - Desired type.
 * @returns Whether they are equivalent enough for planning.
 */
function sameType(left: string, right: string): boolean {
  if (left === 'ARRAY' && right.endsWith('[]')) return true
  if (right === 'ARRAY' && left.endsWith('[]')) return true
  const normalize = (value: string): string => value
    .replace('timestamp with time zone', 'timestamptz')
    .replace('timestamp without time zone', 'timestamp')
    .replace('double precision', 'double precision')
  return normalize(left) === normalize(right)
}

/**
 * Quote one PostgreSQL identifier.
 * @param identifier - Identifier or dotted name.
 * @returns Quoted identifier.
 */
function quote(identifier: string): string {
  return identifier.split('.').map(part => `"${part.replaceAll('"', '""')}"`).join('.')
}

/**
 * Quote one physical column identifier, including dotted reference columns.
 * @param identifier - Complete column name.
 * @returns Quoted identifier.
 */
function quoteColumn(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`
}
