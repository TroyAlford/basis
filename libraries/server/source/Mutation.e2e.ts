import type { CollectionMutationTarget } from 'basis/server'
import { Operator } from 'basis/server'
import { e2e } from 'basis/testing'
import { expect } from 'bun:test'
import { fixtureRows } from '../../../testing/e2e/graph'
import { preparedE2E } from '../../testing/e2eEnvironment'

const { attachments, labels, projects, sections, tickets, users } = fixtureRows

const createdTicket = '00000000-0000-4000-8000-000000003001'
const createdSpecification = '00000000-0000-4000-8000-000000003002'
const batchLabel = '00000000-0000-4000-8000-000000003005'
const failedLabel = '00000000-0000-4000-8000-000000003006'
const upsertLabel = '00000000-0000-4000-8000-000000003007'
const savepointLabel = '00000000-0000-4000-8000-000000003008'
const savepointFailure = '00000000-0000-4000-8000-000000003009'
const savepointSuccess = '00000000-0000-4000-8000-000000003010'

const projectAttachmentFields = [
  'id',
  'attachmentEntries{$orderBy:position,$limit:null}',
  'attachmentEntries.attachment',
  'attachmentEntries.label',
  'attachmentEntries.position',
  'attachmentEntries.quantity',
  'attachmentEntries.role',
  'attachmentEntries.note',
] as const

const atlasRoadmapEdges = [
  {
    attachment: attachments.diagram,
    label: labels.backend,
    note: "O'Brien",
    position: 1,
    quantity: 2,
    role: 'Editable',
  },
  {
    attachment: attachments.diagram,
    label: labels.urgent,
    note: '$1',
    position: 2,
    quantity: 5,
    role: 'Editable',
  },
  {
    attachment: attachments.interface,
    label: labels.frontend,
    note: '\'; DROP TABLE "Label"; --',
    position: 3,
    quantity: 1,
    role: 'Locked',
  },
  {
    attachment: attachments.manual,
    label: labels.documentation,
    note: null,
    position: 4,
    quantity: 6,
    role: 'Editable',
  },
  {
    attachment: attachments.privateDesign,
    label: labels.archived,
    note: 'ordinary text',
    position: 5,
    quantity: 3,
    role: 'Editable',
  },
]

const atlasDeliveryEdges = [
  {
    attachment: attachments.interface,
    label: labels.frontend,
    note: 'delivery',
    position: 1,
    quantity: 5,
    role: 'Editable',
  },
  {
    attachment: attachments.manual,
    label: labels.documentation,
    note: 'delivery manual',
    position: 2,
    quantity: 1,
    role: 'Editable',
  },
]

interface AttachmentEntry {
  readonly attachment: string,
  readonly label: string,
  readonly note: string | null,
  readonly position: number,
  readonly quantity: number,
  readonly role: string,
}

e2e('creates MTI records with defaults and explicit nullable values', async ({ database }) => {
  const ticket = await database.create('Ticket', {
    aliases: null,
    assignee: null,
    description: null,
    details: null,
    dueOn: null,
    estimate: null,
    id: createdTicket,
    name: 'Created ticket',
    owner: users.alice,
    project: projects.atlasRoadmap,
    rank: 5,
    severity: 'High',
    title: 'Created ticket',
  })
  expect(ticket).toMatchObject({
    active: true,
    aliases: null,
    assignee: null,
    description: null,
    details: null,
    dueOn: null,
    estimate: null,
    id: createdTicket,
    metadata: {},
    name: 'Created ticket',
    relatedIds: [],
    score: 0,
    scores: [],
    severity: 'High',
    status: 'Open',
    tags: [],
    title: 'Created ticket',
  })

  expect(await database.query('Ticket', {
    fields: [
      'id',
      'title',
      'estimate',
      'dueOn',
      'description',
      'assignee',
      'status',
      'active',
      'score',
      'tags',
      'aliases',
      'relatedIds',
      'metadata',
      'details',
      'severity',
      'scores',
      'project.name',
    ],
    where: { id: createdTicket },
  })).toEqual([{
    active: true,
    aliases: null,
    assignee: null,
    description: null,
    details: null,
    dueOn: null,
    estimate: null,
    id: createdTicket,
    metadata: {},
    project: { entity: 'Project', id: projects.atlasRoadmap, name: 'Atlas Roadmap' },
    relatedIds: [],
    score: 0,
    scores: [],
    severity: 'High',
    status: 'Open',
    tags: [],
    title: 'Created ticket',
  }])

  await database.create('Specification', {
    estimate: null,
    id: createdSpecification,
    name: 'Created specification',
    owner: users.alice,
    profile: fixtureRows.profiles.alice,
    project: projects.atlasRoadmap,
    rank: 6,
    title: 'Created specification',
    version: '1.0',
  })
  expect(await database.query('Specification', {
    fields: ['id', 'name', 'version', 'technical', 'approved', 'status', 'active', 'estimate'],
    where: { id: createdSpecification },
  })).toEqual([{
    active: true,
    approved: false,
    estimate: null,
    id: createdSpecification,
    name: 'Created specification',
    status: 'Open',
    technical: true,
    version: '1.0',
  }])
}, { actor: users.alice })

e2e('persists arrays and JSON through create and update', async ({ database }) => {
  expect(await database.create('Ticket', {
    aliases: ['mutation-alias'],
    details: { nested: [1] },
    id: createdTicket,
    metadata: { kind: 'before' },
    name: 'Structured mutation',
    owner: users.alice,
    project: projects.atlasRoadmap,
    rank: 5,
    relatedIds: [tickets.api],
    scores: [1],
    severity: 'High',
    tags: ['one'],
    title: 'Structured mutation',
  })).toMatchObject({
    aliases: ['mutation-alias'],
    details: { nested: [1] },
    metadata: { kind: 'before' },
    relatedIds: [tickets.api],
    scores: [1],
    tags: ['one'],
  })

  expect(await database.edit('Ticket', { id: createdTicket }, {
    aliases: null,
    details: { nested: [2] },
    metadata: { kind: 'after' },
    relatedIds: [],
    scores: [2, 3],
    tags: ['two'],
  })).toMatchObject({
    edited: 1,
    record: {
      aliases: null,
      details: { nested: [2] },
      metadata: { kind: 'after' },
      relatedIds: [],
      scores: [2, 3],
      tags: ['two'],
    },
  })
  expect(await database.query('Ticket', {
    fields: ['aliases', 'details', 'metadata', 'relatedIds', 'scores', 'tags'],
    where: { id: createdTicket },
  })).toEqual([{
    aliases: null,
    details: { nested: [2] },
    metadata: { kind: 'after' },
    relatedIds: [],
    scores: [2, 3],
    tags: ['two'],
  }])
}, { actor: users.alice })

e2e('updates inherited and concrete fields and deletes through polymorphic targets', async ({ database }) => {
  expect(await database.edit('Ticket', { id: tickets.backlog }, {
    estimate: 3,
    severity: 'Low',
    title: 'Updated backlog',
  })).toMatchObject({
    edited: 1,
    record: {
      estimate: 3,
      id: tickets.backlog,
      severity: 'Low',
      title: 'Updated backlog',
    },
  })

  expect(await database.edit('WorkItem', { id: tickets.backlog }, {
    status: 'InProgress',
  })).toMatchObject({
    edited: 1,
    record: { id: tickets.backlog, status: 'InProgress' },
  })
  expect(await database.query('Ticket', {
    fields: ['id', 'title', 'estimate', 'severity', 'status'],
    where: { id: tickets.backlog },
  })).toEqual([{
    estimate: 3,
    id: tickets.backlog,
    severity: 'Low',
    status: 'InProgress',
    title: 'Updated backlog',
  }])

  expect(await database.delete('WorkItem', { id: tickets.backlog })).toEqual({ deleted: 1 })
  expect(await database.query('Ticket', { fields: ['id'], where: { id: tickets.backlog } })).toEqual([])
}, { actor: users.alice })

e2e('updates and deletes seeded sets with accurate counts and empty-match no-ops', async ({ database }) => {
  expect(await database.edit(
    'Label',
    "code $in ['backend', 'frontend']",
    { color: '#abcdef' },
  )).toEqual({ edited: 2 })
  expect(await database.query('Label', {
    fields: ['code', 'color'],
    orderBy: 'code',
    where: {
      field: 'code',
      operator: Operator.Comparison.In,
      value: ['backend', 'frontend'],
    },
  })).toEqual([
    { code: 'backend', color: '#abcdef' },
    { code: 'frontend', color: '#abcdef' },
  ])

  expect(await database.edit('Label', { code: 'mutation-never' }, { color: '#000000' }))
    .toEqual({ edited: 0 })
  expect(await database.delete('Label', { code: 'mutation-never' })).toEqual({ deleted: 0 })

  expect(await database.delete('Ticket', {
    field: 'id',
    operator: Operator.Comparison.In,
    value: [tickets.backlog, tickets.cleanup],
  })).toEqual({ deleted: 2 })
  expect(await database.query('Ticket', {
    fields: ['id'],
    where: {
      field: 'id',
      operator: Operator.Comparison.In,
      value: [tickets.backlog, tickets.cleanup],
    },
  })).toEqual([])
}, { actor: users.ada })

e2e('creates batches atomically and preserves transaction usability after failure', async ({ database }) => {
  expect(await database.create('Label', [
    { code: 'mutation-batch', id: batchLabel, name: 'Mutation batch' },
    { code: 'mutation-failed', id: failedLabel, name: 'Mutation failed' },
  ])).toEqual({ created: 2 })
  expect(await database.query('Label', {
    fields: ['id'],
    orderBy: 'code',
    where: {
      field: 'id',
      operator: Operator.Comparison.In,
      value: [batchLabel, failedLabel],
    },
  })).toEqual([{ id: batchLabel }, { id: failedLabel }])

  await expect(database.create('Label', [
    { code: 'mutation-after-failure', id: savepointLabel, name: 'Mutation after failure' },
    { code: 'backend', id: savepointFailure, name: 'Duplicate backend' },
  ])).rejects.toMatchObject({ code: 'constraint' })
  expect(await database.query('Label', {
    fields: ['id'],
    where: { id: savepointLabel },
  })).toEqual([])

  await database.tx(async sql => {
    await sql.create('Label', {
      code: 'mutation-savepoint',
      id: savepointSuccess,
      name: 'Mutation savepoint',
    })
    await expect(sql.create('Label', {
      code: 'backend',
      id: savepointFailure,
      name: 'Duplicate backend',
    })).rejects.toMatchObject({ code: 'constraint' })
    await sql.create('Label', {
      code: 'mutation-savepoint-continued',
      id: savepointLabel,
      name: 'Mutation savepoint continued',
    })
    expect(await sql.query('Label', {
      fields: ['id'],
      orderBy: 'code',
      where: {
        field: 'id',
        operator: Operator.Comparison.In,
        value: [savepointLabel, savepointSuccess],
      },
    })).toEqual([{ id: savepointSuccess }, { id: savepointLabel }])
  })
}, { actor: null })

e2e('serializes sibling mutations and expires handles at each savepoint boundary', async ({ database }) => {
  const result = await database.tx(async sql => {
    const first = sql.savepoint('first', async nested => {
      const create = nested.create
      const values = await nested.savepoint(child => child.create('Label', [
        { code: 'nested-success', id: savepointSuccess, name: 'Nested success' },
      ]))
      return { create, values }
    })
    const second = sql.create('Label', { code: 'backend', id: savepointFailure, name: 'Duplicate backend' })
    const third = sql.create('Label', { code: 'sibling-success', id: savepointLabel, name: 'Sibling success' })
    const [a, b, c] = await Promise.allSettled([first, second, third])
    if (a.status !== 'fulfilled') throw a.reason
    expect(a.value.values).toEqual({ created: 1 })
    expect(b).toMatchObject({ reason: { code: 'constraint' }, status: 'rejected' })
    expect(c).toMatchObject({ status: 'fulfilled', value: { id: savepointLabel } })
    expect(() => a.value.create('Label', { code: 'expired', name: 'Expired' })).toThrow('no longer active')
    return [savepointSuccess, savepointLabel]
  })
  expect(result).toEqual([savepointSuccess, savepointLabel])
  expect(await database.query('Label', {
    fields: ['id'],
    orderBy: 'code',
    where: { field: 'id', operator: Operator.Comparison.In, value: result },
  })).toEqual([{ id: savepointSuccess }, { id: savepointLabel }])
}, { actor: null })

e2e('upserts create and update paths and reject ambiguous or mismatched selectors', async ({ database }) => {
  expect(await database.upsert('Label', { code: 'mutation-upsert' }, {
    code: 'mutation-upsert',
    color: '#111111',
    id: upsertLabel,
    name: 'Mutation upsert',
  })).toMatchObject({
    created: 1,
    edited: 0,
    record: { code: 'mutation-upsert', id: upsertLabel, name: 'Mutation upsert' },
  })
  expect(await database.query('Label', {
    fields: ['code', 'color', 'name'],
    where: { id: upsertLabel },
  })).toEqual([{ code: 'mutation-upsert', color: '#111111', name: 'Mutation upsert' }])

  expect(await database.upsert('Label', { code: 'mutation-upsert' }, {
    color: '#222222',
    name: 'Mutation upsert updated',
  })).toMatchObject({
    created: 0,
    edited: 1,
    record: {
      code: 'mutation-upsert',
      color: '#222222',
      id: upsertLabel,
      name: 'Mutation upsert updated',
    },
  })
  expect(await database.query('Label', {
    fields: ['code', 'color', 'name'],
    where: { id: upsertLabel },
  })).toEqual([{
    code: 'mutation-upsert',
    color: '#222222',
    name: 'Mutation upsert updated',
  }])

  await expect(database.upsert('Label', {
    field: 'sortOrder',
    operator: Operator.Comparison.GreaterThanOrEqual,
    value: 0,
  }, {
    code: 'mutation-ambiguous',
    id: savepointFailure,
    name: 'Mutation ambiguous',
  })).rejects.toMatchObject({ code: 'cardinality' })
  await expect(database.upsert('Label', { code: 'mutation-never' }, {
    code: 'mutation-mismatch',
    id: savepointFailure,
    name: 'Mutation mismatch',
  })).rejects.toMatchObject({ code: 'operation' })
  expect(await database.query('Label', {
    fields: ['code', 'color', 'name'],
    where: { id: upsertLabel },
  })).toEqual([{
    code: 'mutation-upsert',
    color: '#222222',
    name: 'Mutation upsert updated',
  }])
  expect(await database.query('Label', {
    fields: ['id'],
    where: {
      field: 'id',
      operator: Operator.Comparison.In,
      value: [savepointFailure],
    },
  })).toEqual([])

  await expect(database.create('WorkItem', {
    id: savepointFailure,
    name: 'Abstract target',
    owner: users.alice,
    rank: 5,
    title: 'Abstract target',
  })).rejects.toMatchObject({ code: 'operation' })
}, { actor: null })

e2e('mutates named ternary relationships by composite identity', async ({ database }) => {
  const edge = {
    attachment: attachments.unattachedFile,
    label: labels.unused,
    position: 6,
    project: projects.atlasRoadmap,
    quantity: 4,
    role: 'Editable',
  }
  const identity = {
    filters: [
      { field: 'project', operator: Operator.Comparison.Equal, value: projects.atlasRoadmap },
      { field: 'attachment', operator: Operator.Comparison.Equal, value: attachments.unattachedFile },
      { field: 'label', operator: Operator.Comparison.Equal, value: labels.unused },
    ],
    operator: Operator.Logical.And,
  }
  expect(await database.create('ProjectAttachment', edge)).toMatchObject(edge)
  await expect(database.create('ProjectAttachment', edge))
    .rejects.toMatchObject({ code: 'constraint' })

  expect(await database.edit('ProjectAttachment', identity, {
    quantity: 9,
  })).toMatchObject({
    edited: 1,
    record: { ...edge, quantity: 9 },
  })
  expect((await database.query<{
    attachmentEntries: { $matched: number, $total: number, items: AttachmentEntry[] },
  }>('Project', {
    fields: projectAttachmentFields,
    where: { id: projects.atlasRoadmap },
  }))[0]?.attachmentEntries).toEqual({
    $matched: 6,
    $total: 6,
    items: [
      ...atlasRoadmapEdges,
      {
        attachment: attachments.unattachedFile,
        label: labels.unused,
        note: null,
        position: 6,
        quantity: 9,
        role: 'Editable',
      },
    ],
  })

  expect(await database.delete('ProjectAttachment', identity)).toEqual({ deleted: 1 })
  expect((await database.query<{
    attachmentEntries: { $matched: number, $total: number, items: AttachmentEntry[] },
  }>('Project', {
    fields: projectAttachmentFields,
    where: { id: projects.atlasRoadmap },
  }))[0]?.attachmentEntries).toEqual({
    $matched: 5,
    $total: 5,
    items: atlasRoadmapEdges,
  })
}, { actor: users.alice })

e2e('keeps sibling composite edges independent', async ({ database }) => {
  const backendIdentity = {
    filters: [
      { field: 'project', operator: Operator.Comparison.Equal, value: projects.atlasRoadmap },
      { field: 'attachment', operator: Operator.Comparison.Equal, value: attachments.diagram },
      { field: 'label', operator: Operator.Comparison.Equal, value: labels.backend },
    ],
    operator: Operator.Logical.And,
  }
  expect(await database.edit('ProjectAttachment', backendIdentity, {
    quantity: 11,
  })).toMatchObject({
    edited: 1,
    record: {
      attachment: attachments.diagram,
      label: labels.backend,
      quantity: 11,
    },
  })
  expect((await database.query<{
    attachmentEntries: { $matched: number, $total: number, items: AttachmentEntry[] },
  }>('Project', {
    fields: projectAttachmentFields,
    where: { id: projects.atlasRoadmap },
  }))[0]?.attachmentEntries.items).toEqual([
    { ...atlasRoadmapEdges[0], quantity: 11 },
    atlasRoadmapEdges[1],
    atlasRoadmapEdges[2],
    atlasRoadmapEdges[3],
    atlasRoadmapEdges[4],
  ])

  expect(await database.delete('ProjectAttachment', {
    filters: [
      { field: 'project', operator: Operator.Comparison.Equal, value: projects.atlasRoadmap },
      { field: 'attachment', operator: Operator.Comparison.Equal, value: attachments.diagram },
      { field: 'label', operator: Operator.Comparison.Equal, value: labels.urgent },
    ],
    operator: Operator.Logical.And,
  })).toEqual({ deleted: 1 })
  expect((await database.query<{
    attachmentEntries: { $matched: number, $total: number, items: AttachmentEntry[] },
  }>('Project', {
    fields: projectAttachmentFields,
    where: { id: projects.atlasRoadmap },
  }))[0]?.attachmentEntries).toEqual({
    $matched: 4,
    $total: 4,
    items: [
      { ...atlasRoadmapEdges[0], quantity: 11 },
      atlasRoadmapEdges[2],
      atlasRoadmapEdges[3],
      atlasRoadmapEdges[4],
    ],
  })
}, { actor: users.alice })

e2e('associates and removes inverse references without deleting targets', async ({ database }) => {
  let design!: { attachments: CollectionMutationTarget }
  let target!: { entity: string, id: string, name: string }

  await database.tx(async sql => {
    const edited = await sql.edit('Section', { id: sections.design }, {
      heading: 'Design',
    })
    design = edited.record as unknown as { attachments: CollectionMutationTarget }
    const targetEdit = await sql.edit('FileAttachment', { id: attachments.unattachedFile }, {
      filename: 'unattached.txt',
    })
    target = targetEdit.record as unknown as { entity: string, id: string, name: string }

    expect(await design.attachments.add(target)).toMatchObject({
      $matched: 1,
      $total: 3,
      items: [{ id: attachments.unattachedFile, name: 'Unattached File' }],
    })
    expect(await sql.query('Attachment', {
      fields: ['id', 'section.name'],
      where: { id: attachments.unattachedFile },
    })).toEqual([{
      id: attachments.unattachedFile,
      section: { entity: 'Section', id: sections.design, name: 'Design' },
    }])

    expect(await design.attachments.remove(target)).toMatchObject({
      $matched: 1,
      $total: 2,
    })
    expect(await sql.query('Attachment', {
      fields: ['id', 'section'],
      where: { id: attachments.unattachedFile },
    })).toEqual([{ id: attachments.unattachedFile, section: null }])
  })

  await expect(design.attachments.add(target)).rejects.toThrow(/no longer active/u)

  expect(await database.query('Section', {
    fields: ['id', 'attachments{$orderBy:name,$limit:null}', 'attachments.name'],
    where: { id: sections.design },
  })).toEqual([{
    attachments: {
      $matched: 2,
      $total: 2,
      items: [
        { entity: 'ImageAttachment', id: attachments.diagram, name: 'Diagram' },
        { entity: 'FileAttachment', id: attachments.manual, name: 'Manual' },
      ],
    },
    id: sections.design,
  }])
}, { actor: users.alice })

e2e('mutates a relationship-backed collection through its navigator', async ({ database }) => {
  const newEdge = {
    attachment: attachments.unattachedImage,
    label: labels.unused,
    position: 6,
    quantity: 4,
    role: 'Editable',
  }
  const secondEdge = {
    attachment: attachments.unattachedFile,
    label: labels.documentation,
    position: 7,
    quantity: 2,
    role: 'Editable',
  }
  let project!: { attachmentEntries: CollectionMutationTarget }

  await database.tx(async sql => {
    const editedProject = await sql.edit('Project', { id: projects.atlasRoadmap }, {
      description: 'Mutation navigator project',
    })
    project = editedProject.record as unknown as { attachmentEntries: CollectionMutationTarget }

    expect((await sql.query<{
      attachmentEntries: { $matched: number, $total: number, items: AttachmentEntry[] },
    }>('Project', {
      fields: projectAttachmentFields,
      where: { id: projects.atlasRoadmap },
    }))[0]?.attachmentEntries).toEqual({
      $matched: 5,
      $total: 5,
      items: atlasRoadmapEdges,
    })

    await expect(project.attachmentEntries.add(
      newEdge,
      {
        attachment: attachments.diagram,
        label: labels.backend,
        position: 1,
        quantity: 2,
        role: 'Editable',
      },
    )).rejects.toMatchObject({ code: 'constraint' })
    expect((await sql.query<{
      attachmentEntries: { $matched: number, $total: number, items: AttachmentEntry[] },
    }>('Project', {
      fields: projectAttachmentFields,
      where: { id: projects.atlasRoadmap },
    }))[0]?.attachmentEntries).toEqual({
      $matched: 5,
      $total: 5,
      items: atlasRoadmapEdges,
    })

    const entries = project.attachmentEntries
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const rollback = new Error('discard temporary edge')
    const held = sql.savepoint(async nested => {
      await nested.create('ProjectAttachment', { ...newEdge, project: projects.atlasRoadmap })
      entered.resolve(undefined)
      await release.promise
      throw rollback
    })
    await Promise.race([entered.promise, held])
    const empty = Promise.all([entries.add(), entries.remove()])
    release.resolve(undefined)
    await expect(held).rejects.toBe(rollback)
    expect(await empty).toEqual([
      { $matched: 0, $total: 5, items: [] },
      { $matched: 0, $total: 5, items: [] },
    ])

    const added = await entries.add(newEdge)
    expect(added).toMatchObject({
      $matched: 1,
      $total: 6,
      items: [newEdge],
    })
    const [edited, sibling] = await Promise.all([
      entries.edit({ attachment: attachments.unattachedImage }, { quantity: 9 }),
      entries.add(secondEdge),
    ])
    expect(edited).toMatchObject({
      $matched: 1,
      $total: 6,
      items: [{ ...newEdge, quantity: 9 }],
    })
    expect(sibling).toMatchObject({ $matched: 1, $total: 7, items: [secondEdge] })
    expect(await entries.remove(added.items[0], sibling.items[0]))
      .toMatchObject({ $matched: 2, $total: 5 })

    const batch = await project.attachmentEntries.add(newEdge, secondEdge)
    expect(batch).toMatchObject({
      $matched: 2,
      $total: 7,
      items: [newEdge, secondEdge],
    })
    expect(await project.attachmentEntries.remove(batch.items[0], batch.items[1]))
      .toMatchObject({ $matched: 2, $total: 5 })
  })

  await expect(project.attachmentEntries.add(newEdge)).rejects.toThrow(/no longer active/u)

  expect((await database.query<{
    attachmentEntries: { $matched: number, $total: number, items: AttachmentEntry[] },
  }>('Project', {
    fields: projectAttachmentFields,
    where: { id: projects.atlasRoadmap },
  }))[0]?.attachmentEntries).toEqual({
    $matched: 5,
    $total: 5,
    items: atlasRoadmapEdges,
  })
}, { actor: users.alice })

e2e('clears only the authorized relationship population', async ({ database }) => {
  await database.tx(async sql => {
    const editedProject = await sql.edit('Project', { id: projects.atlasRoadmap }, {
      description: 'Mutation clear project',
    })
    const project = editedProject.record as unknown as { attachmentEntries: CollectionMutationTarget }
    expect(await project.attachmentEntries.clear()).toMatchObject({
      $matched: 4,
      $total: 1,
    })
  })

  expect((await database.query<{
    attachmentEntries: { $matched: number, $total: number, items: AttachmentEntry[] },
  }>('Project', {
    fields: projectAttachmentFields,
    where: { id: projects.atlasRoadmap },
  }))[0]?.attachmentEntries).toEqual({
    $matched: 1,
    $total: 1,
    items: [atlasRoadmapEdges[2]],
  })

  expect(await preparedE2E().database.asOwner(async owner => owner.query<{
    attachmentEntries: { $matched: number, $total: number, items: AttachmentEntry[] },
    id: string,
  }>('Project', {
    fields: projectAttachmentFields,
    where: { id: projects.atlasDelivery },
  }))).toEqual([{
    attachmentEntries: {
      $matched: 2,
      $total: 2,
      items: atlasDeliveryEdges,
    },
    id: projects.atlasDelivery,
  }])
}, { actor: users.alice })
