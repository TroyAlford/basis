import type { TransactionSQL } from 'bun'
import { describe, expect, test } from 'bun:test'
import { toMatchSQL } from '../testing/toMatchSQL'
import { EntityDefinitions } from './EntityDefinitions'
import { MutationError, mutationRunner, recordTransition, validateTransactionState } from './Mutation'

expect.extend({ toMatchSQL })

const definitions = EntityDefinitions.load(JSON.stringify({
  entities: [
    {
      fields: [
        { field: 'age', maximum: 20, minimum: 0, nullable: true, type: 'Number' },
        { field: 'species', type: 'String' },
        { field: 'nickname', nullable: true, type: 'String' },
        { field: 'owner', nullable: true, target: 'User', type: 'Entity' },
      ],
      name: 'Pet',
    },
    {
      fields: [{ field: 'email', type: 'String' }],
      name: 'User',
    },
    {
      extends: 'User',
      fields: [{ field: 'department', type: 'String' }],
      name: 'Member',
    },
    {
      fields: [{ field: 'status', type: 'String' }],
      name: 'Job',
    },
    {
      fields: [
        { field: 'dueOn', nullable: true, type: 'Date' },
        { field: 'payload', nullable: true, type: 'JSON' },
      ],
      name: 'Entry',
    },
  ],
  relationships: [{
    between: [
      { field: 'pet', target: 'Pet' },
      { field: 'job', target: 'Job' },
    ],
    fields: [{ field: 'note', type: 'String' }],
    name: 'PetJob',
  }],
}))

/** Canonical created Entity root insert with intrinsic audit metadata. */
const AUDIT_ACTOR = '(SELECT u."id" FROM "User" u ' +
  "WHERE u.\"id\" = nullif(current_setting('actor.id', true), '') LIMIT 1)"

const AUDIT_ENTITY_INSERT = 'INSERT INTO "Entity" ("id", "name", "entity", "createdAt", "createdBy.id", ' +
  '"lastUpdatedAt", "lastUpdatedBy.id") VALUES ($1, $2, $3, ' +
  `statement_timestamp(), ${AUDIT_ACTOR}, ` +
  `statement_timestamp(), ${AUDIT_ACTOR})`

/** One recorded SQL call. */
interface SQLCall {
  /** SQL text. */
  readonly sql: string,
  /** Bound values. */
  readonly values: readonly unknown[],
}

/** A fake transaction client that records statements. */
class FakeSQL {
  /** Recorded calls. */
  readonly calls: SQLCall[] = []
  /** Rows returned by SELECT statements. */
  rows: Record<string, unknown>[] = []
  /** Rows returned by each keyed statement. */
  readonly keyedRows: { readonly rows: Record<string, unknown>[], readonly sql: string }[] = []
  /** Rows returned by the most recent keyed write. */
  lastKeyedRows: Record<string, unknown>[] = []
  /** Physical tables whose effective row security is active. */
  readonly activeTables = new Set<string>()
  /** Optional key predicate restricting which rows locks return. */
  lockFilter: ((keys: readonly string[]) => boolean) | undefined

  /**
   * Run one fake savepoint callback against the same recorded client.
   * @param nameOrWork - Optional savepoint name, or the work callback.
   * @param maybeWork - Work callback when a name was supplied.
   * @returns The work result.
   */
  async savepoint<T>(
    nameOrWork: string | ((sql: FakeSQL) => T | Promise<T>),
    maybeWork?: (sql: FakeSQL) => T | Promise<T>,
  ): Promise<T> {
    const work = typeof nameOrWork === 'string' ? maybeWork : nameOrWork
    if (!work) throw new Error('Savepoint requires a callback')
    return await work(this)
  }

  /**
   * Record and answer one statement.
   * @param sql - SQL text.
   * @param values - Bound values.
   * @returns The configured rows for SELECT, otherwise an empty array.
   */
  async unsafe(sql: string, values: readonly unknown[] = []): Promise<Record<string, unknown>[]> {
    this.calls.push({ sql, values })
    if (sql.includes('pg_advisory_xact_lock')) return []
    if (sql.includes('row_security_active')) {
      const tables = JSON.parse(String(values[0] ?? '[]')) as string[]
      return tables.map(name => ({ active: this.activeTables.has(name), name }))
    }
    if (sql.includes('policy_lock_delete_')) {
      const payload = JSON.parse(String(values[0] ?? '[]')) as string[][]
      return payload.flatMap((keys, ord) => (
        this.lockFilter?.(keys) === false ? [] : [{ ord }]
      ))
    }
    if (sql.includes('JOIN "population"') && sql.includes('FOR UPDATE OF "r"')) {
      const columns = [...sql.matchAll(/"population"\(([^)]+)\) AS \(VALUES/gu)]
        .flatMap(match => [...(match[1] as string).matchAll(/"([^"]+)"/gu)].map(item => item[1] as string))
      const keyNames = columns.filter(column => column.startsWith('k'))
      const joinMap = new Map([...sql.matchAll(
        /"r"\."([^"]+)" = "population"\."(k\d+)"/gu,
      )].map(match => [match[1] as string, match[2] as string] as const))
      const projections = [...sql.matchAll(/"r"\."([^"]+)" AS "([^"]+)"/gu)]
        .map(match => [match[1] as string, match[2] as string] as const)
      const rowPattern = new RegExp(
        String.raw`\((\d+), ((?:\$\d+(?:::\w+(?: \w+)?(?:\[\])?)?)` +
        String.raw`(?:, \$\d+(?:::\w+(?: \w+)?(?:\[\])?)?)*)\)`,
        'gu',
      )
      return [...sql.matchAll(rowPattern)].map(match => {
        const parameters = [...(match[2] as string).matchAll(/\$(\d+)/gu)]
        const keys = keyNames.map((_key, index) => (
          String(values[Number(parameters[index]?.[1]) - 1])
        ))
        return { keys, ord: Number(match[1]) }
      }).filter(row => this.lockFilter?.(row.keys) !== false).map(row => {
        const projected: Record<string, unknown> = { ord: row.ord }
        for (const [column, alias] of projections) {
          const keyName = joinMap.get(column)
          projected[alias] = keyName === undefined
            ? undefined
            : row.keys[Number(keyName.slice(1))]
        }
        return projected
      }).sort((left, right) => Number(left.ord) - Number(right.ord))
    }
    if (sql.trimEnd().endsWith('FOR UPDATE')) return []
    if (sql.includes('FROM "leaf_deleted"')) {
      return [...sql.matchAll(/\((\d+), \$(\d+)\)/gu)]
        .map(match => ({ id: values[Number(match[2]) - 1] }))
        .reverse()
    }
    if (sql.includes('RETURNING "population"."ord"')) {
      const tail = sql.slice(sql.indexOf('RETURNING "population"."ord"'))
      const keys = [...tail.matchAll(/(?:"r"\."([^"]+)")|(?:"population"\."k\d+" AS "([^"]+)")/gu)]
        .map(match => (match[1] ?? match[2]) as string)
      const set = sql.match(/ SET ([\s\S]*?) FROM "population"/u)?.[1] ?? ''
      const updates = new Map(
        [...set.matchAll(/"([^"]+)" = \$(\d+)/gu)]
          .map(match => [match[1] as string, values[Number(match[2]) - 1]] as const),
      )
      const rowPattern = new RegExp(
        String.raw`\((\d+), ((?:\$\d+(?:::\w+(?: \w+)?(?:\[\])?)?)` +
        String.raw`(?:, \$\d+(?:::\w+(?: \w+)?(?:\[\])?)?)*)\)`,
        'gu',
      )
      this.lastKeyedRows = [...sql.matchAll(rowPattern)]
        .map(match => {
          const row: Record<string, unknown> = { ord: Number(match[1]) }
          const parameters = [...(match[2] as string).matchAll(/\$(\d+)/gu)]
          keys.forEach((key, index) => {
            row[key] = updates.get(key) ?? values[Number(parameters[index]?.[1]) - 1]
          })
          return row
        })
        .reverse()
      this.keyedRows.push({ rows: this.lastKeyedRows, sql })
      return this.lastKeyedRows
    }
    if (
      /^(?:SELECT|WITH)\b/u.test(sql.trimStart())
      && sql.includes('JOIN "population"')
      && this.lastKeyedRows.length > 0
    ) {
      const projections = [...sql.matchAll(/"r"\."([^"]+)" AS "([^"]+)"/gu)]
      return this.lastKeyedRows.map(row => {
        const projected: Record<string, unknown> = { ord: row.ord }
        for (const match of projections) {
          projected[match[2] as string] = row[match[1] as string]
        }
        return projected
      })
    }
    if (/^(?:SELECT|WITH)\b/u.test(sql.trimStart())) return this.rows
    if (sql.includes('RETURNING "id"')) return this.rows
    return []
  }
}

/**
 * Build the mutation capability over a fake client.
 * @param sql - Fake client.
 * @returns The mutation vocabulary.
 */
function runner(sql: FakeSQL) {
  return mutationRunner(definitions, sql as unknown as TransactionSQL)
}

/**
 * Capture one mutation failure.
 * @param work - Work expected to fail.
 * @returns The captured error.
 */
async function failure(work: () => Promise<unknown>): Promise<MutationError> {
  try {
    await work()
  } catch (error) {
    if (error instanceof MutationError) return error
    throw error
  }
  throw new Error('Expected mutation to fail')
}

describe('Mutation', () => {
  test('validates canonical create values before any write', async () => {
    const sql = new FakeSQL()
    const mutations = runner(sql)
    expect(await mutations.create('Pet', [{ name: 'Toby', species: 'Frog' }]))
      .toEqual({ created: 1 })
    const writes = sql.calls.filter(call => call.sql.startsWith('INSERT'))
    expect(writes.map(call => call.sql)).toEqual([
      AUDIT_ENTITY_INSERT,
      'INSERT INTO "Pet" ("id", "species") VALUES ($1, $2)',
    ])
    expect(writes[0]?.values[1]).toBe('Toby')
    expect(writes[0]?.values[2]).toBe('Pet')
  })

  test('keeps mutation-specific JSON paths and calendar validation', async () => {
    const sql = new FakeSQL()
    const mutations = runner(sql)
    const cycle: unknown[] = []
    cycle.push(cycle)
    for (const payload of [cycle, Infinity, Number.MAX_SAFE_INTEGER + 1, new Date(), { nested: undefined }]) {
      const error = await failure(() => mutations.create('Entry', { name: 'Entry', payload }))
      expect(error.code).toBe('validation')
      expect(error.path).toBe('/values/payload')
      expect(error.message).toContain('must be valid JSON')
    }
    const invalid = await failure(() => mutations.create('Entry', { dueOn: '2026-02-30', name: 'Entry' }))
    expect(invalid.path).toBe('/values/dueOn')
    expect(sql.calls).toEqual([])
  })

  test('inserts the complete MTI chain with owned fields only', async () => {
    const sql = new FakeSQL()
    const mutations = runner(sql)
    expect(await mutations.create('Member', [{
      department: 'Engineering',
      email: 'ada@example.com',
      name: 'Ada',
    }])).toEqual({ created: 1 })
    expect(sql.calls.filter(call => call.sql.startsWith('INSERT')).map(call => call.sql)).toEqual([
      AUDIT_ENTITY_INSERT,
      'INSERT INTO "User" ("id", "email") VALUES ($1, $2)',
      'INSERT INTO "Member" ("id", "department") VALUES ($1, $2)',
    ])
  })

  test('reports payload-rooted validation paths for one and many values', async () => {
    const mutations = runner(new FakeSQL())
    const missing = await failure(() => mutations.create('Pet', { species: 'Frog' }))
    expect(missing.code).toBe('validation')
    expect(missing.path).toBe('/values/name')
    const batch = await failure(() => mutations.create('Pet', [
      { name: 'Toby', species: 'Frog' },
      { name: 7, species: 'Raccoon' },
    ]))
    expect(batch.path).toBe('/values/1/name')
    const unknown = await failure(() => mutations.create('Pet', {
      name: 'Toby',
      species: 'Frog',
      unknown: true,
    }))
    expect(unknown.path).toBe('/values/unknown')
    const readonly = await failure(() => mutations.create('Pet', {
      entity: 'User',
      name: 'Toby',
      species: 'Frog',
    }))
    expect(readonly.path).toBe('/values/entity')
    for (const field of ['createdAt', 'createdBy', 'deletedAt', 'lastUpdatedAt', 'lastUpdatedBy'] as const) {
      const audit = await failure(() => mutations.create('Pet', {
        [field]: null,
        name: 'Toby',
        species: 'Frog',
      }))
      expect(audit.path).toBe(`/values/${field}`)
    }
    const nullable = await failure(() => mutations.create('Pet', {
      name: 'Toby',
      nickname: null,
      species: null,
    }))
    expect(nullable.path).toBe('/values/species')
    const bounds = await failure(() => mutations.create('Pet', {
      age: 21,
      name: 'Toby',
      species: 'Frog',
    }))
    expect(bounds.path).toBe('/values/age')
    const endpoint = '00000000-0000-4000-8000-000000000001'
    const missingEndpoint = await failure(() => mutations.create('PetJob', {
      note: 'member',
      pet: endpoint,
    }))
    expect(missingEndpoint.code).toBe('validation')
    expect(missingEndpoint.path).toBe('/values/job')
    const prohibitedId = await failure(() => mutations.create('PetJob', {
      id: endpoint,
      job: endpoint,
      note: 'member',
      pet: endpoint,
    }))
    expect(prohibitedId.code).toBe('validation')
    expect(prohibitedId.path).toBe('/values/id')
    expect(prohibitedId.message).toContain('not a relationship field')
    expect(await mutations.create('Pet', [{
      name: 'Toby',
      owner: { entity: 'User', id: endpoint },
      species: 'Frog',
    }])).toEqual({ created: 1 })
    const incompatible = await failure(() => mutations.create('Pet', [{
      name: 'Toby',
      owner: { entity: 'Job', id: endpoint },
      species: 'Frog',
    }]))
    expect(incompatible.code).toBe('validation')
    expect(incompatible.path).toBe('/values/0/owner')
  })

  test('materializes finite iterables once and rejects implicit Map pairs', async () => {
    const sql = new FakeSQL()
    const mutations = runner(sql)
    let consumed = 0
    /**
     * Yield one valid and one invalid create value.
     * @yields {Readonly<Record<string, unknown>>} One create value.
     */
    function* values() {
      consumed += 1
      yield { name: 'Toby', species: 'Frog' }
      consumed += 1
      yield { name: 7, species: 'Raccoon' }
    }
    const error = await failure(() => mutations.create('Pet', values()))
    expect(error.path).toBe('/values/1/name')
    expect(consumed).toBe(2)
    expect(sql.calls).toHaveLength(0)
    const map = new Map([['toby', { name: 'Toby', species: 'Frog' }]])
    await expect(mutations.create(
      'Pet',
      map as unknown as Iterable<Readonly<Record<string, unknown>>>,
    )).rejects.toThrow('pass map.values()')
    expect(await mutations.create('Pet', map.values())).toEqual({ created: 1 })
  })

  test('rejects abstract targets and unknown entities with operation errors', async () => {
    const mutations = runner(new FakeSQL())
    const unknown = await failure(() => mutations.create('Ghost', { name: 'Boo' }))
    expect(unknown.code).toBe('operation')
    expect(unknown.message).toContain('Unknown entity')
    const abstract = await failure(() => mutations.create('User', {
      email: 'ada@example.com',
      name: 'Ada',
    }))
    expect(abstract.code).toBe('operation')
    expect(abstract.message).toContain('abstract')
  })

  test('validates canonical identity formats when an id is supplied', async () => {
    const mutations = runner(new FakeSQL())
    const error = await failure(() => mutations.create('Pet', {
      id: 'not-an-identity',
      name: 'Toby',
      species: 'Frog',
    }))
    expect(error.code).toBe('validation')
    expect(error.path).toBe('/values/id')
  })

  test('rejects readonly edit fields and reports the changes pointer', async () => {
    const mutations = runner(new FakeSQL())
    const readonly = await failure(() => mutations.edit('Pet', 'id == 1', { id: '1' }))
    expect(readonly.code).toBe('validation')
    expect(readonly.path).toBe('/changes/id')
    const entity = await failure(() => mutations.edit('Pet', 'id == 1', { entity: 'User' }))
    expect(entity.path).toBe('/changes/entity')
    for (const field of ['createdAt', 'createdBy', 'deletedAt', 'lastUpdatedAt', 'lastUpdatedBy'] as const) {
      const audit = await failure(() => mutations.edit('Pet', 'id == 1', { [field]: null }))
      expect(audit.path).toBe(`/changes/${field}`)
    }
    const unknown = await failure(() => mutations.edit('Pet', 'id == 1', { missing: true }))
    expect(unknown.path).toBe('/changes/missing')
  })

  test('uses the canonical filter compiler for mutation filters', async () => {
    const mutations = runner(new FakeSQL())
    const error = await failure(() => mutations.edit('Pet', 'missing == 1', { name: 'Toby' }))
    expect(error.code).toBe('filter')
    expect(error.message).toContain('missing')
    const endpoint = await failure(() => mutations.edit(
      'PetJob',
      "pet.missing == '00000000-0000-4000-8000-000000000001'",
      { note: 'member' },
    ))
    expect(endpoint.code).toBe('filter')
    expect(endpoint.message).toContain('missing')
  })

  test('rejects ambiguous upserts before changing values', async () => {
    const sql = new FakeSQL()
    sql.rows = [
      { entity: 'Pet', id: '00000000-0000-4000-8000-000000000001' },
      { entity: 'Pet', id: '00000000-0000-4000-8000-000000000002' },
    ]
    const mutations = runner(sql)
    const error = await failure(() => mutations.upsert(
      'Pet',
      'name == \'Toby\'',
      { name: 'Toby', species: 'Frog' },
    ))
    expect(error.code).toBe('cardinality')
    expect(sql.calls.some(call => call.sql.startsWith('INSERT'))).toBe(false)
  })

  test('bounds entity keyed edits and preserves correspondence for large populations', async () => {
    const entitySql = new FakeSQL()
    entitySql.rows = Array.from({ length: 12_000 }, (_value, index) => ({
      entity: 'Job',
      id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    }))
    expect(await runner(entitySql).edit('Job', {}, { status: 'done' }))
      .toEqual({ edited: 12_000 })
    const entityKeyed = entitySql.calls.filter(call => (
      call.sql.includes('RETURNING "population"."ord"')
    ))
    expect(entityKeyed.length).toBeLessThanOrEqual(5)
    expect(entityKeyed.every(call => call.sql.includes('UPDATE'))).toBe(true)
    const entityValues = Math.max(...entityKeyed.map(call => call.values.length))
    expect(entityValues).toBeGreaterThanOrEqual(12_000)
    expect(entityKeyed.every(call => call.values.length < 65_535)).toBe(true)
  })

  test('bounds relationship keyed edits and preserves correspondence for large populations', async () => {
    const relationshipSql = new FakeSQL()
    relationshipSql.rows = Array.from({ length: 20_000 }, (_value, index) => ({
      'job.id': `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
      'pet.id': `00000000-0000-4000-8001-${String(index).padStart(12, '0')}`,
    }))
    expect(await runner(relationshipSql).edit('PetJob', {}, { note: 'done' }))
      .toEqual({ edited: 20_000 })
    const relationshipKeyed = relationshipSql.calls.filter(call => (
      call.sql.includes('RETURNING "population"."ord"')
    ))
    expect(relationshipKeyed.length).toBeLessThanOrEqual(4)
    expect(relationshipKeyed.every(call => call.sql.includes('UPDATE'))).toBe(true)
    const relationshipValues = Math.max(...relationshipKeyed.map(call => call.values.length))
    expect(relationshipValues).toBeGreaterThanOrEqual(40_000)
    expect(relationshipKeyed.every(call => call.values.length < 65_535)).toBe(true)
  })

  test('splits oversized relationship edits within the parameter budget', async () => {
    const oversizedSql = new FakeSQL()
    const returnedPet = '00000000-0000-4000-8001-999999999999'
    oversizedSql.rows = Array.from({ length: 33_000 }, (_value, index) => ({
      'job.id': `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
      'pet.id': `00000000-0000-4000-8001-${String(index).padStart(12, '0')}`,
    }))
    expect(await runner(oversizedSql).edit('PetJob', {}, { pet: returnedPet }))
      .toEqual({ edited: 33_000 })
    const oversizedKeyed = oversizedSql.calls.filter(call => (
      call.sql.includes('RETURNING "population"."ord"')
    ))
    expect(oversizedKeyed.length).toBeGreaterThanOrEqual(2)
    expect(oversizedKeyed.length).toBeLessThanOrEqual(8)
    expect(oversizedKeyed.every(call => call.values.length < 65_535)).toBe(true)

    let lastApply = -1
    oversizedSql.keyedRows.forEach((entry, index) => {
      if (/ SET "pet\.id" = \$/u.test(entry.sql)) lastApply = index
    })
    const verification = oversizedSql.keyedRows.slice(lastApply + 1)
    expect(verification.length).toBeGreaterThan(1)
    expect(verification.length).toBeLessThanOrEqual(4)
    for (const statement of verification) {
      expect(statement.rows.length).toBeGreaterThan(0)
      expect(statement.rows.every((row, index, rows) => (
        index === 0 || Number(rows[index - 1]?.ord) > Number(row.ord)
      ))).toBe(true)
    }
    const returnedTuples = verification.flatMap(statement => statement.rows.map(row => (
      `${String(row['pet.id'])}:${String(row['job.id'])}`
    )))
    const expectedTuples = Array.from({ length: 33_000 }, (_value, index) => (
      `${returnedPet}:00000000-0000-4000-8000-${String(index).padStart(12, '0')}`
    ))
    expect(new Set(returnedTuples)).toEqual(new Set(expectedTuples))
    expect(oversizedSql.calls.every(call => call.values.length < 65_535)).toBe(true)
  })

  test('splits oversized relationship deletes within the parameter budget', async () => {
    const oversizedSql = new FakeSQL()
    oversizedSql.rows = Array.from({ length: 33_000 }, (_value, index) => ({
      'job.id': `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
      'pet.id': `00000000-0000-4000-8001-${String(index).padStart(12, '0')}`,
    }))
    expect(await runner(oversizedSql).delete('PetJob', {})).toEqual({ deleted: 33_000 })
    const oversizedDeletes = oversizedSql.calls.filter(call => (
      call.sql.includes('RETURNING "population"."ord"')
    ))
    expect(oversizedDeletes.length).toBeGreaterThan(1)
    expect(oversizedDeletes.length).toBeLessThanOrEqual(4)
    expect(oversizedDeletes.every(call => call.values.length < 65_535)).toBe(true)
    expect(oversizedSql.calls.every(call => call.values.length < 65_535)).toBe(true)
  })

  test('bounds scalar deletes for large populations', async () => {
    const scalarDeleteSql = new FakeSQL()
    scalarDeleteSql.rows = Array.from({ length: 66_000 }, (_value, index) => ({
      entity: 'Job',
      id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    }))
    expect(await runner(scalarDeleteSql).delete('Job', {})).toEqual({ deleted: 66_000 })
    const scalarDeletes = scalarDeleteSql.calls.filter(call => (
      call.sql.includes('FROM "leaf_deleted"')
    ))
    expect(scalarDeletes.length).toBeGreaterThan(1)
    expect(scalarDeletes.length).toBeLessThanOrEqual(4)
    expect(scalarDeletes.every(call => call.values.length < 65_535)).toBe(true)
  })

  test('tracks overlapping transition survivors by final identity population', async () => {
    const relationship = definitions.relationship('PetJob')
    const constraint = {
      description: 'Pet edge validation.',
      name: 'petEdgeValid',
      owner: 'PetJob',
      type: 'Validation',
      validator: 'validatePetJob',
      where: { field: 'note', operator: '$eq', value: 'valid' },
    }
    const validationEntities = {
      entity: () => undefined,
      relationship: (name: string) => (name === 'PetJob' ? relationship : undefined),
      validationConstraints: (name: string) => (name === 'PetJob' ? [constraint] : []),
    } as unknown as Parameters<typeof validateTransactionState>[0]
    const identity = (pet: string, job: string) => ({ keys: [pet, job], target: 'PetJob' })
    const a = identity('pet-a', 'job')
    const b = identity('pet-b', 'job')
    const c = identity('pet-c', 'job')
    for (const transitions of [
      [
        { after: b, before: a, changed: true },
        { after: c, before: b, changed: true },
      ],
      [
        { after: c, before: b, changed: true },
        { after: b, before: a, changed: true },
      ],
    ]) {
      const calls: { readonly sql: string, readonly values: readonly unknown[] }[] = []
      const sql = {
        unsafe: async (text: string, values: readonly unknown[]) => {
          calls.push({ sql: text, values })
          return Array.from({ length: values.length / 2 }, (_value, ord) => ({ ord, valid: true }))
        },
      }
      recordTransition(sql, transitions)
      await validateTransactionState(validationEntities, sql as never)
      expect(calls).toHaveLength(1)
      const tuples: string[] = []
      const recordedValues = calls[0]?.values ?? []
      for (let index = 0; index < recordedValues.length; index += 2) {
        tuples.push(`${String(recordedValues[index])}:${String(recordedValues[index + 1])}`)
      }
      expect(new Set(tuples)).toEqual(new Set(['pet-b:job', 'pet-c:job']))
      const failing = {
        unsafe: async (_text: string, values: readonly unknown[]) => (
          Array.from({ length: values.length / 2 }, (_value, ord) => ({ ord, valid: ord !== 0 }))
        ),
      }
      recordTransition(failing, transitions)
      await expect(validateTransactionState(validationEntities, failing as never))
        .rejects.toMatchObject({ code: 'constraint' })
    }
    const removalCalls: unknown[][] = []
    const removalSql = {
      unsafe: async (_text: string, values: readonly unknown[]) => {
        removalCalls.push([...values])
        return Array.from({ length: values.length / 2 }, (_value, ord) => ({ ord, valid: true }))
      },
    }
    recordTransition(removalSql, [{ after: c, before: a, changed: true }])
    await validateTransactionState(validationEntities, removalSql as never)
    expect(removalCalls).toEqual([['pet-c', 'job']])
  })

  test('compiles bulk creates as multi-row inserts with DEFAULT for omitted fields', async () => {
    const sql = new FakeSQL()
    const mutations = runner(sql)
    expect(await mutations.create('Pet', [
      { age: 3, name: 'Toby', species: 'Frog' },
      { name: 'Milo', nickname: null, species: 'Cat' },
    ])).toEqual({ created: 2 })
    const inserts = sql.calls.filter(call => call.sql.startsWith('INSERT'))
    expect(inserts).toHaveLength(2)
    expect(inserts[0]?.sql).toMatchSQL(`
      INSERT INTO "Entity" ("id", "name", "entity", "createdAt", "createdBy.id",
        "lastUpdatedAt", "lastUpdatedBy.id")
      VALUES ($1, $2, $3, statement_timestamp(), ${AUDIT_ACTOR}, statement_timestamp(), ${AUDIT_ACTOR}),
        ($4, $5, $6, statement_timestamp(), ${AUDIT_ACTOR}, statement_timestamp(), ${AUDIT_ACTOR})
    `)
    expect(inserts[0]?.values).toHaveLength(6)
    expect(inserts[0]?.values[1]).toBe('Toby')
    expect(inserts[0]?.values[2]).toBe('Pet')
    expect(inserts[0]?.values[4]).toBe('Milo')
    expect(inserts[0]?.values[5]).toBe('Pet')
    expect(inserts[1]?.sql).toMatchSQL(`
      INSERT INTO "Pet" ("id", "age", "species", "nickname")
      VALUES ($1, $2, $3, DEFAULT), ($4, DEFAULT, $5, $6)
    `)
    expect(inserts[1]?.values).toHaveLength(6)
    expect(inserts[1]?.values[1]).toBe(3)
    expect(inserts[1]?.values[2]).toBe('Frog')
    expect(inserts[1]?.values[4]).toBe('Cat')
    expect(inserts[1]?.values[5]).toBeNull()
  })

  test('rejects duplicate and oversized conditional edit batches before SQL', async () => {
    const sql = new FakeSQL()
    const mutations = runner(sql)
    const id = '00000000-0000-4000-8000-000000000001'
    const duplicate = await failure(() => mutations.edit('Pet', [
      { changes: { nickname: 'one' }, filter: { id } },
      { changes: { nickname: 'two' }, filter: { id } },
    ]))
    expect(duplicate.code).toBe('validation')
    expect(duplicate.path).toBe('/edits/1/filter/id')
    const missing = await failure(() => mutations.edit('Pet', [
      { changes: { nickname: 'one' }, filter: { species: 'Frog' } },
    ]))
    expect(missing.code).toBe('validation')
    expect(missing.path).toBe('/edits/0/filter/id')
    const unsupported = await failure(() => mutations.edit('Pet', [
      { changes: { nickname: 'one' }, filter: { filters: [], id } as never },
    ]))
    expect(unsupported.code).toBe('filter')
    expect(unsupported.path).toBe('/edits/0/filter')
    const invalid = await failure(() => mutations.edit('Pet', [
      { changes: { nickname: 'one' }, filter: { id, nickname: 7 } },
    ]))
    expect(invalid.code).toBe('validation')
    expect(invalid.path).toBe('/edits/0/filter/nickname')
    const readonly = await failure(() => mutations.edit('Pet', [
      { changes: { id }, filter: { id } },
    ]))
    expect(readonly.code).toBe('validation')
    expect(readonly.path).toBe('/edits/0/changes/id')
    const extra = await failure(() => mutations.edit('Pet', [
      { changes: { nickname: 'one' }, extra: true, filter: { id } } as never,
    ]))
    expect(extra.code).toBe('validation')
    expect(extra.path).toBe('/edits/0/extra')
    expect(await mutations.edit('Pet', [])).toEqual({ edited: 0, transitions: [] })
    const oversized = await failure(() => mutations.edit(
      'Pet',
      Array.from({ length: 1001 }, () => ({ filter: { id } }) as never),
    ))
    expect(oversized.code).toBe('validation')
    expect(oversized.message).toContain('maximum batch')
    expect(sql.calls).toHaveLength(0)
  })

  test('uses ordered native row locks and selects DELETE helpers only for active RLS', async () => {
    const ids = [
      '00000000-0000-4000-8000-000000000003',
      '00000000-0000-4000-8000-000000000001',
      '00000000-0000-4000-8000-000000000002',
    ]
    const editSql = new FakeSQL()
    editSql.rows = ids.map(id => ({ entity: 'Job', id }))
    expect(await runner(editSql).edit('Job', { status: 'ready' }, { status: 'done' }))
      .toEqual({ edited: 3 })
    const nativeLocks = editSql.calls.filter(call => (
      call.sql.includes('JOIN "population"') && call.sql.includes('FOR UPDATE OF "r"')
    ))
    expect(nativeLocks.length).toBeGreaterThanOrEqual(2)
    const jobLock = nativeLocks.find(call => call.sql.includes('FROM "Job" AS "r"'))
    expect(jobLock?.sql).toMatchSQL(`
      WITH "population"("ord", "k0") AS (VALUES (0, $1), (1, $2), (2, $3))
      SELECT "population"."ord" AS "ord", "r"."id" AS "id"
      FROM "Job" AS "r"
      JOIN "population" ON "r"."id" = "population"."k0"
      ORDER BY "population"."ord"
      FOR UPDATE OF "r"
    `)
    expect(jobLock?.values).toEqual([
      '00000000-0000-4000-8000-000000000001',
      '00000000-0000-4000-8000-000000000002',
      '00000000-0000-4000-8000-000000000003',
    ])
    const probes = editSql.calls.filter(call => (
      call.sql.includes('SET "id" = "id"') && call.sql.includes('JOIN "updated" ON')
    ))
    expect(probes.length).toBeGreaterThanOrEqual(1)
    expect(probes[0]?.values.slice(0, 3)).toEqual([
      '00000000-0000-4000-8000-000000000001',
      '00000000-0000-4000-8000-000000000002',
      '00000000-0000-4000-8000-000000000003',
    ])

    const activeDeleteSql = new FakeSQL()
    activeDeleteSql.rows = ids.slice(0, 2).map(id => ({ entity: 'Job', id }))
    activeDeleteSql.activeTables.add('Job')
    expect(await runner(activeDeleteSql).delete('Job', { status: 'ready' }))
      .toEqual({ deleted: 2 })
    const rlsQueries = activeDeleteSql.calls.filter(call => (
      call.sql.includes('row_security_active')
    ))
    expect(rlsQueries).toHaveLength(1)
    expect(JSON.parse(String(rlsQueries[0]?.values[0]))).toEqual(['Entity', 'Job'])
    const helperCalls = activeDeleteSql.calls.filter(call => (
      call.sql.includes('policy_lock_delete_')
    ))
    expect(helperCalls).toHaveLength(1)
    expect(JSON.parse(String(helperCalls[0]?.values[0]))).toEqual([
      ['00000000-0000-4000-8000-000000000001'],
      ['00000000-0000-4000-8000-000000000003'],
    ])
    expect(activeDeleteSql.calls.some(call => (
      call.sql.includes('FROM "Job" AS "r"') && call.sql.includes('FOR UPDATE OF "r"')
    ))).toBe(false)
    expect(activeDeleteSql.calls.some(call => (
      call.sql.includes('FROM "Entity" AS "r"') && call.sql.includes('FOR UPDATE OF "r"')
    ))).toBe(true)
  })

  test('never probes identities that were not locked', async () => {
    const lockedId = '00000000-0000-4000-8000-000000000001'
    const unlockedId = '00000000-0000-4000-8000-000000000002'
    const sql = new FakeSQL()
    sql.rows = [
      { entity: 'Job', id: unlockedId },
      { entity: 'Job', id: lockedId },
    ]
    sql.lockFilter = keys => keys[0] !== unlockedId
    expect(await runner(sql).edit('Job', { status: 'ready' }, { status: 'done' }))
      .toMatchObject({ edited: 1 })
    const probes = sql.calls.filter(call => (
      call.sql.includes('SET "id" = "id"') && call.sql.includes('JOIN "updated" ON')
    ))
    expect(probes.length).toBeGreaterThanOrEqual(1)
    expect(probes.some(call => call.values.some(value => value === unlockedId)))
      .toBe(false)
    expect(probes.every(call => call.values[0] === lockedId)).toBe(true)
  })

  test('compiles changed keyed writes with exact SQL', async () => {
    const job = new FakeSQL()
    job.rows = [{ entity: 'Job', id: '00000000-0000-4000-8000-000000000001' }]
    await runner(job).edit(
      'Job',
      { id: '00000000-0000-4000-8000-000000000001' },
      { status: 'done' },
    )
    const jobUpdate = job.calls.find(call => call.sql.includes('SET "status" = $2'))
    expect(jobUpdate?.sql).toMatchSQL(`
WITH "population"("ord", "k0") AS (VALUES (0, $1::text)), "targeted" AS (
  SELECT "population"."ord" AS "ord"
  FROM "Job" AS "r"
  JOIN "population" ON "r"."id" = "population"."k0"
  WHERE "r"."status" IS DISTINCT FROM $2
), "updated" AS (
  UPDATE "Job" AS "r" SET "status" = $2 FROM "population"
  WHERE "r"."id" = "population"."k0" AND ("r"."status" IS DISTINCT FROM $2)
  RETURNING "population"."ord" AS "ord", "r"."id" AS "id"
)
SELECT "population"."ord" AS "ord",
  CASE WHEN "updated"."ord" IS NULL THEN "population"."k0" ELSE "updated"."id" END AS "id",
  EXISTS (
    SELECT 1 FROM "targeted" "t"
    WHERE "t"."ord" = "population"."ord"
  ) AS "targeted",
  ("updated"."ord" IS NOT NULL) AS "changed"
FROM "population"
LEFT JOIN "updated" ON "updated"."ord" = "population"."ord"
`)
    expect(jobUpdate?.values).toEqual([
      '00000000-0000-4000-8000-000000000001',
      'done',
    ])

    const relationship = new FakeSQL()
    relationship.rows = [{
      'job.id': '00000000-0000-4000-8000-000000000001',
      'pet.id': '00000000-0000-4000-8000-000000000002',
    }]
    await runner(relationship).edit(
      'PetJob',
      { job: '00000000-0000-4000-8000-000000000001' },
      { pet: '00000000-0000-4000-8000-000000000003' },
    )
    const relationshipUpdate = relationship.calls.find(call => (
      call.sql.includes('SET "pet.id" = $3')
    ))
    expect(relationshipUpdate?.sql).toMatchSQL(`
WITH "population"("ord", "k0", "k1") AS (VALUES (0, $1::text, $2::text)), "targeted" AS (
  SELECT "population"."ord" AS "ord"
  FROM "PetJob" AS "r"
  JOIN "population" ON "r"."pet.id" = "population"."k0" AND "r"."job.id" = "population"."k1"
  WHERE "r"."pet.id" IS DISTINCT FROM $3
), "updated" AS (
  UPDATE "PetJob" AS "r"
  SET "pet.id" = $3, "lastUpdatedAt" = statement_timestamp(),
    "lastUpdatedBy.id" = (SELECT u."id" FROM "User" u
      WHERE u."id" = nullif(current_setting('actor.id', true), '') LIMIT 1)
  FROM "population"
  WHERE "r"."pet.id" = "population"."k0" AND "r"."job.id" = "population"."k1"
    AND ("r"."pet.id" IS DISTINCT FROM $3)
  RETURNING "population"."ord" AS "ord", "r"."pet.id" AS "pet.id", "r"."job.id" AS "job.id"
)
SELECT "population"."ord" AS "ord",
  CASE WHEN "updated"."ord" IS NULL THEN "population"."k0" ELSE "updated"."pet.id" END AS "pet.id",
  CASE WHEN "updated"."ord" IS NULL THEN "population"."k1" ELSE "updated"."job.id" END AS "job.id",
  EXISTS (
    SELECT 1 FROM "targeted" "t"
    WHERE "t"."ord" = "population"."ord"
  ) AS "targeted",
  ("updated"."ord" IS NOT NULL) AS "changed"
FROM "population"
LEFT JOIN "updated" ON "updated"."ord" = "population"."ord"
`)
    expect(relationshipUpdate?.values).toEqual([
      '00000000-0000-4000-8000-000000000002',
      '00000000-0000-4000-8000-000000000001',
      '00000000-0000-4000-8000-000000000003',
    ])
  })
})
