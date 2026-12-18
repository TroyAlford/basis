import type { CollectionMutationTarget, Filter, MutationRecord, OwnerDatabase, PhysicalSchema } from 'basis/server'
import { DDL, Graph, Operator } from 'basis/server'
import { e2e } from 'basis/testing'
import type { TransactionSQL } from 'bun'
import { expect } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { fixtureRows } from '../../../testing/e2e/graph'
import { preparedE2E } from '../../testing/e2eEnvironment'
import { runAsActor } from './ActorContext'
import { databaseOperations, PostgresDatabase, quoteIdentifier } from './Database'

const { attachments, documents, labels, projects, sections, tickets, users } = fixtureRows

const ticketOne = '00000000-0000-4000-8000-000000007001'
const ticketTwo = '00000000-0000-4000-8000-000000007002'
const labelOne = '00000000-0000-4000-8000-000000007101'
const labelTwo = '00000000-0000-4000-8000-000000007102'
const labelThree = '00000000-0000-4000-8000-000000007103'

interface AuditRow {
  readonly lastUpdatedAt: string,
  readonly lastUpdatedBy: string | null,
}

/**
 * Read one entity's last-update audit pair.
 * @param database - Owner-role database capability.
 * @param id - Entity identity.
 * @returns The saved audit projection.
 */
async function entityAudit(database: OwnerDatabase, id: string): Promise<AuditRow> {
  const [row] = await database.sql<AuditRow[]>`
    SELECT e."lastUpdatedAt"::TEXT AS "lastUpdatedAt", e."lastUpdatedBy.id" AS "lastUpdatedBy"
    FROM "Entity" e
    WHERE e."id" = ${id}
  `
  if (!row) throw new Error(`Audit row ${id} was not found`)
  return row
}

interface MeasuredStatement {
  readonly parameters: number,
  readonly sql: string,
}

/**
 * Wrap one native transaction client with actual client-boundary statement counting.
 * @param native - Native transaction client.
 * @param statements - Shared recorded statement list.
 * @returns A counting transaction proxy.
 */
function countingTransaction(
  native: TransactionSQL,
  statements: MeasuredStatement[],
): TransactionSQL {
  return new Proxy(native, {
    apply(target, _thisArg, args) {
      const template = args[0]
      const sql = Array.isArray(template)
        ? template.map((piece, index) => `${String(piece)}${index < args.length - 1 ? '?' : ''}`).join('')
        : String(template)
      statements.push({ parameters: Math.max(0, args.length - 1), sql })
      return Reflect.apply(target, target, args)
    },
    get(target, property) {
      if (property === 'unsafe') {
        const unsafe = target.unsafe.bind(target)
        return (sql: string, values?: readonly unknown[]) => {
          statements.push({ parameters: values?.length ?? 0, sql })
          return unsafe(sql as never, values as never)
        }
      }
      if (property === 'savepoint') {
        const savepoint = target.savepoint.bind(target)
        return async (...args: unknown[]) => {
          statements.push({ parameters: 0, sql: 'SAVEPOINT' })
          try {
            const result = await (savepoint as (...input: unknown[]) => Promise<unknown>)(...args)
            statements.push({ parameters: 0, sql: 'RELEASE SAVEPOINT' })
            return result
          } catch (error) {
            statements.push({ parameters: 0, sql: 'ROLLBACK TO SAVEPOINT' })
            throw error
          }
        }
      }
      const value = Reflect.get(target, property, target)
      if (typeof value !== 'function') return value
      return (...args: unknown[]) => Reflect.apply(value, target, args)
    },
  }) as TransactionSQL
}

/**
 * Run one operation on a borrowed restricted-role transaction and roll it back.
 * @param actor - Verified actor id, or null for anonymous.
 * @param work - Measured database work.
 * @returns The operation result and every counted SQL statement.
 */
async function measureTransaction<T>(
  actor: string | null,
  work: (database: OwnerDatabase, statements: MeasuredStatement[]) => Promise<T>,
): Promise<{ readonly result: T, readonly statements: readonly MeasuredStatement[] }> {
  const environment = preparedE2E()
  const appRole = environment.artifact.appRole ?? 'basis_app'
  const statements: MeasuredStatement[] = []
  const sentinel = new Error('measure transaction rollback')
  let result!: T
  try {
    await environment.ownerDatabase.sql.begin(async native => {
      await native.unsafe(
        `set local search_path to ${quoteIdentifier(environment.graph.schema)}, public, basis, pg_temp`,
      ).simple()
      await native.unsafe(`set local role ${quoteIdentifier(appRole)}`).simple()
      const counted = countingTransaction(native, statements)
      const database = new PostgresDatabase({
        entities: environment.graph.definitions,
        transaction: counted,
      })
      await runAsActor({ id: actor }, async () => {
        await database.connect()
        statements.length = 0
        result = await work(databaseOperations(database), statements)
      })
      throw sentinel
    })
  } catch (error) {
    if (error !== sentinel) throw error
  }
  return { result, statements }
}

/**
 * Run one independent committed or rolled-back restricted-role transaction.
 * @param actor - Verified actor id, or null for anonymous.
 * @param work - Transaction work.
 * @returns The work result.
 */
async function independent<T>(
  actor: string | null,
  work: (database: OwnerDatabase, pid: number) => Promise<T>,
): Promise<T> {
  const environment = preparedE2E()
  const appRole = environment.artifact.appRole ?? 'basis_app'
  return await environment.ownerDatabase.sql.begin(async native => {
    await native.unsafe(
      `set local search_path to ${quoteIdentifier(environment.graph.schema)}, public, basis, pg_temp`,
    ).simple()
    await native.unsafe(`set local role ${quoteIdentifier(appRole)}`).simple()
    const [pidRow] = await native<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`
    const database = new PostgresDatabase({
      entities: environment.graph.definitions,
      transaction: native,
    })
    return await runAsActor({ id: actor }, async () => {
      await database.connect()
      return await work(databaseOperations(database), Number(pidRow?.pid))
    })
  })
}

/**
 * Run one independent committed or rolled-back owner-role transaction.
 * @param actor - Verified actor bound to the transaction, or null.
 * @param work - Owner-role transaction work.
 * @returns The work result.
 */
async function independentOwner<T>(
  actor: string | null,
  work: (database: OwnerDatabase, pid: number) => Promise<T>,
): Promise<T> {
  const environment = preparedE2E()
  return await environment.ownerDatabase.sql.begin(async native => {
    await native.unsafe(
      `set local search_path to ${quoteIdentifier(environment.graph.schema)}, public, basis, pg_temp`,
    ).simple()
    const [pidRow] = await native<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`
    const database = new PostgresDatabase({
      entities: environment.graph.definitions,
      transaction: native,
    })
    return await runAsActor({ id: actor }, async () => {
      await database.connect()
      return await work(databaseOperations(database), Number(pidRow?.pid))
    })
  })
}

/**
 * Build one externally resolvable synchronization point.
 * @returns Its promise and resolver.
 */
function deferred<T = void>(): {
  readonly promise: Promise<T>,
  readonly resolve: (value: T | PromiseLike<T>) => void,
} {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>(input => {
    resolve = input
  })
  return { promise, resolve }
}

/**
 * Wait deterministically until one backend is blocked on a PostgreSQL lock.
 * @param pid - PostgreSQL backend pid.
 */
async function waitForLockWait(pid: number): Promise<void> {
  const environment = preparedE2E()
  for (let attempt = 0; attempt < 20_000; attempt += 1) {
    const [row] = await environment.ownerDatabase.sql<{ waiting: boolean }[]>`
      SELECT EXISTS (
        SELECT 1
        FROM pg_stat_activity
        WHERE pid = ${pid} AND wait_event_type = 'Lock'
      ) AS waiting
    `
    if (row?.waiting === true) return
    await new Promise<void>(resolve => setImmediate(resolve))
  }
  throw new Error(`PostgreSQL backend ${pid} never entered a lock wait`)
}

/**
 * Build one canonical multi-field equality filter for compatibility-path tests.
 * @param id - Label identity.
 * @param code - Label code precondition.
 * @returns The canonical conjunction filter.
 */
function labelFilter(id: string, code: string): Filter {
  return {
    filters: [
      { field: 'code', operator: Operator.Comparison.Equal, value: code },
      { field: 'id', operator: Operator.Comparison.Equal, value: id },
    ],
    operator: Operator.Logical.And,
  }
}

/**
 * Build one canonical AND conjunction from field equality values.
 * @param entries - Field equality map.
 * @returns The canonical filter.
 */
function equalityFilter(entries: Readonly<Record<string, unknown>>): Filter {
  const filters = Object.entries(entries).map(([field, value]) => ({
    field,
    operator: Operator.Comparison.Equal,
    value,
  }))
  if (filters.length === 1) return filters[0] as Filter
  return { filters, operator: Operator.Logical.And }
}

/**
 * Remove one committed Ticket cleanup row using the administrator capability.
 * @param id - Ticket identity.
 */
async function cleanupTicket(id: string): Promise<void> {
  await independent(users.ada, async database => {
    await database.delete('Ticket', { id })
  }).catch(() => undefined)
}

/**
 * Remove one committed Label cleanup row using the public delete capability.
 * @param filter - Label selector.
 */
async function cleanupLabelWhere(filter: Filter): Promise<void> {
  await independent(null, async database => {
    await database.delete('Label', filter)
  }).catch(() => undefined)
}

e2e('creates heterogeneous entity populations through one physical statement set', async ({ database }) => {
  expect(await database.create('Ticket', [
    {
      aliases: null,
      description: null,
      estimate: null,
      id: ticketOne,
      name: 'First ticket',
      owner: users.alice,
      project: projects.atlasRoadmap,
      rank: 5,
      severity: 'High',
      title: 'First ticket',
    },
    {
      id: ticketTwo,
      metadata: { kind: 'batch' },
      name: 'Second ticket',
      owner: users.alice,
      project: projects.atlasRoadmap,
      rank: 6,
      severity: 'Low',
      tags: ['batch', 'second'],
      title: 'Second ticket',
    },
  ])).toEqual({ created: 2 })

  expect(await database.query('Ticket', {
    fields: [
      'active',
      'aliases',
      'description',
      'estimate',
      'id',
      'metadata',
      'name',
      'score',
      'scores',
      'severity',
      'status',
      'tags',
      'title',
    ],
    orderBy: 'id',
    where: { id: ticketOne },
  })).toEqual([{
    active: true,
    aliases: null,
    description: null,
    estimate: null,
    id: ticketOne,
    metadata: {},
    name: 'First ticket',
    score: 0,
    scores: [],
    severity: 'High',
    status: 'Open',
    tags: [],
    title: 'First ticket',
  }])
  expect(await database.query('Ticket', {
    fields: ['id', 'metadata', 'tags', 'status', 'active'],
    where: { id: ticketTwo },
  })).toEqual([{
    active: true,
    id: ticketTwo,
    metadata: { kind: 'batch' },
    status: 'Open',
    tags: ['batch', 'second'],
  }])
}, { actor: users.alice })

e2e('creates composite relationship populations and returns their persisted endpoints', async ({ database }) => {
  const edges = [
    {
      attachment: attachments.unattachedFile,
      label: labels.unused,
      note: null,
      position: 8,
      project: projects.atlasRoadmap,
      quantity: 1,
      role: 'Editable',
    },
    {
      attachment: attachments.unattachedImage,
      label: labels.documentation,
      note: null,
      position: 9,
      project: projects.atlasRoadmap,
      quantity: 2,
      role: 'Locked',
    },
  ]
  expect(await database.create('ProjectAttachment', edges)).toEqual({ created: 2 })
  const [project] = await database.query<{
    attachmentEntries: { items: readonly Record<string, unknown>[] },
  }>('Project', {
    fields: [
      'id',
      'attachmentEntries{$orderBy:position,$limit:null}',
      'attachmentEntries.attachment',
      'attachmentEntries.label',
      'attachmentEntries.note',
      'attachmentEntries.position',
      'attachmentEntries.quantity',
      'attachmentEntries.role',
    ],
    where: { id: projects.atlasRoadmap },
  })
  const createdEdges = project?.attachmentEntries.items.filter(item => (
    item.attachment === attachments.unattachedFile
    || item.attachment === attachments.unattachedImage
  ))
  expect(createdEdges).toHaveLength(2)
  expect(createdEdges?.[0]).toMatchObject({
    attachment: attachments.unattachedFile,
    label: labels.unused,
    note: null,
    position: 8,
    quantity: 1,
    role: 'Editable',
  })
  expect(createdEdges?.[1]).toMatchObject({
    attachment: attachments.unattachedImage,
    label: labels.documentation,
    note: null,
    position: 9,
    quantity: 2,
    role: 'Locked',
  })
}, { actor: users.alice })

e2e('applies heterogeneous batch edits across field-owning tables and presence sets', async ({ database }) => {
  expect(await database.create('Ticket', [
    {
      description: 'Original first description',
      id: ticketOne,
      metadata: { preserved: true },
      name: 'First ticket',
      owner: users.alice,
      project: projects.atlasRoadmap,
      rank: 5,
      scores: [9],
      severity: 'High',
      title: 'First ticket',
    },
    {
      description: 'Original second description',
      id: ticketTwo,
      metadata: { change: false },
      name: 'Second ticket',
      owner: users.alice,
      project: projects.atlasRoadmap,
      rank: 6,
      scores: [8],
      severity: 'High',
      title: 'Second ticket',
    },
  ])).toEqual({ created: 2 })

  const result = await database.edit('Ticket', [
    {
      changes: {
        description: null,
        estimate: 4,
        name: 'First renamed',
        tags: ['changed', 'first'],
        title: 'First edited',
      },
      filter: { id: ticketOne, rank: 5, title: 'First ticket' },
    },
    {
      changes: {
        metadata: { change: true },
        scores: [1, 2],
        severity: 'Low',
      },
      filter: { id: ticketTwo, owner: users.alice, title: 'Second ticket' },
    },
  ])
  expect(result).toEqual({
    edited: 2,
    transitions: [
      {
        after: { keys: [ticketOne], target: 'Ticket' },
        before: { keys: [ticketOne], target: 'Ticket' },
        changed: true,
      },
      {
        after: { keys: [ticketTwo], target: 'Ticket' },
        before: { keys: [ticketTwo], target: 'Ticket' },
        changed: true,
      },
    ],
  })
  expect(await database.query('Ticket', {
    fields: [
      'description',
      'estimate',
      'id',
      'metadata',
      'name',
      'scores',
      'severity',
      'tags',
      'title',
    ],
    where: { id: ticketOne },
  })).toEqual([{
    description: null,
    estimate: 4,
    id: ticketOne,
    metadata: { preserved: true },
    name: 'First renamed',
    scores: [9],
    severity: 'High',
    tags: ['changed', 'first'],
    title: 'First edited',
  }])
  expect(await database.query('Ticket', {
    fields: [
      'description',
      'estimate',
      'id',
      'metadata',
      'name',
      'scores',
      'severity',
      'tags',
      'title',
    ],
    where: { id: ticketTwo },
  })).toEqual([{
    description: 'Original second description',
    estimate: null,
    id: ticketTwo,
    metadata: { change: true },
    name: 'Second ticket',
    scores: [1, 2],
    severity: 'Low',
    tags: [],
    title: 'Second ticket',
  }])
}, { actor: users.alice })

e2e('edits abstract targets across concrete descendants', async ({ database }) => {
  const result = await database.edit('WorkItem', [
    {
      changes: { description: 'Batch ticket description', status: 'InProgress' },
      filter: { id: tickets.api, status: 'Open' },
    },
    {
      changes: { description: 'Batch document description', status: 'InProgress' },
      filter: { id: documents.architecture, status: 'Open' },
    },
  ])
  expect(result).toEqual({
    edited: 2,
    transitions: [
      {
        after: { keys: [tickets.api], target: 'Ticket' },
        before: { keys: [tickets.api], target: 'Ticket' },
        changed: true,
      },
      {
        after: { keys: [documents.architecture], target: 'Specification' },
        before: { keys: [documents.architecture], target: 'Specification' },
        changed: true,
      },
    ],
  })
  expect(await database.query('Ticket', {
    fields: ['description', 'id', 'status'],
    where: { id: tickets.api },
  })).toEqual([{ description: 'Batch ticket description', id: tickets.api, status: 'InProgress' }])
  expect(await database.query('Specification', {
    fields: ['description', 'id', 'status'],
    where: { id: documents.architecture },
  })).toEqual([{
    description: 'Batch document description',
    id: documents.architecture,
    status: 'InProgress',
  }])
}, { actor: users.ada })

e2e('changes relationship endpoints and returns ordered identity transitions', async ({ database }) => {
  const beforeKeys = [projects.atlasRoadmap, attachments.diagram, labels.urgent]
  const afterKeys = [projects.atlasRoadmap, attachments.diagram, labels.unused]
  const beforeAudit = await preparedE2E().database.asOwner(async owner => {
    const [row] = await owner.sql<{
      createdAt: string,
      createdBy: string | null,
      lastUpdatedAt: string,
      lastUpdatedBy: string | null,
    }[]>`
      SELECT
        "createdAt"::text AS "createdAt",
        "createdBy.id" AS "createdBy",
        "lastUpdatedAt"::text AS "lastUpdatedAt",
        "lastUpdatedBy.id" AS "lastUpdatedBy"
      FROM "ProjectAttachment"
      WHERE "project.id" = ${projects.atlasRoadmap}::text
        AND "attachment.id" = ${attachments.diagram}::text
        AND "label.id" = ${labels.urgent}::text
    `
    return row
  })
  const result = await database.edit('ProjectAttachment', [
    {
      changes: { label: labels.unused, note: 'retargeted', quantity: 9 },
      filter: {
        attachment: attachments.diagram,
        label: labels.urgent,
        project: projects.atlasRoadmap,
        quantity: 5,
      },
    },
  ])
  expect(result).toEqual({
    edited: 1,
    transitions: [{
      after: { keys: afterKeys, target: 'ProjectAttachment' },
      before: { keys: beforeKeys, target: 'ProjectAttachment' },
      changed: true,
    }],
  })
  const [project] = await database.query<{
    attachmentEntries: { items: readonly Record<string, unknown>[] },
  }>('Project', {
    fields: [
      'attachmentEntries{$orderBy:position,$limit:null}',
      'attachmentEntries.attachment',
      'attachmentEntries.label',
      'attachmentEntries.note',
      'attachmentEntries.quantity',
    ],
    where: { id: projects.atlasRoadmap },
  })
  expect(project?.attachmentEntries.items).toEqual(expect.arrayContaining([{
    attachment: attachments.diagram,
    label: labels.unused,
    note: 'retargeted',
    quantity: 9,
  }]))
  expect(project?.attachmentEntries.items).not.toEqual(expect.arrayContaining([{
    attachment: attachments.diagram,
    label: labels.urgent,
  }]))
  const afterAudit = await preparedE2E().database.asOwner(async owner => {
    const [row] = await owner.sql<{
      createdAt: string,
      createdBy: string | null,
      lastUpdatedAt: string,
      lastUpdatedBy: string | null,
    }[]>`
      SELECT
        "createdAt"::text AS "createdAt",
        "createdBy.id" AS "createdBy",
        "lastUpdatedAt"::text AS "lastUpdatedAt",
        "lastUpdatedBy.id" AS "lastUpdatedBy"
      FROM "ProjectAttachment"
      WHERE "project.id" = ${projects.atlasRoadmap}::text
        AND "attachment.id" = ${attachments.diagram}::text
        AND "label.id" = ${labels.unused}::text
    `
    return row
  })
  expect(afterAudit?.createdAt).toBe(beforeAudit?.createdAt)
  expect(afterAudit?.createdBy).toBe(beforeAudit?.createdBy)
  expect(afterAudit?.lastUpdatedBy).toBe(users.alice)
  expect(afterAudit?.lastUpdatedAt).not.toBe(beforeAudit?.lastUpdatedAt)
}, { actor: users.alice })

e2e('denies relationship endpoint retargets that violate post-state authorization', async ({ database }) => {
  const before = await preparedE2E().database.asOwner(async owner => {
    const [row] = await owner.sql<{
      lastUpdatedAt: string,
      note: string | null,
      quantity: number,
    }[]>`
      SELECT "lastUpdatedAt"::text AS "lastUpdatedAt", "note", "quantity"
      FROM "ProjectAttachment"
      WHERE "project.id" = ${projects.atlasRoadmap}::text
        AND "attachment.id" = ${attachments.diagram}::text
        AND "label.id" = ${labels.urgent}::text
    `
    return row
  })
  await expect(database.edit('ProjectAttachment', [{
    changes: { note: 'denied', project: projects.cipherResearch, quantity: 99 },
    filter: {
      attachment: attachments.diagram,
      label: labels.urgent,
      project: projects.atlasRoadmap,
    },
  }])).rejects.toMatchObject({ code: 'authorization' })
  const after = await preparedE2E().database.asOwner(async owner => {
    const [row] = await owner.sql<{
      lastUpdatedAt: string,
      note: string | null,
      quantity: number,
    }[]>`
      SELECT "lastUpdatedAt"::text AS "lastUpdatedAt", "note", "quantity"
      FROM "ProjectAttachment"
      WHERE "project.id" = ${projects.atlasRoadmap}::text
        AND "attachment.id" = ${attachments.diagram}::text
        AND "label.id" = ${labels.urgent}::text
    `
    return row
  })
  expect(after).toEqual(before)
}, { actor: users.alice })

e2e('reports no-op batch edits without touching unchanged audit rows', async ({ database }) => {
  expect(await database.create('Label', [
    { code: 'batch-noop', color: null, id: labelOne, name: 'No-op label' },
    { code: 'batch-change', color: '#111111', id: labelTwo, name: 'Changed label' },
    { code: 'batch-empty', color: '#222222', id: labelThree, name: 'Empty label' },
  ])).toEqual({ created: 3 })
  const owner = preparedE2E().database
  const before = await owner.asOwner(async tx => ({
    changed: await entityAudit(tx, labelTwo),
    empty: await entityAudit(tx, labelThree),
    noop: await entityAudit(tx, labelOne),
  }))
  const result = await database.edit('Label', [
    { changes: { color: null }, filter: { code: 'batch-noop', id: labelOne } },
    { changes: { color: '#333333' }, filter: { code: 'batch-change', id: labelTwo } },
    { changes: {}, filter: { code: 'batch-empty', id: labelThree } },
  ])
  expect(result).toEqual({
    edited: 3,
    transitions: [
      {
        after: { keys: [labelOne], target: 'Label' },
        before: { keys: [labelOne], target: 'Label' },
        changed: false,
      },
      {
        after: { keys: [labelTwo], target: 'Label' },
        before: { keys: [labelTwo], target: 'Label' },
        changed: true,
      },
      {
        after: { keys: [labelThree], target: 'Label' },
        before: { keys: [labelThree], target: 'Label' },
        changed: false,
      },
    ],
  })
  const after = await owner.asOwner(async tx => ({
    changed: await entityAudit(tx, labelTwo),
    empty: await entityAudit(tx, labelThree),
    noop: await entityAudit(tx, labelOne),
  }))
  expect(after.noop).toEqual(before.noop)
  expect(after.empty).toEqual(before.empty)
  expect(after.changed.lastUpdatedAt).not.toBe(before.changed.lastUpdatedAt)
  expect(after.changed.lastUpdatedBy).toBe(users.alice)
}, { actor: users.alice })

e2e('rejects duplicate identities and malformed conditional edits before writing', async ({ database }) => {
  expect(await database.create('Label', {
    code: 'malformed-base',
    id: labelOne,
    name: 'Malformed base',
  })).toMatchObject({ id: labelOne })

  await expect(database.edit('Label', [
    { changes: { color: '#111111' }, filter: { id: labelOne } },
    { changes: { color: '#222222' }, filter: { id: labelOne } },
  ])).rejects.toMatchObject({ code: 'validation', path: '/edits/1/filter/id' })

  await expect(database.edit('Label', [
    { changes: { color: '#111111' }, filter: { code: 'missing-id' } },
  ])).rejects.toMatchObject({ code: 'validation', path: '/edits/0/filter/id' })

  await expect(database.edit('Label', [
    { changes: { color: '#111111' }, filter: { color: 7, id: labelOne } },
  ])).rejects.toMatchObject({ code: 'validation', path: '/edits/0/filter/color' })

  await expect(database.edit('Label', [
    {
      changes: { color: '#111111' },
      filter: { filters: [], id: labelOne, operator: Operator.Logical.And } as never,
    },
  ])).rejects.toMatchObject({ code: 'filter', path: '/edits/0/filter' })

  await expect(database.edit('Label', [
    { changes: { id: labelTwo }, filter: { id: labelOne } },
  ])).rejects.toMatchObject({ code: 'validation', path: '/edits/0/changes/id' })

  await expect(database.edit('Label', [
    { changes: { color: '#111111' }, extra: true, filter: { id: labelOne } } as never,
  ])).rejects.toMatchObject({ code: 'validation', path: '/edits/0/extra' })

  expect(await database.edit('Label', [])).toEqual({ edited: 0, transitions: [] })
  expect(await database.query('Label', {
    fields: ['color'],
    where: { id: labelOne },
  })).toEqual([{ color: null }])
}, { actor: users.alice })

e2e('rejects mixed authorized and unauthorized populations atomically', async ({ database }) => {
  await expect(database.edit('Ticket', [
    { changes: { title: 'Authorized batch value' }, filter: { id: tickets.api } },
    { changes: { title: 'Unauthorized batch value' }, filter: { id: tickets.ui } },
  ])).rejects.toMatchObject({ code: 'authorization', path: '/edits/1/filter' })
  expect(await database.query('Ticket', {
    fields: ['title'],
    where: { id: tickets.api },
  })).toEqual([{ title: 'API' }])
  expect(await database.query('Ticket', {
    fields: ['title'],
    where: { id: tickets.ui },
  })).toEqual([{ title: 'UI' }])
}, { actor: users.alice })

e2e('rejects stale compare-and-swap preconditions without partial writes', async ({ database }) => {
  expect(await database.create('Label', [
    { code: 'cas-one', color: '#111111', id: labelOne, name: 'CAS one' },
    { code: 'cas-two', color: '#222222', id: labelTwo, name: 'CAS two' },
  ])).toEqual({ created: 2 })

  await expect(database.edit('Label', [
    {
      changes: { color: '#333333' },
      filter: { code: 'cas-one', color: '#111111', id: labelOne },
    },
    {
      changes: { color: '#444444' },
      filter: { code: 'cas-two', color: '#999999', id: labelTwo },
    },
  ])).rejects.toMatchObject({ code: 'cardinality', path: '/edits/1/filter' })

  expect(await database.query('Label', {
    fields: ['color', 'id'],
    orderBy: 'id',
    where: {
      field: 'id',
      operator: Operator.Comparison.In,
      value: [labelOne, labelTwo],
    },
  })).toEqual([
    { color: '#111111', id: labelOne },
    { color: '#222222', id: labelTwo },
  ])

  expect(await database.create('Ticket', {
    id: ticketOne,
    name: 'Reference CAS ticket',
    owner: users.alice,
    project: projects.atlasRoadmap,
    rank: 5,
    severity: 'Low',
    title: 'Reference CAS ticket',
  })).toMatchObject({ id: ticketOne })
  expect(await database.edit('Ticket', [{
    changes: { title: 'Reference CAS updated' },
    filter: { id: ticketOne, owner: users.alice, project: projects.atlasRoadmap },
  }])).toEqual({
    edited: 1,
    transitions: [{
      after: { keys: [ticketOne], target: 'Ticket' },
      before: { keys: [ticketOne], target: 'Ticket' },
      changed: true,
    }],
  })
}, { actor: users.alice })

e2e('clears inverse collections with bulk entity snapshots and active record handles', async ({ database }) => {
  let records: readonly MutationRecord[] = []
  await database.tx(async sql => {
    const edited = await sql.edit('Section', { id: sections.design }, { heading: 'Design' })
    const section = edited.record as unknown as {
      readonly attachments: CollectionMutationTarget,
      readonly edit: (changes: Record<string, unknown>) => Promise<unknown>,
    }
    expect(typeof section.edit).toBe('function')
    const cleared = await section.attachments.clear()
    expect(cleared.$matched).toBe(2)
    expect(cleared.$total).toBe(0)
    records = cleared.items
    expect(records.map(record => record.id).sort()).toEqual([attachments.diagram, attachments.manual])
    for (const record of records) {
      expect(typeof record.edit).toBe('function')
      expect(record.annotations).toBeDefined()
    }
    expect(await records[0]?.edit({ filename: 'design-snapshot.png' })).toMatchObject({
      edited: 1,
      record: { filename: 'design-snapshot.png' },
    })
  })
  expect(await database.query('Attachment', {
    fields: ['id', 'section'],
    orderBy: 'id',
    where: {
      field: 'id',
      operator: Operator.Comparison.In,
      value: [attachments.diagram, attachments.manual],
    },
  })).toEqual([
    { id: attachments.diagram, section: null },
    { id: attachments.manual, section: null },
  ])
  await expect(records[0]?.edit({ filename: 'after-transaction.png' }))
    .rejects.toThrow(/no longer active/u)
}, { actor: users.alice })

e2e('retires bulk relationship snapshots after clearing a collection', async ({ database }) => {
  let records: readonly MutationRecord[] = []
  await database.tx(async sql => {
    const edited = await sql.edit('Project', { id: projects.atlasRoadmap }, { description: 'Clear snapshot' })
    const project = edited.record as unknown as {
      readonly attachmentEntries: CollectionMutationTarget,
    }
    const cleared = await project.attachmentEntries.clear()
    expect(cleared.$matched).toBe(4)
    records = cleared.items
    expect(records.length).toBe(4)
  })
  await expect(records[0]?.edit({ quantity: 99 })).rejects.toThrow(/no longer|removed/u)
}, { actor: users.alice })

e2e('validates multiple surviving batch subjects at transaction completion', async ({ database }) => {
  await expect(database.tx(async sql => {
    await sql.edit('Ticket', [
      {
        changes: { status: 'Closed' },
        filter: { id: tickets.api, status: 'Open' },
      },
      {
        changes: { status: 'Closed' },
        filter: { id: tickets.backlog, status: 'Open' },
      },
    ])
  })).rejects.toMatchObject({ code: 'constraint' })
  expect(await database.query('Ticket', {
    fields: ['id', 'status'],
    orderBy: 'id',
    where: {
      field: 'id',
      operator: Operator.Comparison.In,
      value: [tickets.api, tickets.backlog],
    },
  })).toEqual([
    { id: tickets.api, status: 'Open' },
    { id: tickets.backlog, status: 'Open' },
  ])
}, { actor: users.alice })

e2e('commits successful heterogeneous edits across parameter chunks', async () => {
  const ids = Array.from({ length: 100 }, (_value, index) => (
    `00000000-0000-4000-8000-${String(140_000 + index).padStart(12, '0')}`
  ))
  const tags = Array.from({ length: 700 }, (_value, index) => `tag-${index}`)
  const values = ids.map((id, index) => ({
    id,
    name: `Chunked edit ticket ${index}`,
    owner: users.alice,
    project: projects.atlasRoadmap,
    rank: 5,
    severity: 'Low' as const,
    title: `Chunked edit ticket ${index}`,
  }))
  const measured = await measureTransaction(users.alice, async (database, statements) => {
    await database.create('Ticket', values)
    statements.length = 0
    const result = await database.edit('Ticket', ids.map((id, index) => ({
      changes: { tags: tags.map(tag => `${index}-${tag}`) },
      filter: { id, title: `Chunked edit ticket ${index}` },
    })))
    const rows = await database.query<{ id: string, tags: readonly string[] }>('Ticket', {
      fields: ['id', 'tags'],
      limit: null,
      orderBy: 'id',
      where: {
        field: 'id',
        operator: Operator.Comparison.In,
        value: ids,
      },
    })
    return { result, rows }
  })
  expect(measured.result.result.edited).toBe(100)
  expect(measured.result.result.transitions.map(transition => transition.before.keys[0]))
    .toEqual(ids)
  expect(measured.result.result.transitions.every(transition => transition.changed)).toBe(true)
  expect(measured.result.rows).toHaveLength(100)
  for (const [index, row] of measured.result.rows.entries()) {
    expect(row.tags).toHaveLength(700)
    expect(row.tags[0]).toBe(`${index}-tag-0`)
    expect(row.tags[699]).toBe(`${index}-tag-699`)
  }
  const updates = measured.statements.filter(statement => (
    statement.sql.includes('UPDATE "WorkItem"')
  ))
  expect(updates.length).toBeGreaterThan(1)
  expect(measured.statements.every(statement => statement.parameters <= 65_000)).toBe(true)
}, { timeout: 30_000 })

e2e('shares common array bindings within the compiled parameter budget', async () => {
  const firstId = '00000000-0000-4000-8000-000000150001'
  const secondId = '00000000-0000-4000-8000-000000150002'
  const large = Array.from({ length: 25_000 }, (_value, index) => `value-${index}`)
  const values = [firstId, secondId].map((id, index) => ({
    id,
    name: `Shared binding ticket ${index}`,
    owner: users.alice,
    project: projects.atlasRoadmap,
    rank: 5,
    severity: 'Low' as const,
    title: `Shared binding ticket ${index}`,
  }))
  const measured = await measureTransaction(users.alice, async (database, statements) => {
    await database.create('Ticket', values)
    statements.length = 0
    const single = await database.edit('Ticket', { id: firstId }, { tags: large })
    const singleStatements = [...statements]
    statements.length = 0
    const folded = await database.edit('Ticket', [
      { changes: { tags: large }, filter: { id: firstId } },
      { changes: { tags: large }, filter: { id: secondId } },
    ])
    const foldedStatements = [...statements]
    let oversized: unknown
    try {
      await database.edit('Ticket', { id: firstId }, {
        tags: Array.from({ length: 65_000 }, (_value, index) => `large-${index}`),
      })
    } catch (error) {
      oversized = error
    }
    const rows = await database.query<{ id: string, tags: readonly string[] }>('Ticket', {
      fields: ['id', 'tags'],
      orderBy: 'id',
      where: equalityFilter({ id: secondId }),
    })
    return { folded, foldedStatements, oversized, rows, single, singleStatements }
  })
  expect(measured.result.single).toMatchObject({ edited: 1 })
  expect(measured.result.folded.edited).toBe(2)
  expect(measured.result.folded.transitions.map(transition => transition.changed))
    .toEqual([false, true])
  expect(measured.result.oversized).toMatchObject({ code: 'validation' })
  const singleUpdates = measured.result.singleStatements.filter(statement => (
    statement.sql.includes('UPDATE "WorkItem"') && statement.sql.includes('"tags"')
  ))
  expect(singleUpdates).toHaveLength(1)
  expect(singleUpdates.every(statement => statement.parameters <= 25_010)).toBe(true)
  const foldedUpdates = measured.result.foldedStatements.filter(statement => (
    statement.sql.includes('UPDATE "WorkItem"') && statement.sql.includes('"tags"')
  ))
  expect(foldedUpdates).toHaveLength(1)
  expect(foldedUpdates.every(statement => statement.parameters <= 25_010)).toBe(true)
  expect(measured.result.rows).toEqual([{
    id: secondId,
    tags: large,
  }])
  expect(measured.statements.every(statement => statement.parameters <= 65_000)).toBe(true)
}, { timeout: 30_000 })

e2e('locks restricted READ+DELETE actors and rejects stale inherited and direct guards', async () => {
  const inheritedId = randomUUID()
  const directId = randomUUID()
  const successId = randomUUID()
  const deniedId = randomUUID()
  const created: string[] = []
  try {
    await independent(users.alice, async database => {
      for (const [id, title, extra, rank] of [
        [inheritedId, 'Inherited guard before', { estimate: 5 }, 25],
        [directId, 'Direct guard row', { estimate: 5, severity: 'Low' as const }, 25],
        [successId, 'Restricted delete success', { estimate: 3 }, 25],
      ] as const) {
        await database.create('Ticket', {
          ...extra,
          id,
          name: title,
          owner: users.alice,
          rank,
          severity: id === directId ? 'Low' : 'Low',
          title,
        })
        created.push(id)
      }
    })
    await independent(users.ada, async database => {
      await database.create('Ticket', {
        estimate: 3,
        id: deniedId,
        name: 'Rank forty five denied',
        owner: users.alice,
        rank: 45,
        severity: 'Low',
        title: 'Rank forty five denied',
      })
      created.push(deniedId)
    })
    const runStaleRace = async (
      id: string,
      before: Record<string, unknown>,
      update: Record<string, unknown>,
      verify: Record<string, unknown>,
    ): Promise<void> => {
      const edited = deferred()
      const release = deferred()
      const updater = independent(users.ada, async database => {
        const result = await database.edit('Ticket', { id }, update)
        edited.resolve()
        await release.promise
        return result
      })
      await edited.promise
      const pidReady = deferred<number>()
      const deleter = independent(users.alice, async (database, backendPid) => {
        pidReady.resolve(backendPid)
        return await database.delete('Ticket', equalityFilter({ id, ...before }))
      })
      const backendPid = await pidReady.promise
      await waitForLockWait(backendPid)
      release.resolve()
      expect(await updater).toMatchObject({ edited: 1 })
      expect(await deleter).toEqual({ deleted: 0 })
      const rows = await independent(users.ada, async database => (
        database.query('Ticket', { fields: Object.keys(verify), where: { id } })
      ))
      expect(rows).toEqual([verify])
    }
    await runStaleRace(
      inheritedId,
      { title: 'Inherited guard before' },
      { title: 'Inherited guard after' },
      { title: 'Inherited guard after' },
    )
    await runStaleRace(
      directId,
      { severity: 'Low' },
      { severity: 'High' },
      { severity: 'High' },
    )
    expect(await independent(users.alice, async database => (
      database.delete('Ticket', equalityFilter({ id: successId, title: 'Restricted delete success' }))
    ))).toEqual({ deleted: 1 })
    expect(await independent(users.ada, async database => (
      database.query('Ticket', { fields: ['id'], where: { id: successId } })
    ))).toEqual([])
    expect(await independent(users.alice, async database => (
      database.delete('Ticket', equalityFilter({ id: deniedId, title: 'Rank forty five denied' }))
    ))).toEqual({ deleted: 0 })
    expect(await independent(users.ada, async database => (
      database.query('Ticket', { fields: ['id'], where: { id: deniedId } })
    ))).toEqual([{ id: deniedId }])
  } finally {
    for (const id of created) await cleanupTicket(id)
  }
}, { timeout: 30_000 })

e2e('upserts recheck stale selectors after locking instead of writing stale rows', async () => {
  const id = randomUUID()
  const base = `upsert-race-${id}`
  await independent(null, async database => {
    await database.create('Label', { code: base, id, name: 'Upsert race' })
  })
  try {
    const edited = deferred()
    const release = deferred()
    const updater = independent(null, async database => {
      const result = await database.edit('Label', { id }, { code: `${base}-winner` })
      edited.resolve()
      await release.promise
      return result
    })
    await edited.promise
    const pidReady = deferred<number>()
    const upsert = independent(null, async (database, backendPid) => {
      pidReady.resolve(backendPid)
      return await database.upsert('Label', { code: base }, {
        code: base,
        name: 'Upsert created after stale selector',
      })
    })
    const backendPid = await pidReady.promise
    await waitForLockWait(backendPid)
    release.resolve()
    await updater
    expect(await upsert).toMatchObject({
      created: 1,
      edited: 0,
      record: { code: base, name: 'Upsert created after stale selector' },
    })
    const rows = await independent(null, async database => (
      database.query('Label', {
        fields: ['code', 'id', 'name'],
        orderBy: 'code',
        where: equalityFilter({ id }),
      })
    ))
    expect(rows).toEqual([{
      code: `${base}-winner`,
      id,
      name: 'Upsert race',
    }])
  } finally {
    await cleanupLabelWhere(equalityFilter({ code: base }))
    await cleanupLabelWhere(equalityFilter({ id }))
  }
}, { timeout: 30_000 })

e2e('keeps create statement counts bounded across population sizes', async () => {
  const sizes = [1, 10, 100, 500]
  const counts: number[] = []
  for (const size of sizes) {
    const ids = Array.from({ length: size }, (_value, index) => (
      `00000000-0000-4000-8000-${String(100_000 + index).padStart(12, '0')}`
    ))
    const values = ids.map((id, index) => ({
      id,
      name: `Population ticket ${index}`,
      owner: users.alice,
      project: projects.atlasRoadmap,
      rank: 5,
      severity: 'Low' as const,
      title: `Population ticket ${index}`,
    }))
    const created = await measureTransaction(users.alice, async database => (
      database.create('Ticket', values)
    ))
    expect(created.result).toEqual({ created: size })
    const inserts = created.statements.filter(statement => (
      statement.sql.trimStart().startsWith('INSERT')
    ))
    expect(inserts).toHaveLength(3)
    expect(created.statements.every(statement => statement.parameters <= 65_000)).toBe(true)
    counts.push(created.statements.length)
  }
  expect(counts.every(count => count === counts[0])).toBe(true)
  expect(counts[0]).toBeLessThanOrEqual(12)
}, { timeout: 30_000 })

e2e('keeps batch edit statement counts bounded across population sizes', async () => {
  const sizes = [1, 10, 100, 500]
  const counts: number[] = []
  for (const size of sizes) {
    const ids = Array.from({ length: size }, (_value, index) => (
      `00000000-0000-4000-8000-${String(100_000 + index).padStart(12, '0')}`
    ))
    const values = ids.map((id, index) => ({
      id,
      name: `Population ticket ${index}`,
      owner: users.alice,
      project: projects.atlasRoadmap,
      rank: 5,
      severity: 'Low' as const,
      title: `Population ticket ${index}`,
    }))
    const edited = await measureTransaction(users.alice, async (database, statements) => {
      await database.create('Ticket', values)
      statements.length = 0
      return await database.edit('Ticket', ids.map((id, index) => ({
        changes: {
          ...(index % 2 === 0 ? { description: `Edited description ${index}` } : {}),
          title: `Edited ticket ${index}`,
        },
        filter: { id, title: `Population ticket ${index}` },
      })))
    })
    expect(edited.result.edited).toBe(size)
    expect(edited.result.transitions).toHaveLength(size)
    expect(edited.statements.every(statement => statement.parameters <= 65_000)).toBe(true)
    counts.push(edited.statements.length)
  }
  expect(counts.every(count => count === counts[0])).toBe(true)
  expect(counts[0]).toBeLessThanOrEqual(24)
}, { timeout: 30_000 })

e2e('chunks native array inserts by compiled parameter count and rolls back late failures', async () => {
  const tags = Array.from({ length: 700 }, (_value, index) => `tag-${index}`)
  const ids = Array.from({ length: 100 }, (_value, index) => (
    `00000000-0000-4000-8000-${String(110_000 + index).padStart(12, '0')}`
  ))
  const values = ids.map((id, index) => ({
    id,
    name: `Array ticket ${index}`,
    owner: users.alice,
    project: projects.atlasRoadmap,
    rank: 5,
    severity: 'Low' as const,
    tags,
    title: `Array ticket ${index}`,
  }))
  const chunked = await measureTransaction(users.alice, async database => (
    database.create('Ticket', values)
  ))
  expect(chunked.result).toEqual({ created: 100 })
  const inserts = chunked.statements.filter(statement => (
    statement.sql.trimStart().startsWith('INSERT')
  ))
  expect(inserts.length).toBeGreaterThan(3)
  expect(inserts.length).toBeLessThanOrEqual(5)
  expect(chunked.statements.every(statement => statement.parameters <= 65_000)).toBe(true)

  const invalidId = '00000000-0000-4000-8000-999999999999'
  const invalidOwner = '00000000-0000-4000-8000-999999999998'
  const failedIds = [...ids.slice(0, 99), invalidId]
  const failedValues = failedIds.map((id, index) => ({
    id,
    name: `Failed array ticket ${index}`,
    owner: index === failedIds.length - 1 ? invalidOwner : users.alice,
    project: projects.atlasRoadmap,
    rank: 5,
    severity: 'Low' as const,
    tags,
    title: `Failed array ticket ${index}`,
  }))
  const recovered = await measureTransaction(users.alice, async database => {
    let failure: unknown
    try {
      await database.create('Ticket', failedValues)
    } catch (error) {
      failure = error
    }
    const absent = await database.query<{ id: string }>('Ticket', {
      fields: ['id'],
      where: {
        field: 'id',
        operator: Operator.Comparison.In,
        value: [failedIds[0] as string, invalidId],
      },
    })
    const validId = '00000000-0000-4000-8000-000000119999'
    const created = await database.create('Ticket', {
      id: validId,
      name: 'Recovered ticket',
      owner: users.alice,
      project: projects.atlasRoadmap,
      rank: 5,
      severity: 'Low',
      title: 'Recovered ticket',
    })
    return { absent, created, failure }
  })
  expect(recovered.result.failure).toMatchObject({ code: 'constraint' })
  expect(recovered.result.absent).toEqual([])
  expect(recovered.result.created).toMatchObject({ id: '00000000-0000-4000-8000-000000119999' })
  const failedStatement = recovered.statements.find(statement => (
    statement.sql.includes('ROLLBACK TO SAVEPOINT')
  ))
  expect(failedStatement).toBeDefined()
}, { timeout: 30_000 })

e2e('chunks native array edits and rolls back earlier edit chunks on failure', async () => {
  const tags = Array.from({ length: 700 }, (_value, index) => `edit-tag-${index}`)
  const ids = Array.from({ length: 100 }, (_value, index) => (
    `00000000-0000-4000-8000-${String(120_000 + index).padStart(12, '0')}`
  ))
  const values = ids.map((id, index) => ({
    id,
    name: `Edit array ticket ${index}`,
    owner: users.alice,
    project: projects.atlasRoadmap,
    rank: 5,
    severity: 'Low' as const,
    title: `Edit array ticket ${index}`,
  }))
  const invalidOwner = '00000000-0000-4000-8000-999999999997'
  const measured = await measureTransaction(users.alice, async database => {
    await database.create('Ticket', values)
    let failure: unknown
    try {
      await database.edit('Ticket', ids.map((id, index) => ({
        changes: {
          ...(index === ids.length - 1 ? { owner: invalidOwner } : {}),
          tags: tags.map(tag => `${index}-${tag}`),
        },
        filter: { id, title: `Edit array ticket ${index}` },
      })))
    } catch (error) {
      failure = error
    }
    const restored = await database.query<{ id: string, tags: readonly string[] }>('Ticket', {
      fields: ['id', 'tags'],
      where: {
        field: 'id',
        operator: Operator.Comparison.In,
        value: [ids[0] as string, ids[ids.length - 1] as string],
      },
    })
    return { failure, restored }
  })
  expect(measured.result.failure).toMatchObject({ code: 'constraint' })
  expect(measured.result.restored).toEqual([
    { id: ids[0], tags: [] },
    { id: ids[ids.length - 1], tags: [] },
  ])
  const updates = measured.statements.filter(statement => (
    statement.sql.trimStart().startsWith('WITH')
    && statement.sql.includes('UPDATE "WorkItem"')
  ))
  expect(updates.length).toBeGreaterThanOrEqual(2)
  expect(measured.statements.every(statement => statement.parameters <= 65_000)).toBe(true)
}, { timeout: 30_000 })

e2e('serializes concurrent conditional edits and rechecks stale preconditions', async () => {
  const id = randomUUID()
  const code = `concurrent-edit-${id}`
  await independent(null, async database => {
    await database.create('Label', { code, id, name: 'Concurrent edit' })
  })
  try {
    const edited = deferred()
    const release = deferred()
    const first = independent(null, async database => {
      const result = await database.edit('Label', [{
        changes: { code: 'winner' },
        filter: { code, id },
      }])
      edited.resolve()
      await release.promise
      return result
    })
    await edited.promise
    const pidReady = deferred<number>()
    const second = independent(null, async (database, backendPid) => {
      pidReady.resolve(backendPid)
      return await database.edit('Label', [{
        changes: { code: 'loser' },
        filter: { code, id },
      }])
    }).then(
      result => ({ ok: true as const, result }),
      error => ({ error, ok: false as const }),
    )
    const pid = await pidReady.promise
    await waitForLockWait(pid)
    release.resolve()
    await first
    const outcome = await second
    if (!('error' in outcome)) throw new Error('Expected concurrent edit to reject')
    expect(outcome.error).toMatchObject({ code: 'cardinality' })
    const queried = await measureTransaction(null, async database => (
      database.query<{ code: string }>('Label', { fields: ['code'], where: { id } })
    ))
    expect(queried.result).toEqual([{ code: 'winner' }])

    await independent(null, async database => {
      await database.edit('Label', { id }, { code: 'existing-base' })
    })
    const existingEdited = deferred()
    const releaseExisting = deferred()
    const existingFirst = independent(null, async database => {
      const result = await database.edit(
        'Label',
        labelFilter(id, 'existing-base'),
        { code: 'existing-winner' },
      )
      existingEdited.resolve()
      await releaseExisting.promise
      return result
    })
    await existingEdited.promise
    const existingPidReady = deferred<number>()
    const existingSecond = independent(null, async (database, backendPid) => {
      existingPidReady.resolve(backendPid)
      return await database.edit(
        'Label',
        labelFilter(id, 'existing-base'),
        { code: 'existing-stale' },
      )
    })
    const existingPid = await existingPidReady.promise
    await waitForLockWait(existingPid)
    releaseExisting.resolve()
    expect(await existingFirst).toMatchObject({ edited: 1 })
    expect(await existingSecond).toEqual({ edited: 0 })
    const existing = await measureTransaction(null, async database => (
      database.query<{ code: string }>('Label', { fields: ['code'], where: { id } })
    ))
    expect(existing.result).toEqual([{ code: 'existing-winner' }])
  } finally {
    await independent(null, async database => {
      await database.delete('Label', { id })
    }).catch(() => undefined)
  }
}, { timeout: 30_000 })

e2e('serializes concurrent conditional deletions without deleting stale rows', async () => {
  const id = randomUUID()
  const code = `concurrent-delete-${id}`
  await independent(null, async database => {
    await database.create('Label', { code, id, name: 'Concurrent delete' })
  })
  try {
    const deleted = deferred()
    const release = deferred()
    const first = independent(null, async database => {
      const result = await database.delete('Label', labelFilter(id, code))
      deleted.resolve()
      await release.promise
      return result
    })
    await deleted.promise
    const pidReady = deferred<number>()
    const second = independent(null, async (database, backendPid) => {
      pidReady.resolve(backendPid)
      return await database.delete('Label', labelFilter(id, code))
    })
    const pid = await pidReady.promise
    await waitForLockWait(pid)
    release.resolve()
    const firstResult = await first
    const secondResult = await second
    expect(firstResult).toEqual({ deleted: 1 })
    expect(secondResult).toEqual({ deleted: 0 })
  } finally {
    await independent(null, async database => {
      await database.delete('Label', { id })
    }).catch(() => undefined)
  }
}, { timeout: 30_000 })

e2e('bounds owner-scoped conditional edits and deletes without inactive RLS helpers', async ({ database }) => {
  const id = randomUUID()
  const ownerDatabase = preparedE2E().database
  const title = 'Owner-scoped denied baseline'
  await ownerDatabase.asOwner(async owner => {
    expect(await owner.create('Ticket', {
      estimate: 3,
      id,
      name: title,
      owner: users.alice,
      rank: 45,
      severity: 'Low',
      title,
    })).toMatchObject({ id, title })
  })
  expect(await database.delete('Ticket', equalityFilter({ id, title }))).toEqual({ deleted: 0 })
  await ownerDatabase.asOwner(async owner => {
    expect(await owner.query('Ticket', { fields: ['id', 'title'], where: { id } }))
      .toEqual([{ id, title }])
    expect(await owner.edit(
      'Ticket',
      equalityFilter({ id, title }),
      { title: 'Owner three-argument edit' },
    )).toMatchObject({ edited: 1, record: { id, title: 'Owner three-argument edit' } })
    expect(await owner.edit('Ticket', [{
      changes: { title: 'Owner two-argument edit' },
      filter: { id, title: 'Owner three-argument edit' },
    }])).toMatchObject({
      edited: 1,
      transitions: [{
        after: { keys: [id], target: 'Ticket' },
        before: { keys: [id], target: 'Ticket' },
        changed: true,
      }],
    })
    expect(await owner.upsert(
      'Ticket',
      equalityFilter({ id, title: 'Owner two-argument edit' }),
      { title: 'Owner upsert edit' },
    )).toMatchObject({
      created: 0,
      edited: 1,
      record: { id, title: 'Owner upsert edit' },
    })
    expect(await owner.query('Ticket', { fields: ['id', 'title'], where: { id } }))
      .toEqual([{ id, title: 'Owner upsert edit' }])
    expect(await owner.delete(
      'Ticket',
      equalityFilter({ id, title: 'Owner upsert edit' }),
    )).toEqual({ deleted: 1 })
    expect(await owner.query('Ticket', { fields: ['id'], where: { id } })).toEqual([])
  })
}, { actor: users.alice })

e2e('rechecks conditional owner User deletes after native row locking', async () => {
  const id = randomUUID()
  const email = `owner-user-stale-${id}@example.com`
  const updatedEmail = `owner-user-stale-updated-${id}@example.com`
  await independentOwner(users.ada, async database => {
    await database.create('Contractor', {
      company: null,
      email,
      hourlyRate: null,
      id,
      name: 'Owner stale User',
    })
  })
  try {
    const edited = deferred()
    const release = deferred()
    const updater = independentOwner(users.ada, async database => {
      const result = await database.edit('Contractor', { id }, { email: updatedEmail })
      edited.resolve()
      await release.promise
      return result
    })
    await edited.promise
    const pidReady = deferred<number>()
    const deleter = independentOwner(users.ada, async (database, backendPid) => {
      pidReady.resolve(backendPid)
      return await database.delete('User', equalityFilter({ email, id }))
    })
    const pid = await pidReady.promise
    await waitForLockWait(pid)
    release.resolve()
    expect(await updater).toMatchObject({ edited: 1 })
    expect(await deleter).toEqual({ deleted: 0 })
    const rows = await independentOwner(users.ada, async database => await database.query(
      'User',
      { fields: ['deletedAt', 'email'], where: { id } },
    ))
    expect(rows).toEqual([{ deletedAt: null, email: updatedEmail }])
  } finally {
    await independentOwner(users.ada, async database => {
      await database.delete('User', { id }, { hard: true })
    }).catch(() => undefined)
  }
}, { timeout: 30_000 })

e2e('preserves nullable JSON relationship predicates during native update and delete', async ({ database }) => {
  const ownerDatabase = preparedE2E().database
  await ownerDatabase.asOwner(async owner => {
    expect(await owner.create('ProjectFlag', {
      label: labels.backend,
      metadata: null,
      note: 'SQL NULL metadata',
      project: projects.atlasRoadmap,
    })).toMatchObject({ label: labels.backend, note: 'SQL NULL metadata' })
    expect(await owner.create('ProjectFlag', {
      label: labels.urgent,
      metadata: { blocked: true },
      note: 'JSON object metadata',
      project: projects.atlasRoadmap,
    })).toMatchObject({ label: labels.urgent, note: 'JSON object metadata' })
    expect(await owner.create('ProjectFlag', {
      label: labels.unused,
      metadata: null,
      note: 'JSON null metadata',
      project: projects.atlasRoadmap,
    })).toMatchObject({ label: labels.unused, note: 'JSON null metadata' })
    await owner.sql.unsafe(
      'UPDATE "ProjectFlag" SET "metadata" = \'null\'::jsonb ' +
      'WHERE "project.id" = $1 AND "label.id" = $2',
      [projects.atlasRoadmap, labels.unused],
    )
  })
  expect(await database.sql<{
    label: string,
    note: string | null,
  }[]>`
    SELECT "label.id" AS "label", "note"
    FROM "ProjectFlag"
    WHERE "project.id" = ${projects.atlasRoadmap}
    ORDER BY "label.id"
  `).toEqual([{ label: labels.backend, note: 'SQL NULL metadata' }])
  const sqlNullFilter = equalityFilter({ label: labels.backend, project: projects.atlasRoadmap })
  const objectFilter = equalityFilter({ label: labels.urgent, project: projects.atlasRoadmap })
  const jsonNullFilter = equalityFilter({ label: labels.unused, project: projects.atlasRoadmap })
  expect(await database.edit(
    'ProjectFlag',
    sqlNullFilter,
    { note: 'SQL NULL updated' },
  )).toMatchObject({
    edited: 1,
    record: { label: labels.backend, note: 'SQL NULL updated' },
  })
  await expect(database.edit(
    'ProjectFlag',
    sqlNullFilter,
    { metadata: { blocked: true } },
  )).rejects.toMatchObject({ code: 'authorization' })
  expect(await database.edit(
    'ProjectFlag',
    objectFilter,
    { note: 'Denied object update' },
  )).toEqual({ edited: 0 })
  expect(await database.delete('ProjectFlag', objectFilter)).toEqual({ deleted: 0 })
  expect(await database.delete('ProjectFlag', jsonNullFilter)).toEqual({ deleted: 0 })
  expect(await database.delete('ProjectFlag', sqlNullFilter)).toEqual({ deleted: 1 })
  await ownerDatabase.asOwner(async owner => {
    const rows = await owner.sql<{
      isJsonNull: boolean,
      isSqlNull: boolean,
      label: string,
      note: string | null,
    }[]>`
      SELECT "label.id" AS "label", "note",
        ("metadata" IS NULL) AS "isSqlNull",
        ("metadata" = 'null'::jsonb) AS "isJsonNull"
      FROM "ProjectFlag"
      WHERE "project.id" = ${projects.atlasRoadmap}
      ORDER BY "label.id"
    `
    expect(rows).toEqual([
      { isJsonNull: false, isSqlNull: false, label: labels.urgent, note: 'JSON object metadata' },
      { isJsonNull: true, isSqlNull: false, label: labels.unused, note: 'JSON null metadata' },
    ])
  })
}, { actor: users.alice })

e2e('runs plain authorization-disabled mutations without Graph action functions', async () => {
  const environment = preparedE2E()
  const rollback = new Error('plain database proof rollback')
  const empty: PhysicalSchema = {
    constraints: [],
    extensions: [],
    functions: [],
    grants: [],
    policies: [],
    roles: [],
    schemas: ['public'],
    tables: [],
    triggers: [],
  }
  try {
    await environment.ownerDatabase.sql.begin(async native => {
      const plainGraph = new Graph({
        entities: [{
          fields: [{ field: 'title', type: 'String' }],
          name: 'PlainNote',
        }],
      })
      const artifact = DDL.review(DDL.plan({
        actual: empty,
        appRole: 'basis_app',
        desired: { physicalSchema: () => plainGraph.physicalSchema('basis_app', false, false) },
        superuser: false,
      }), {
        appRole: 'basis_app',
        schema: 'public',
        superuser: false,
        version: `plain-${randomUUID()}`,
      })
      await DDL.apply(native, artifact, { verifySource: false })
      const [functions] = await native<{ count: number }[]>`
        SELECT COUNT(*)::INT AS "count"
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname LIKE 'policy_%'
      `
      expect(functions?.count).toBe(0)
      const database = new PostgresDatabase({
        entities: plainGraph.definitions,
        transaction: native,
      })
      await runAsActor({ id: null }, async () => {
        await database.connect()
        const created = await database.create('PlainNote', {
          name: 'Plain note',
          title: 'Plain',
        }) as MutationRecord
        const id = String(created.id)
        expect(created).toMatchObject({ title: 'Plain' })
        expect(await database.edit('PlainNote', { id }, { title: 'Edited' })).toMatchObject({
          edited: 1,
          record: { id, title: 'Edited' },
        })
        expect(await database.upsert('PlainNote', { id }, { title: 'Upserted' })).toMatchObject({
          created: 0,
          edited: 1,
          record: { id, title: 'Upserted' },
        })
        expect(await database.delete(
          'PlainNote',
          equalityFilter({ id, title: 'Upserted' }),
        )).toEqual({ deleted: 1 })
        expect(await database.query('PlainNote', { fields: ['id', 'title'], where: { id } }))
          .toEqual([])
        await database.close()
      })
      throw rollback
    })
  } catch (error) {
    if (error !== rollback) throw error
  }
})
