import { Operator } from 'basis/server'
import { e2e } from 'basis/testing'
import { expect } from 'bun:test'
import { fixtureRows } from '../../../testing/e2e/graph'
import { preparedE2E } from '../../testing/e2eEnvironment'

const { attachments, documents, labels, projects, sections, tickets, users, workspaces } = fixtureRows

const rankFiveTicket = '00000000-0000-4000-8000-000000004001'
const rankThirtyFiveTicket = '00000000-0000-4000-8000-000000004002'
const rankFortyFiveTicket = '00000000-0000-4000-8000-000000004003'
const claireTicket = '00000000-0000-4000-8000-000000004004'
const danTicket = '00000000-0000-4000-8000-000000004005'

const membershipIdentity = (workspace: string, user: string) => ({
  filters: [
    { field: 'workspace', operator: Operator.Comparison.Equal, value: workspace },
    { field: 'user', operator: Operator.Comparison.Equal, value: user },
  ],
  operator: Operator.Logical.And,
})

/**
 * Read one persisted membership through the owner capability.
 * @param workspace - Workspace identity.
 * @param user - User identity.
 * @returns Matching membership roles.
 */
async function ownerMemberships(workspace: string, user: string): Promise<{ role: string }[]> {
  return await preparedE2E().database.asOwner(async owner => {
    const [row] = await owner.query<{
      memberships: { items: { role: string, user: string }[] },
    }>('Workspace', {
      fields: ['id', 'memberships{$limit:null}', 'memberships.user', 'memberships.role'],
      where: { id: workspace },
    })
    return (row?.memberships.items ?? [])
      .filter(item => item.user === user)
      .map(item => ({ role: item.role }))
  })
}

e2e('separates anonymous, member, and administrator workspace reads', async ({ server }) => {
  const read = async (actor?: string): Promise<{ code: string }[]> => {
    const response = await server.request('/api/e2e/workspaces', {
      headers: actor === undefined ? {} : { 'x-actor': actor },
    })
    expect(response.status).toBe(200)
    return await response.json() as { code: string }[]
  }

  expect(await read()).toEqual([])
  expect(await read(users.alice)).toEqual([{ code: 'ATLAS' }, { code: 'BEACON' }])
  expect(await read(users.ada)).toEqual([
    { code: 'ATLAS' },
    { code: 'BEACON' },
    { code: 'CIPHER' },
    { code: 'PORTFOLIO' },
  ])
  expect(await read('00000000-0000-4000-8000-000000009999')).toEqual([])
}, { actor: null })

e2e('authorizes project announcements through workspace membership', async ({ database }) => {
  expect(await database.query<{ audience: string, name: string }>('Announcement', {
    fields: ['name', 'audience'],
    orderBy: 'name',
  })).toEqual([
    { audience: 'Project', name: 'Atlas announcement' },
    { audience: 'Member', name: 'Member announcement' },
    { audience: 'Public', name: 'Public announcement' },
  ])
}, { actor: users.alice })

e2e('denies project announcements to authenticated outsiders', async ({ database }) => {
  expect(await database.query<{ audience: string, name: string }>('Announcement', {
    fields: ['name', 'audience'],
    orderBy: 'name',
  })).toEqual([
    { audience: 'Member', name: 'Member announcement' },
    { audience: 'Public', name: 'Public announcement' },
  ])
}, { actor: users.contractorDan })

e2e('authorizes aliased section-label paths through primary and backup documents', async ({ database }) => {
  expect(await database.sql<{ label: string, section: string }[]>`
    SELECT "section.id" AS "section", "label.id" AS "label"
    FROM "SectionLabel"
    ORDER BY "section.id", "label.id"
  `).toEqual([
    { label: labels.backend, section: sections.design },
    { label: labels.documentation, section: sections.apiReference },
    { label: labels.urgent, section: sections.deployment },
    { label: labels.backend, section: sections.operations },
  ])

  expect(await database.sql<{ position: number }[]>`
    UPDATE "SectionLabel"
    SET "position" = 9
    WHERE "section.id" = ${sections.design} AND "label.id" = ${labels.backend}
    RETURNING "position"
  `).toEqual([])
  expect(await preparedE2E().database.asOwner(async owner => owner.sql<{ position: number }[]>`
    SELECT "position"
    FROM "SectionLabel"
    WHERE "section.id" = ${sections.design} AND "label.id" = ${labels.backend}
  `)).toEqual([{ position: 1 }])
}, { actor: users.alice })

e2e('admin updates and deletes section labels through PostgreSQL', async ({ database }) => {
  expect(await database.sql<{ label: string, position: number, section: string }[]>`
    UPDATE "SectionLabel"
    SET "position" = 2
    WHERE "section.id" = ${sections.design} AND "label.id" = ${labels.backend}
    RETURNING "section.id" AS "section", "label.id" AS "label", "position"
  `).toEqual([{ label: labels.backend, position: 2, section: sections.design }])
  expect(await preparedE2E().database.asOwner(async owner => owner.sql<{ position: number }[]>`
    SELECT "position"
    FROM "SectionLabel"
    WHERE "section.id" = ${sections.design} AND "label.id" = ${labels.backend}
  `)).toEqual([{ position: 2 }])

  expect(await database.sql<{ label: string, position: number, section: string }[]>`
    DELETE FROM "SectionLabel"
    WHERE "section.id" = ${sections.design} AND "label.id" = ${labels.backend}
    RETURNING "section.id" AS "section", "label.id" AS "label", "position"
  `).toEqual([{ label: labels.backend, position: 2, section: sections.design }])
  expect(await preparedE2E().database.asOwner(async owner => owner.sql<{ position: number }[]>`
    SELECT "position"
    FROM "SectionLabel"
    WHERE "section.id" = ${sections.design} AND "label.id" = ${labels.backend}
  `)).toEqual([])
}, { actor: users.ada })

e2e('separates work item read, create, update, and delete thresholds', async ({ database }) => {
  expect(await database.query<{ id: string, rank: number }>('Ticket', {
    fields: ['id', 'rank'],
    orderBy: 'rank',
    where: { project: projects.atlasRoadmap },
  })).toEqual([
    { id: tickets.api, rank: 10 },
    { id: tickets.ui, rank: 25 },
  ])

  expect(await database.edit('Ticket', { id: tickets.ui }, {
    title: 'Visible but not editable',
  })).toEqual({ edited: 0 })
  expect(await database.edit('Ticket', { id: tickets.api }, {
    title: 'Authorized update',
  })).toMatchObject({
    edited: 1,
    record: { id: tickets.api, title: 'Authorized update' },
  })
  await expect(database.edit('Ticket', { id: tickets.api }, {
    rank: 25,
  })).rejects.toMatchObject({ code: 'authorization' })

  expect(await database.delete('Ticket', { id: tickets.infrastructure })).toEqual({ deleted: 0 })
  expect(await database.delete('Ticket', { id: tickets.backlog })).toEqual({ deleted: 1 })

  await expect(database.create('Ticket', {
    id: rankThirtyFiveTicket,
    name: 'Rank thirty five',
    owner: users.alice,
    project: projects.atlasRoadmap,
    rank: 35,
    severity: 'Low',
    title: 'Rank thirty five',
  })).rejects.toMatchObject({ code: 'authorization' })
  await expect(database.create('Ticket', {
    id: rankFortyFiveTicket,
    name: 'Rank forty five',
    owner: users.alice,
    project: projects.atlasRoadmap,
    rank: 45,
    severity: 'Low',
    title: 'Rank forty five',
  })).rejects.toMatchObject({ code: 'authorization' })
  expect(await database.create('Ticket', {
    id: rankFiveTicket,
    name: 'Rank five',
    owner: users.alice,
    project: projects.atlasRoadmap,
    rank: 5,
    severity: 'Low',
    title: 'Rank five',
  })).toMatchObject({ id: rankFiveTicket, rank: 5, title: 'Rank five' })

  await expect(database.upsert('Ticket', { id: tickets.ui }, {
    name: 'Unauthorized upsert',
    owner: users.alice,
    project: projects.atlasRoadmap,
    rank: 5,
    severity: 'Low',
    title: 'Unauthorized upsert',
  })).rejects.toMatchObject({ code: 'operation' })

  const ownerState = await preparedE2E().database.asOwner(async owner => ({
    api: await owner.query<{ rank: number, title: string }>('Ticket', {
      fields: ['rank', 'title'],
      where: { id: tickets.api },
    }),
    backlog: await owner.query<{ id: string }>('Ticket', {
      fields: ['id'],
      where: { id: tickets.backlog },
    }),
    infrastructure: await owner.query<{ id: string }>('Ticket', {
      fields: ['id'],
      where: { id: tickets.infrastructure },
    }),
    rankFive: await owner.query<{ id: string }>('Ticket', {
      fields: ['id'],
      where: { id: rankFiveTicket },
    }),
    rankFortyFive: await owner.query<{ id: string }>('Ticket', {
      fields: ['id'],
      where: { id: rankFortyFiveTicket },
    }),
    rankThirtyFive: await owner.query<{ id: string }>('Ticket', {
      fields: ['id'],
      where: { id: rankThirtyFiveTicket },
    }),
    ui: await owner.query<{ title: string }>('Ticket', {
      fields: ['title'],
      where: { id: tickets.ui },
    }),
    upsert: await owner.query<{ id: string }>('Ticket', {
      fields: ['id'],
      where: { title: 'Unauthorized upsert' },
    }),
  }))
  expect(ownerState).toEqual({
    api: [{ rank: 10, title: 'Authorized update' }],
    backlog: [],
    infrastructure: [{ id: tickets.infrastructure }],
    rankFive: [{ id: rankFiveTicket }],
    rankFortyFive: [],
    rankThirtyFive: [],
    ui: [{ title: 'UI' }],
    upsert: [],
  })
}, { actor: users.alice })

e2e('requires the create grant in addition to workspace membership', async ({ database }) => {
  await expect(database.create('Ticket', {
    id: claireTicket,
    name: 'Claire ticket',
    owner: users.claire,
    rank: 5,
    severity: 'Low',
    title: 'Claire ticket',
  })).rejects.toMatchObject({ code: 'authorization' })

  expect(await preparedE2E().database.asOwner(async owner => owner.query<{ id: string }>('Ticket', {
    fields: ['id'],
    where: { id: claireTicket },
  }))).toEqual([])
}, { actor: users.claire })

e2e('requires edit grants independently of workspace ownership', async ({ database }) => {
  expect(await database.create('Ticket', {
    id: danTicket,
    name: 'Dan unattached',
    owner: users.contractorDan,
    rank: 5,
    severity: 'Low',
    title: 'Dan unattached',
  })).toMatchObject({
    id: danTicket,
    owner: { entity: 'Contractor', id: users.contractorDan, name: 'Dan' },
    title: 'Dan unattached',
  })

  expect(await database.edit('Guide', { id: documents.researchGuide }, {
    title: 'Unauthorized edit',
  })).toEqual({ edited: 0 })

  expect(await preparedE2E().database.asOwner(async owner => owner.query<{ title: string }>('Guide', {
    fields: ['title'],
    where: { id: documents.researchGuide },
  }))).toEqual([{ title: 'Research' }])
}, { actor: users.contractorDan })

e2e('delegates workspace management to the owner and manager', async ({ database }) => {
  expect(await database.edit('Workspace', { code: 'BEACON' }, {
    code: 'BEACON-MANAGED',
  })).toMatchObject({
    edited: 1,
    record: { code: 'BEACON-MANAGED', id: workspaces.beacon },
  })
  expect(await database.edit('Workspace', { code: 'ATLAS' }, {
    code: 'ATLAS-DENIED',
  })).toEqual({ edited: 0 })

  const state = await preparedE2E().database.asOwner(async owner => ({
    atlas: await owner.query<{ code: string }>('Workspace', {
      fields: ['code'],
      where: { id: workspaces.atlas },
    }),
    beacon: await owner.query<{ code: string }>('Workspace', {
      fields: ['code'],
      where: { id: workspaces.beacon },
    }),
  }))
  expect(state).toEqual({
    atlas: [{ code: 'ATLAS' }],
    beacon: [{ code: 'BEACON-MANAGED' }],
  })
}, { actor: users.bob })

e2e('inherits attachment ownership through concrete attachment subtypes', async ({ database }) => {
  expect(await database.edit('ImageAttachment', { id: attachments.diagram }, {
    filename: 'diagram-updated.png',
  })).toMatchObject({
    edited: 1,
    record: { filename: 'diagram-updated.png', id: attachments.diagram },
  })
  expect(await database.edit('ImageAttachment', { id: attachments.privateDesign }, {
    filename: 'hacked.png',
  })).toEqual({ edited: 0 })

  const state = await preparedE2E().database.asOwner(async owner => ({
    diagram: await owner.query<{ filename: string }>('ImageAttachment', {
      fields: ['filename'],
      where: { id: attachments.diagram },
    }),
    privateDesign: await owner.query<{ filename: string }>('ImageAttachment', {
      fields: ['filename'],
      where: { id: attachments.privateDesign },
    }),
  }))
  expect(state).toEqual({
    diagram: [{ filename: 'diagram-updated.png' }],
    privateDesign: [{ filename: 'private.png' }],
  })
}, { actor: users.alice })

e2e('authorizes membership creation, update, and deletion for the workspace owner', async ({ database }) => {
  const identity = membershipIdentity(workspaces.atlas, users.eve)
  expect(await database.create('WorkspaceMembership', {
    role: 'Viewer',
    user: users.eve,
    workspace: workspaces.atlas,
  })).toMatchObject({
    role: 'Viewer',
    user: users.eve,
    workspace: workspaces.atlas,
  })
  expect(await database.edit('WorkspaceMembership', identity, {
    role: 'Editor',
  })).toMatchObject({
    edited: 1,
    record: { role: 'Editor', user: users.eve, workspace: workspaces.atlas },
  })
  expect(await database.delete('WorkspaceMembership', identity)).toEqual({ deleted: 1 })

  expect(await ownerMemberships(workspaces.atlas, users.eve)).toEqual([])
}, { actor: users.alice })

e2e('prevents a non-manager from self-authorizing membership', async ({ database }) => {
  await expect(database.create('WorkspaceMembership', {
    role: 'Owner',
    user: users.contractorDan,
    workspace: workspaces.atlas,
  })).rejects.toMatchObject({ code: 'authorization' })

  expect(await ownerMemberships(workspaces.atlas, users.contractorDan)).toEqual([])
}, { actor: users.contractorDan })

e2e('enforces authorization for native SQL writes', async ({ database }) => {
  await expect(database.tx(async sql => {
    await sql`
      INSERT INTO "WorkspaceMembership" ("workspace.id", "user.id", "role")
      VALUES (${workspaces.cipher}, ${users.alice}, 'Owner')
    `
  })).rejects.toMatchObject({ errno: '42501' })

  expect(await ownerMemberships(workspaces.cipher, users.alice)).toEqual([])
}, { actor: users.alice })
