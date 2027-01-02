import { Operator } from 'basis/server'
import { e2e } from 'basis/testing'
import { expect } from 'bun:test'
import { fixtureRows } from '../../../testing/e2e/graph'
import { FieldType } from '../../utilities/query/FieldType'
import { compileRowPredicate } from '../../utilities/query/RowPredicate'

const { accounts, attachments, projects, tickets, users, workspaces } = fixtureRows

/**
 * Project one exact list of identities.
 * @param rows - Query rows.
 * @returns Ordered identities.
 */
function ids(rows: readonly { id: string }[]): string[] {
  return rows.map(row => row.id)
}

e2e('resolves concrete and polymorphic query targets without sibling leakage', async ({ database }) => {
  const visibleUsers = await database.query<{ id: string, name: string }>('User', {
    fields: ['id', 'name'],
    orderBy: 'name',
  })
  expect(visibleUsers).toEqual([
    { id: users.ada, name: 'Ada' },
    { id: users.alice, name: 'Alice' },
    { id: users.blocked, name: 'Blocked' },
    { id: users.bob, name: 'Bob' },
    { id: users.claire, name: 'Claire' },
    { id: users.contractorDan, name: 'Dan' },
    { id: users.disposable, name: 'Disposable' },
    { id: users.eve, name: 'Eve' },
    { id: users.retired, name: 'Retired' },
  ])

  const employees = await database.query<{ department: string, employeeNumber: string, id: string, name: string }>(
    'Employee',
    { fields: ['id', 'name', 'department', 'employeeNumber'], orderBy: 'name' },
  )
  expect(employees).toEqual([
    { department: 'Engineering', employeeNumber: 'E-001', id: users.ada, name: 'Ada' },
    { department: 'Engineering', employeeNumber: 'E-002', id: users.alice, name: 'Alice' },
    { department: 'Legacy', employeeNumber: 'E-009', id: users.blocked, name: 'Blocked' },
    { department: 'Product', employeeNumber: 'E-003', id: users.bob, name: 'Bob' },
    { department: 'Design', employeeNumber: 'E-004', id: users.claire, name: 'Claire' },
    { department: 'Legacy', employeeNumber: 'E-008', id: users.retired, name: 'Retired' },
  ])

  const contractors = await database.query<{ company: string | null, id: string, name: string }>(
    'Contractor',
    { fields: ['id', 'name', 'company'], orderBy: 'name' },
  )
  expect(contractors).toEqual([
    { company: 'Dan LLC', id: users.contractorDan, name: 'Dan' },
    { company: null, id: users.disposable, name: 'Disposable' },
    { company: null, id: users.eve, name: 'Eve' },
  ])
}, { actor: null })

e2e('separates multi-level document leaves from their shared base', async ({ database }) => {
  const specifications = await database.query<{ id: string, name: string, version: string }>('Specification', {
    fields: ['id', 'name', 'version'],
    orderBy: 'name',
    where: { project: projects.atlasRoadmap },
  })
  expect(specifications).toEqual([
    { id: fixtureRows.documents.architecture, name: 'Architecture', version: '1.0' },
    { id: fixtureRows.documents.historicalActive, name: 'Historical active spec', version: '1' },
  ])

  const guides = await database.query<{ audience: string, id: string, name: string }>('Guide', {
    fields: ['id', 'name', 'audience'],
    orderBy: 'name',
    where: { project: projects.atlasRoadmap },
  })
  expect(guides).toEqual([
    { audience: 'Members', id: fixtureRows.documents.handbook, name: 'Handbook' },
    { audience: 'Legacy', id: fixtureRows.documents.historicalInactive, name: 'Historical inactive guide' },
  ])

  const documents = await database.query<{ id: string, name: string }>('Document', {
    fields: ['id', 'name'],
    orderBy: 'name',
    where: { project: projects.atlasRoadmap },
  })
  expect(ids(documents)).toEqual([
    fixtureRows.documents.architecture,
    fixtureRows.documents.handbook,
    fixtureRows.documents.historicalActive,
    fixtureRows.documents.historicalInactive,
  ])
}, { actor: users.ada })

e2e('treats descendant-only fields as inapplicable rather than null', async ({ database }) => {
  const guides = await database.query<{ audience: string, id: string, name: string }>('WorkItem', {
    fields: ['id', 'name', 'audience'],
    orderBy: 'name',
    where: `project = '${projects.atlasRoadmap}' $and audience = 'Members'`,
  })
  expect(guides).toEqual([
    { audience: 'Members', id: fixtureRows.documents.handbook, name: 'Handbook' },
  ])

  const nullAudience = await database.query<{ id: string, name: string }>('WorkItem', {
    fields: ['id', 'name'],
    orderBy: 'name',
    where: `project = '${projects.atlasRoadmap}' $and audience = null`,
  })
  expect(nullAudience).toEqual([])
}, { actor: users.ada })

e2e('projects nullable fields and singular references exactly', async ({ database }) => {
  const rows = await database.query<{
    estimate: number | null,
    id: string,
    name: string,
    parent: { entity: string, id: string, name: string } | null,
    project: { entity: string, id: string, name: string } | null,
    severity: string,
  }>('Ticket', {
    fields: ['id', 'name', 'estimate', 'parent.name', 'project.name', 'severity'],
    orderBy: 'name',
    where: {
      field: 'id',
      operator: Operator.Comparison.In,
      value: [tickets.backlog, tickets.ui],
    },
  })
  expect(rows).toEqual([
    {
      estimate: null,
      id: tickets.backlog,
      name: 'Backlog',
      parent: null,
      project: null,
      severity: 'Low',
    },
    {
      estimate: null,
      id: tickets.ui,
      name: 'UI',
      parent: { entity: 'Ticket', id: tickets.api, name: 'API' },
      project: { entity: 'Project', id: projects.atlasRoadmap, name: 'Atlas Roadmap' },
      severity: 'Medium',
    },
  ])
}, { actor: users.ada })

e2e('filters scalar, date, timestamp, enum, UUID, and Snowflake values', async ({ database }) => {
  const delivery = await database.query<{ dueOn: Date, id: string, name: string, publishedAt: Date }>(
    'Ticket',
    {
      fields: ['id', 'name', 'dueOn', 'publishedAt'],
      orderBy: 'rank',
      where:
        `project = '${projects.atlasDelivery}' ` +
        '$and rank $between [10, 22] ' +
        "$and severity $in ['Low', 'Medium'] " +
        "$and dueOn = '2030-01-01' " +
        "$and publishedAt >= '2020-01-01T00:00:00Z'",
    },
  )
  expect(delivery).toEqual([
    {
      dueOn: new Date('2030-01-01T00:00:00.000Z'),
      id: tickets.integration,
      name: 'Integration',
      publishedAt: new Date('2020-01-01T00:00:00.000Z'),
    },
    {
      dueOn: new Date('2030-01-01T00:00:00.000Z'),
      id: tickets.maintenance,
      name: 'Maintenance',
      publishedAt: new Date('2020-01-01T00:00:00.000Z'),
    },
    {
      dueOn: new Date('2030-01-01T00:00:00.000Z'),
      id: tickets.cleanup,
      name: 'Cleanup',
      publishedAt: new Date('2020-01-01T00:00:00.000Z'),
    },
  ])

  const [api] = await database.query<{ id: string, name: string }>('Ticket', {
    fields: ['id', 'name'],
    where: { id: tickets.api },
  })
  expect(api).toEqual({ id: tickets.api, name: 'API' })

  const [account] = await database.query<{
    accountNumber: string,
    balance: number,
    id: string,
    plan: string,
    renewalDate: Date,
  }>('SubscriptionAccount', {
    fields: ['id', 'accountNumber', 'balance', 'plan', 'renewalDate'],
    where: { id: accounts.atlas },
  })
  expect(account).toEqual({
    accountNumber: 'SUB-ATLAS',
    balance: 100,
    id: accounts.atlas,
    plan: 'Atlas',
    renewalDate: new Date('2030-01-01T00:00:00.000Z'),
  })
}, { actor: users.ada })

e2e('evaluates the complete scalar comparison operator set', async ({ database }) => {
  const outside = await database.query<{ code: string, sortOrder: number }>('Label', {
    fields: ['code', 'sortOrder'],
    orderBy: 'sortOrder',
    where: 'sortOrder <= 1 $or sortOrder >= 5',
  })
  expect(outside).toEqual([
    { code: 'chain-applied', sortOrder: 0 },
    { code: 'backend', sortOrder: 1 },
    { code: 'archived', sortOrder: 5 },
    { code: 'unused', sortOrder: 6 },
  ])

  const middle = await database.query<{ code: string, sortOrder: number }>('Label', {
    fields: ['code', 'sortOrder'],
    orderBy: 'sortOrder',
    where: 'sortOrder != 3 $and sortOrder > 1 $and sortOrder < 5',
  })
  expect(middle).toEqual([
    { code: 'frontend', sortOrder: 2 },
    { code: 'urgent', sortOrder: 4 },
  ])

  const inclusive = await database.query<{ code: string, sortOrder: number }>('Label', {
    fields: ['code', 'sortOrder'],
    orderBy: 'sortOrder',
    where: 'sortOrder $between [2, 4]',
  })
  expect(inclusive).toEqual([
    { code: 'frontend', sortOrder: 2 },
    { code: 'documentation', sortOrder: 3 },
    { code: 'urgent', sortOrder: 4 },
  ])
})

e2e('evaluates boolean, array, and opaque JSON predicates', async ({ database }) => {
  const composite = await database.query<{ id: string, name: string }>('Ticket', {
    fields: ['id', 'name'],
    where:
      `project = '${projects.atlasRoadmap}' ` +
      "$and (severity = 'High' $or severity = 'Low') " +
      "$and $not (tags $contains 'important')",
  })
  expect(composite).toEqual([{ id: tickets.infrastructure, name: 'Infrastructure' }])

  const arrays = await database.query<{ id: string, name: string }>('Ticket', {
    fields: ['id', 'name'],
    where:
      `project = '${projects.atlasRoadmap}' ` +
      "$and tags $contains ['urgent', 'important'] " +
      '$and scores $sequenceEqual [1, 2, 2]',
  })
  expect(arrays).toEqual([{ id: tickets.api, name: 'API' }])

  const metadata = await database.query<{ id: string, name: string }>('Ticket', {
    fields: ['id', 'name'],
    orderBy: 'name',
    where: {
      field: 'metadata',
      operator: Operator.Comparison.Contains,
      value: { kind: 'ticket' },
    },
  })
  expect(metadata).toEqual([
    { id: tickets.api, name: 'API' },
    { id: tickets.backlog, name: 'Backlog' },
  ])

  const details = await database.query<{ id: string, name: string }>('Ticket', {
    fields: ['id', 'name'],
    where: {
      field: 'details',
      operator: Operator.Comparison.Contains,
      value: { nested: [1, 2] },
    },
  })
  expect(details).toEqual([{ id: tickets.cleanup, name: 'Cleanup' }])
}, { actor: users.ada })

e2e('matches the same scalar query predicate locally and in PostgreSQL', async ({ database }) => {
  const all = await database.query<{ id: string, rank: number }>('Ticket', {
    fields: ['id', 'rank'],
    limit: null,
    orderBy: 'rank',
    where: { project: projects.portfolioArchive },
  })
  const source = '(rank >= 10 AND rank < 20) OR rank $in [1, 120]'
  const local = all.filter(compileRowPredicate(source, new Map([['rank', FieldType.Number]])))
  const remote = await database.query<{ id: string, rank: number }>('Ticket', {
    fields: ['id', 'rank'],
    limit: null,
    orderBy: 'rank',
    where: `project = '${projects.portfolioArchive}' AND (${source})`,
  })
  expect(local).toHaveLength(12)
  expect(remote).toEqual(local)
}, { actor: users.ada })

e2e('matches nullable, text, enum, date and instant predicates in both backends', async ({ database }) => {
  interface Row {
    dueOn: Date | null,
    estimate: number | null,
    id: string,
    name: string,
    publishedAt: Date | null,
    rank: number,
    severity: string,
  }
  const fields = ['id', 'name', 'rank', 'estimate', 'severity', 'dueOn', 'publishedAt'] as const
  const schema = new Map([
    ['name', FieldType.String],
    ['rank', FieldType.Number],
    ['estimate', FieldType.Number],
    ['severity', FieldType.Enum],
    ['dueOn', FieldType.Date],
    ['publishedAt', FieldType.Timestamp],
  ] as const)
  const where = `project = '${projects.atlasDelivery}'`
  const all = await database.query<Row>('Ticket', { fields: [...fields], limit: null, orderBy: 'id', where })
  expect(all.length).toBeGreaterThan(0)
  for (const source of [
    'estimate = null',
    'NOT(estimate >= 5)',
    'rank $between [10, null]',
    'rank >= estimate',
    "name ~= 'IN'",
    "severity $in ['Low', 'Medium']",
    "dueOn = '2030-01-01'",
    "publishedAt >= '2019-12-31T19:00:00-05:00'",
  ]) {
    const local = all.filter(compileRowPredicate(source, schema))
    const remote = await database.query<Row>('Ticket', {
      fields: [...fields], limit: null, orderBy: 'id', where: `${where} AND (${source})`,
    })
    expect(remote).toEqual(local)
  }
}, { actor: users.ada })

e2e('orders and paginates the Portfolio Archive deterministically', async ({ database }) => {
  const all = await database.query<{ id: string, rank: number }>('Ticket', {
    fields: ['id', 'rank'],
    limit: null,
    orderBy: 'rank',
    where: { project: projects.portfolioArchive },
  })
  expect(all).toHaveLength(120)
  expect(all[0]).toEqual({ id: fixtureRows.portfolio.tickets[0], rank: 1 })
  expect(all[119]).toEqual({ id: fixtureRows.portfolio.tickets[119], rank: 120 })

  const page = await database.query<{ id: string, rank: number }>('Ticket', {
    fields: ['id', 'rank'],
    limit: 5,
    offset: 10,
    orderBy: 'rank',
    where: { project: projects.portfolioArchive },
  })
  expect(page).toEqual(fixtureRows.portfolio.tickets.slice(10, 15).map((id, index) => ({
    id,
    rank: index + 11,
  })))

  const descending = await database.query<{ id: string, rank: number }>('Ticket', {
    fields: ['id', 'rank'],
    limit: 3,
    orderBy: '-rank',
    where: { project: projects.portfolioArchive },
  })
  expect(descending).toEqual([
    { id: fixtureRows.portfolio.tickets[119], rank: 120 },
    { id: fixtureRows.portfolio.tickets[118], rank: 119 },
    { id: fixtureRows.portfolio.tickets[117], rank: 118 },
  ])

  const defaultPage = await database.query<{ id: string }>('Ticket', {
    fields: ['id'],
    orderBy: 'rank',
    where: { project: projects.portfolioArchive },
  })
  expect(defaultPage).toHaveLength(25)
  expect(defaultPage[0]?.id).toBe(fixtureRows.portfolio.tickets[0])
}, { actor: users.ada })

e2e('traverses references and projects nested targets', async ({ database }) => {
  const rows = await database.query<{
    id: string,
    name: string,
    owner: { entity: string, id: string, name: string },
    parent: { entity: string, id: string, name: string } | null,
    project: {
      entity: string,
      id: string,
      name: string,
      workspace: { code: string, entity: string, id: string, name: string },
    },
  }>('Ticket', {
    fields: ['id', 'name', 'project.name', 'project.workspace.code', 'owner.name', 'parent.name'],
    orderBy: 'rank',
    where:
      `project = '${projects.atlasRoadmap}' ` +
      "$and project.workspace.code = 'ATLAS' " +
      "$and owner.name = 'Alice'",
  })
  expect(rows).toEqual([
    {
      id: tickets.api,
      name: 'API',
      owner: { entity: 'Employee', id: users.alice, name: 'Alice' },
      parent: null,
      project: {
        entity: 'Project',
        id: projects.atlasRoadmap,
        name: 'Atlas Roadmap',
        workspace: { code: 'ATLAS', entity: 'Workspace', id: workspaces.atlas, name: 'ATLAS' },
      },
    },
    {
      id: tickets.ui,
      name: 'UI',
      owner: { entity: 'Employee', id: users.alice, name: 'Alice' },
      parent: { entity: 'Ticket', id: tickets.api, name: 'API' },
      project: {
        entity: 'Project',
        id: projects.atlasRoadmap,
        name: 'Atlas Roadmap',
        workspace: { code: 'ATLAS', entity: 'Workspace', id: workspaces.atlas, name: 'ATLAS' },
      },
    },
  ])
}, { actor: users.alice })

e2e('projects concrete references and excludes inaccessible review targets', async ({ database }) => {
  const rows = await database.query<{
    document: { entity: string, id: string, name: string } | null,
    id: string,
    name: string,
    ticket: { entity: string, id: string, name: string } | null,
  }>('Review', {
    fields: ['id', 'name', 'ticket.name', 'document.name'],
    orderBy: 'name',
  })
  expect(rows).toEqual([
    {
      document: null,
      id: fixtureRows.reviews.apiApproved,
      name: 'API approved',
      ticket: { entity: 'Ticket', id: tickets.api, name: 'API' },
    },
    {
      document: null,
      id: fixtureRows.reviews.apiRejected,
      name: 'API rejected',
      ticket: { entity: 'Ticket', id: tickets.api, name: 'API' },
    },
    {
      document: { entity: 'Specification', id: fixtureRows.documents.architecture, name: 'Architecture' },
      id: fixtureRows.reviews.architectureApproved,
      name: 'Architecture approved',
      ticket: null,
    },
    {
      document: null,
      id: fixtureRows.reviews.uiPending,
      name: 'UI pending',
      ticket: { entity: 'Ticket', id: tickets.ui, name: 'UI' },
    },
  ])
}, { actor: users.alice })

e2e('retains a readable root while nulling an inaccessible optional reference', async ({ database }) => {
  const [document] = await database.query<{
    backupAttachment: { entity: string, id: string, name: string } | null,
    id: string,
  }>('Document', {
    fields: ['id', 'backupAttachment.name'],
    where: { id: fixtureRows.documents.architecture },
  })
  expect(document).toEqual({
    backupAttachment: null,
    id: fixtureRows.documents.architecture,
  })
}, { actor: users.alice })

e2e('projects the same optional reference for its owner', async ({ database }) => {
  const [document] = await database.query<{
    backupAttachment: { entity: string, id: string, name: string } | null,
    id: string,
  }>('Document', {
    fields: ['id', 'backupAttachment.name'],
    where: { id: fixtureRows.documents.architecture },
  })
  expect(document).toEqual({
    backupAttachment: {
      entity: 'ImageAttachment',
      id: attachments.privateDesign,
      name: 'Private Design',
    },
    id: fixtureRows.documents.architecture,
  })
}, { actor: users.bob })

e2e('binds adversarial literals through collection predicates', async ({ database }) => {
  const query = async (
    directive: string,
  ): Promise<{ $matched: number, $total: number, items: { note: string, position: number }[] }> => {
    const [project] = await database.query<{
      attachmentEntries: { $matched: number, $total: number, items: { note: string, position: number }[] },
    }>('Project', {
      fields: ['id', directive, 'attachmentEntries.note', 'attachmentEntries.position'],
      where: { id: projects.atlasRoadmap },
    })
    if (!project) throw new Error('Expected the seeded Atlas Roadmap project')
    return project.attachmentEntries
  }

  expect(await query("attachmentEntries[note = 'O\\'Brien']{$orderBy:position,$limit:null}"))
    .toEqual({ $matched: 1, $total: 5, items: [{ note: "O'Brien", position: 1 }] })
  expect(await query("attachmentEntries[note = '$1']{$orderBy:position,$limit:null}"))
    .toEqual({ $matched: 1, $total: 5, items: [{ note: '$1', position: 2 }] })
  expect(await query("attachmentEntries[note = '\\'; DROP TABLE \"Label\"; --']{$orderBy:position,$limit:null}"))
    .toEqual({
      $matched: 1,
      $total: 5,
      items: [{ note: '\'; DROP TABLE "Label"; --', position: 3 }],
    })

  expect(await database.query<{ code: string }>('Label', {
    fields: ['code'],
    where: { code: 'backend' },
  })).toEqual([{ code: 'backend' }])
}, { actor: users.alice })
