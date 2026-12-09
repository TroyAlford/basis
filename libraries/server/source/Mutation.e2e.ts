import type { CollectionMutationTarget } from 'basis/server'
import { Operator } from 'basis/server'
import { e2e } from 'basis/testing'
import { expect } from 'bun:test'
import { fixtureRows } from '../../../testing/e2e/graph'

const { attachments, labels, profiles, projects, users } = fixtureRows

const createdTicket = '00000000-0000-4000-8000-000000003001'
const createdSpecification = '00000000-0000-4000-8000-000000003002'
const firstLabel = '00000000-0000-4000-8000-000000003003'
const secondLabel = '00000000-0000-4000-8000-000000003004'
const batchLabel = '00000000-0000-4000-8000-000000003005'
const failedLabel = '00000000-0000-4000-8000-000000003006'
const upsertLabel = '00000000-0000-4000-8000-000000003007'
const savepointLabel = '00000000-0000-4000-8000-000000003008'
const savepointFailure = '00000000-0000-4000-8000-000000003009'
const savepointSuccess = '00000000-0000-4000-8000-000000003010'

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
    profile: profiles.alice,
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
    relatedIds: [fixtureRows.tickets.api],
    scores: [1],
    severity: 'High',
    tags: ['one'],
    title: 'Structured mutation',
  })).toMatchObject({
    aliases: ['mutation-alias'],
    details: { nested: [1] },
    metadata: { kind: 'before' },
    relatedIds: [fixtureRows.tickets.api],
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
  await database.create('Ticket', {
    id: createdTicket,
    name: 'Mutable ticket',
    owner: users.alice,
    project: projects.atlasRoadmap,
    rank: 5,
    severity: 'High',
    title: 'Mutable ticket',
  })

  const concrete = await database.edit('Ticket', { id: createdTicket }, {
    estimate: 3,
    severity: 'Low',
    title: 'Updated ticket',
  })
  expect(concrete).toMatchObject({
    edited: 1,
    record: {
      estimate: 3,
      id: createdTicket,
      severity: 'Low',
      title: 'Updated ticket',
    },
  })

  const inherited = await database.edit('WorkItem', { id: createdTicket }, {
    status: 'InProgress',
  })
  expect(inherited).toMatchObject({
    edited: 1,
    record: { id: createdTicket, status: 'InProgress' },
  })
  expect(await database.query('Ticket', {
    fields: ['id', 'title', 'estimate', 'severity', 'status'],
    where: { id: createdTicket },
  })).toEqual([{
    estimate: 3,
    id: createdTicket,
    severity: 'Low',
    status: 'InProgress',
    title: 'Updated ticket',
  }])

  expect(await database.delete('WorkItem', { id: createdTicket })).toEqual({ deleted: 1 })
  expect(await database.query('Ticket', { fields: ['id'], where: { id: createdTicket } })).toEqual([])
}, { actor: users.alice })

e2e('updates and deletes frozen sets with accurate counts and empty-match no-ops', async ({ database }) => {
  expect(await database.create('Label', [
    { code: 'mutation-one', color: '#111111', id: firstLabel, name: 'Mutation one' },
    { code: 'mutation-two', color: '#222222', id: secondLabel, name: 'Mutation two' },
  ])).toEqual({ created: 2 })

  const edited = await database.edit(
    'Label',
    "code $in ['mutation-one', 'mutation-two']",
    { color: '#abcdef' },
  )
  expect(edited).toEqual({ edited: 2 })
  expect(await database.query('Label', {
    fields: ['code', 'color'],
    orderBy: 'code',
    where: {
      field: 'code',
      operator: Operator.Comparison.In,
      value: ['mutation-one', 'mutation-two'],
    },
  })).toEqual([
    { code: 'mutation-one', color: '#abcdef' },
    { code: 'mutation-two', color: '#abcdef' },
  ])

  expect(await database.edit('Label', { code: 'mutation-never' }, { color: '#000000' }))
    .toEqual({ edited: 0 })
  expect(await database.delete('Label', { code: 'mutation-never' })).toEqual({ deleted: 0 })

  expect(await database.delete('Label', {
    field: 'code',
    operator: Operator.Comparison.In,
    value: ['mutation-one', 'mutation-two'],
  })).toEqual({ deleted: 2 })
  expect(await database.query('Label', {
    fields: ['id'],
    where: {
      field: 'id',
      operator: Operator.Comparison.In,
      value: [firstLabel, secondLabel],
    },
  })).toEqual([])
}, { actor: null })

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

e2e('upserts create and update paths and rejects ambiguous or mismatched selectors', async ({ database }) => {
  const created = await database.upsert('Label', { code: 'mutation-upsert' }, {
    code: 'mutation-upsert',
    color: '#111111',
    id: upsertLabel,
    name: 'Mutation upsert',
  })
  expect(created).toMatchObject({
    created: 1,
    edited: 0,
    record: { code: 'mutation-upsert', id: upsertLabel, name: 'Mutation upsert' },
  })

  const edited = await database.upsert('Label', { code: 'mutation-upsert' }, {
    color: '#222222',
    name: 'Mutation upsert updated',
  })
  expect(edited).toMatchObject({
    created: 0,
    edited: 1,
    record: {
      code: 'mutation-upsert',
      color: '#222222',
      id: upsertLabel,
      name: 'Mutation upsert updated',
    },
  })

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
    fields: ['id'],
    where: { id: savepointFailure },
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

  expect(await database.delete('ProjectAttachment', identity)).toEqual({ deleted: 1 })
  expect(await database.query('Project', {
    fields: ['id', 'attachmentEntries{$limit:null}', 'attachmentEntries.attachment'],
    where: { id: projects.atlasRoadmap },
  })).toEqual([expect.objectContaining({
    attachmentEntries: expect.objectContaining({
      $matched: 5,
      $total: 5,
      items: expect.not.arrayContaining([
        expect.objectContaining({ attachment: attachments.unattachedFile }),
      ]),
    }),
    id: projects.atlasRoadmap,
  })])
}, { actor: users.alice })

e2e('mutates a relationship-backed collection through its navigator', async ({ database }) => {
  await database.tx(async sql => {
    const editedProject = await sql.edit('Project', { id: projects.atlasRoadmap }, {
      description: 'Mutation navigator project',
    })
    expect(editedProject).toMatchObject({
      edited: 1,
      record: { description: 'Mutation navigator project', id: projects.atlasRoadmap },
    })
    const project = editedProject.record as unknown as {
      attachmentEntries: CollectionMutationTarget,
      id: string,
    }

    const added = await project.attachmentEntries.add({
      attachment: attachments.unattachedImage,
      label: labels.unused,
      position: 6,
      quantity: 4,
      role: 'Editable',
    })
    expect(added).toMatchObject({
      $matched: 1,
      $total: 6,
      items: [{
        attachment: attachments.unattachedImage,
        label: labels.unused,
        position: 6,
        quantity: 4,
        role: 'Editable',
      }],
    })

    const edited = await project.attachmentEntries.edit(
      { attachment: attachments.unattachedImage },
      { quantity: 9 },
    )
    expect(edited).toMatchObject({
      $matched: 1,
      $total: 6,
      items: [{ attachment: attachments.unattachedImage, quantity: 9 }],
    })

    const removed = await project.attachmentEntries.remove(added.items[0])
    expect(removed).toMatchObject({ $matched: 1, $total: 5 })
  })

  expect((await database.query<{
    attachmentEntries: { $matched: number, $total: number, items: { attachment: string }[] },
  }>('Project', {
    fields: ['id', 'attachmentEntries{$limit:null}', 'attachmentEntries.attachment'],
    where: { id: projects.atlasRoadmap },
  }))[0]?.attachmentEntries).toMatchObject({
    $matched: 5,
    $total: 5,
    items: expect.not.arrayContaining([
      expect.objectContaining({ attachment: attachments.unattachedImage }),
    ]),
  })
}, { actor: users.alice })
