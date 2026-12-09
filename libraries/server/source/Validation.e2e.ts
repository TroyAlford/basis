import { e2e } from 'basis/testing'
import { expect } from 'bun:test'
import { fixtureRows } from '../../../testing/e2e/graph'

const {
  annotations,
  attachments,
  documents,
  labels,
  projects,
  reviews,
  revisions,
  sections,
  tickets,
  users,
  workspaces,
} = fixtureRows

const validationTicket = '00000000-0000-4000-8000-000000005001'
const duplicateSlugProject = '00000000-0000-4000-8000-000000005002'
const scopedSlugProject = '00000000-0000-4000-8000-000000005003'
const uniqueSlugProject = '00000000-0000-4000-8000-000000005004'

e2e('validates required fields, lengths, bounds, and enums on create', async ({ database }) => {
  const base = {
    id: validationTicket,
    name: 'Validation ticket',
    owner: users.alice,
    project: projects.atlasRoadmap,
    rank: 5,
    severity: 'High',
  }

  await expect(database.create('Ticket', base))
    .rejects.toMatchObject({ code: 'validation' })
  await expect(database.create('Ticket', { ...base, title: null }))
    .rejects.toMatchObject({ code: 'validation' })
  await expect(database.create('Ticket', { ...base, title: 'x'.repeat(81) }))
    .rejects.toMatchObject({ code: 'validation' })
  await expect(database.create('Ticket', { ...base, score: 11, title: 'Score above maximum' }))
    .rejects.toMatchObject({ code: 'validation' })
  await expect(database.create('Ticket', { ...base, score: -1, title: 'Score below minimum' }))
    .rejects.toMatchObject({ code: 'validation' })
  await expect(database.create('Ticket', { ...base, severity: 'Impossible', title: 'Invalid enum' }))
    .rejects.toMatchObject({ code: 'constraint' })

  expect(await database.create('Ticket', {
    ...base,
    score: 10,
    title: 'x'.repeat(80),
  })).toMatchObject({ id: validationTicket, score: 10, title: 'x'.repeat(80) })
  expect(await database.query('Ticket', {
    fields: ['id', 'score', 'title'],
    where: { id: validationTicket },
  })).toEqual([{ id: validationTicket, score: 10, title: 'x'.repeat(80) }])
}, { actor: users.alice })

e2e('validates workspace approval and scoped project slug uniqueness', async ({ database }) => {
  await expect(database.edit('Workspace', { id: workspaces.cipher }, {
    published: true,
  })).rejects.toMatchObject({ code: 'constraint' })
  expect(await database.query('Workspace', {
    fields: ['approved', 'published'],
    where: { id: workspaces.cipher },
  })).toEqual([{ approved: false, published: false }])

  expect(await database.edit('Workspace', { id: workspaces.cipher }, {
    approved: true,
    published: true,
  })).toMatchObject({
    edited: 1,
    record: { approved: true, id: workspaces.cipher, published: true },
  })

  await expect(database.create('Project', {
    code: 'VALIDATION-DUPLICATE',
    id: duplicateSlugProject,
    name: 'Duplicate slug',
    slug: 'roadmap',
    workspace: workspaces.atlas,
  })).rejects.toMatchObject({ code: 'constraint' })
  expect(await database.query('Project', {
    fields: ['id'],
    where: { id: duplicateSlugProject },
  })).toEqual([])

  expect(await database.create('Project', {
    code: 'VALIDATION-SCOPED',
    id: scopedSlugProject,
    name: 'Scoped slug',
    slug: 'roadmap',
    workspace: workspaces.cipher,
  })).toMatchObject({
    id: scopedSlugProject,
    slug: 'roadmap',
    workspace: { entity: 'Workspace', id: workspaces.cipher, name: 'CIPHER' },
  })
  expect(await database.create('Project', {
    code: 'VALIDATION-UNIQUE',
    id: uniqueSlugProject,
    name: 'Unique slug',
    slug: 'validation',
    workspace: workspaces.atlas,
  })).toMatchObject({
    id: uniqueSlugProject,
    slug: 'validation',
    workspace: { entity: 'Workspace', id: workspaces.atlas, name: 'ATLAS' },
  })
}, { actor: users.ada })

e2e('validates closed work items and document revision invariants at final state', async ({ database }) => {
  await expect(database.tx(async sql => {
    await sql.edit('Ticket', { id: tickets.api }, {
      status: 'Closed',
    })
  })).rejects.toMatchObject({ code: 'constraint' })
  expect(await database.query('Ticket', {
    fields: ['active', 'status'],
    where: { id: tickets.api },
  })).toEqual([{ active: true, status: 'Open' }])

  expect(await database.edit('Ticket', { id: tickets.api }, {
    active: false,
    status: 'Closed',
  })).toMatchObject({ edited: 1, record: { active: false, status: 'Closed' } })

  await expect(database.tx(async sql => {
    await sql.edit('Specification', { id: documents.architecture }, {
      status: 'Closed',
    })
  })).rejects.toMatchObject({ code: 'constraint' })
  expect(await database.query('Specification', {
    fields: ['approved', 'status'],
    where: { id: documents.architecture },
  })).toEqual([{ approved: false, status: 'Open' }])

  expect(await database.edit('Specification', { id: documents.architecture }, {
    active: false,
    approved: true,
    status: 'Closed',
  })).toMatchObject({ edited: 1, record: { active: false, approved: true, status: 'Closed' } })

  await expect(database.tx(async sql => {
    await sql.edit('Specification', { id: documents.architecture }, {
      currentRevision: revisions.unassigned,
    })
  })).rejects.toMatchObject({ code: 'constraint' })
  expect(await database.query('Specification', {
    fields: ['currentRevision.version'],
    where: { id: documents.architecture },
  })).toEqual([{
    currentRevision: { entity: 'Revision', id: revisions.architecture2, name: 'Architecture rev 2', version: '2' },
  }])

  expect(await database.edit('Specification', { id: documents.architecture }, {
    currentRevision: revisions.architecture1,
  })).toMatchObject({ edited: 1 })
  expect(await database.query('Specification', {
    fields: ['currentRevision.version'],
    where: { id: documents.architecture },
  })).toEqual([{
    currentRevision: { entity: 'Revision', id: revisions.architecture1, name: 'Architecture rev 1', version: '1' },
  }])
}, { actor: users.alice })

e2e('validates review targets and owned annotations', async ({ database }) => {
  await expect(database.tx(async sql => {
    await sql.edit('Review', { id: reviews.apiApproved }, {
      document: documents.architecture,
    })
  })).rejects.toMatchObject({ code: 'constraint' })
  expect(await database.query('Review', {
    fields: ['document.name', 'ticket.name'],
    where: { id: reviews.apiApproved },
  })).toEqual([{
    document: null,
    ticket: { entity: 'Ticket', id: tickets.api, name: 'API' },
  }])

  await expect(database.tx(async sql => {
    await sql.edit('Annotation', { id: annotations.diagram1 }, {
      attachment: attachments.privateDesign,
    })
  })).rejects.toMatchObject({ code: 'constraint' })
  expect(await database.query('Annotation', {
    fields: ['attachment.name'],
    where: { id: annotations.diagram1 },
  })).toEqual([{
    attachment: { entity: 'ImageAttachment', id: attachments.diagram, name: 'Diagram' },
  }])

  expect(await database.edit('Annotation', { id: annotations.diagram1 }, {
    attachment: attachments.interface,
  })).toMatchObject({ edited: 1 })
  expect(await database.query('Annotation', {
    fields: ['attachment.name'],
    where: { id: annotations.diagram1 },
  })).toEqual([{
    attachment: { entity: 'ImageAttachment', id: attachments.interface, name: 'Interface' },
  }])
}, { actor: users.ada })

e2e('validates attachment section ownership across documents', async ({ database }) => {
  await expect(database.edit('ImageAttachment', { id: attachments.privateDesign }, {
    section: sections.design,
  })).rejects.toMatchObject({ code: 'constraint' })
  expect(await database.query('ImageAttachment', {
    fields: ['section.name'],
    where: { id: attachments.privateDesign },
  })).toEqual([{ section: null }])

  expect(await database.edit('ImageAttachment', { id: attachments.privateDesign }, {
    section: sections.operations,
  })).toMatchObject({ edited: 1 })
  expect(await database.query('ImageAttachment', {
    fields: ['section.name'],
    where: { id: attachments.privateDesign },
  })).toEqual([{
    section: { entity: 'Section', id: sections.operations, name: 'Operations' },
  }])
}, { actor: users.bob })

e2e('validates upserts and relationship mutations while preserving persisted state', async ({ database }) => {
  await expect(database.upsert('Project', { id: projects.atlasRoadmap }, {
    slug: 'delivery',
  })).rejects.toMatchObject({ code: 'constraint' })
  expect(await database.query('Project', {
    fields: ['slug'],
    where: { id: projects.atlasRoadmap },
  })).toEqual([{ slug: 'roadmap' }])

  await expect(database.create('ProjectAttachment', {
    attachment: attachments.unattachedFile,
    label: labels.unused,
    position: 6,
    project: projects.atlasRoadmap,
    quantity: 0,
    role: 'Editable',
  })).rejects.toMatchObject({ code: 'validation' })
  await expect(database.create('ProjectAttachment', {
    attachment: labels.backend,
    label: labels.unused,
    position: 6,
    project: projects.atlasRoadmap,
    quantity: 1,
    role: 'Editable',
  })).rejects.toMatchObject({ code: 'constraint' })
  expect(await database.query('Project', {
    fields: ['id', 'attachmentEntries{$limit:null}', 'attachmentEntries.attachment'],
    where: { id: projects.atlasRoadmap },
  })).toEqual([{
    attachmentEntries: {
      $matched: 5,
      $total: 5,
      items: expect.arrayContaining([
        expect.objectContaining({ attachment: attachments.diagram }),
      ]),
    },
    id: projects.atlasRoadmap,
  }])

  expect(await database.create('ProjectAttachment', {
    attachment: attachments.unattachedFile,
    label: labels.unused,
    position: 6,
    project: projects.atlasRoadmap,
    quantity: 1,
    role: 'Editable',
  })).toMatchObject({
    attachment: attachments.unattachedFile,
    label: labels.unused,
    position: 6,
    project: projects.atlasRoadmap,
    quantity: 1,
    role: 'Editable',
  })
}, { actor: users.alice })
