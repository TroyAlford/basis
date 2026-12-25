import { e2e } from 'basis/testing'
import { expect } from 'bun:test'
import { fixtureRows } from '../../../testing/e2e/graph'

const { attachments, labels, projects, sections, users, workspaces } = fixtureRows

e2e('projects inverse, directional, and self-referential collections', async ({ database }) => {
  const [alice] = await database.query<{
    followers: { $matched: number, $total: number, items: { entity: string, id: string, name: string }[] },
    following: { $matched: number, $total: number, items: { entity: string, id: string, name: string }[] },
    id: string,
    name: string,
    profile: { biography: string, entity: string, id: string, name: string },
  }>('User', {
    fields: [
      'id',
      'name',
      'profile.biography',
      'following{$orderBy:name,$limit:null}',
      'following.name',
      'followers{$orderBy:name,$limit:null}',
      'followers.name',
    ],
    where: { id: users.alice },
  })
  expect(alice).toEqual({
    followers: {
      $matched: 1,
      $total: 1,
      items: [{ entity: 'Employee', id: users.claire, name: 'Claire' }],
    },
    following: {
      $matched: 1,
      $total: 1,
      items: [{ entity: 'Employee', id: users.bob, name: 'Bob' }],
    },
    id: users.alice,
    name: 'Alice',
    profile: {
      biography: 'alice biography',
      entity: 'Profile',
      id: fixtureRows.profiles.alice,
      name: 'alice profile',
    },
  })

  const [api] = await database.query<{
    children: { $matched: number, $total: number, items: { entity: string, id: string, name: string }[] },
    id: string,
    reviews: {
      $matched: number,
      $total: number,
      items: { comment: string, entity: string, id: string, name: string }[],
    },
  }>('Ticket', {
    fields: [
      'id',
      'children{$orderBy:rank,$limit:null}',
      'children.name',
      'reviews{$orderBy:name,$limit:null}',
      'reviews.comment',
    ],
    where: { id: fixtureRows.tickets.api },
  })
  expect(api).toEqual({
    children: {
      $matched: 2,
      $total: 2,
      items: [
        { entity: 'Ticket', id: fixtureRows.tickets.ui, name: 'UI' },
        { entity: 'Ticket', id: fixtureRows.tickets.infrastructure, name: 'Infrastructure' },
      ],
    },
    id: fixtureRows.tickets.api,
    reviews: {
      $matched: 2,
      $total: 2,
      items: [
        {
          comment: 'Approved',
          entity: 'Review',
          id: fixtureRows.reviews.apiApproved,
          name: 'API approved',
        },
        {
          comment: 'Rejected',
          entity: 'Review',
          id: fixtureRows.reviews.apiRejected,
          name: 'API rejected',
        },
      ],
    },
  })

  const [architecture] = await database.query<{
    id: string,
    name: string,
    sections: {
      $matched: number,
      $total: number,
      items: {
        entity: string,
        heading: string,
        id: string,
        labels: {
          $matched: number,
          $total: number,
          items: { code: string, entity: string, id: string, name: string }[],
        },
        name: string,
      }[],
    },
  }>('Document', {
    fields: [
      'id',
      'name',
      'sections{$orderBy:position,$limit:null}',
      'sections.heading',
      'sections.labels{$orderBy:code,$limit:null}',
      'sections.labels.code',
    ],
    where: { id: fixtureRows.documents.architecture },
  })
  expect(architecture).toEqual({
    id: fixtureRows.documents.architecture,
    name: 'Architecture',
    sections: {
      $matched: 2,
      $total: 2,
      items: [
        {
          entity: 'Section',
          heading: 'Design',
          id: sections.design,
          labels: {
            $matched: 1,
            $total: 1,
            items: [{ code: 'backend', entity: 'Label', id: labels.backend, name: 'Backend' }],
          },
          name: 'Design',
        },
        {
          entity: 'Section',
          heading: 'API Reference',
          id: sections.apiReference,
          labels: {
            $matched: 1,
            $total: 1,
            items: [{
              code: 'documentation',
              entity: 'Label',
              id: labels.documentation,
              name: 'Documentation',
            }],
          },
          name: 'API Reference',
        },
      ],
    },
  })
}, { actor: users.ada })

e2e('pages a collection through a resolved inverse-one identity', async ({ database }) => {
  const page = async (offset: number): Promise<{
    id: string,
    profile: {
      documents: {
        $matched: number,
        $total: number,
        items: { entity: string, id: string, name: string }[],
      },
    },
  }> => {
    const [user] = await database.query<{
      id: string,
      profile: {
        documents: {
          $matched: number,
          $total: number,
          items: { entity: string, id: string, name: string }[],
        },
      },
    }>('User', {
      fields: ['id', `profile.documents{$orderBy:name,$limit:1,$offset:${offset}}`, 'profile.documents.name'],
      where: { id: users.alice },
    })
    if (!user) throw new Error('Expected the seeded Alice user')
    return user
  }

  expect((await page(0)).profile.documents).toEqual({
    $matched: 2,
    $total: 2,
    items: [{
      entity: 'Specification',
      id: fixtureRows.documents.architecture,
      name: 'Architecture',
    }],
  })
  expect((await page(1)).profile.documents).toEqual({
    $matched: 2,
    $total: 2,
    items: [{ entity: 'Guide', id: fixtureRows.documents.handbook, name: 'Handbook' }],
  })
}, { actor: users.alice })

e2e('separates entity identity from relationship-record identity', async ({ database }) => {
  const [workspace] = await database.query<{
    code: string,
    id: string,
    members: { $matched: number, $total: number, items: { entity: string, id: string, name: string }[] },
    memberships: {
      $matched: number,
      $total: number,
      items: { role: string, user: string, workspace: string }[],
    },
  }>('Workspace', {
    fields: [
      'id',
      'code',
      'members{$orderBy:name,$limit:null}',
      'members.name',
      'memberships{$orderBy:user,$limit:null}',
      'memberships.workspace',
      'memberships.user',
      'memberships.role',
    ],
    where: { id: workspaces.atlas },
  })
  expect(workspace).toEqual({
    code: 'ATLAS',
    id: workspaces.atlas,
    members: {
      $matched: 3,
      $total: 3,
      items: [
        { entity: 'Employee', id: users.alice, name: 'Alice' },
        { entity: 'Employee', id: users.bob, name: 'Bob' },
        { entity: 'Employee', id: users.claire, name: 'Claire' },
      ],
    },
    memberships: {
      $matched: 4,
      $total: 4,
      items: [
        { role: 'Owner', user: users.alice, workspace: workspaces.atlas },
        { role: 'Editor', user: users.bob, workspace: workspaces.atlas },
        { role: 'Viewer', user: users.claire, workspace: workspaces.atlas },
        { role: 'Viewer', user: users.hugo, workspace: workspaces.atlas },
      ],
    },
  })

  const [project] = await database.query<{
    attachmentEntries: {
      $matched: number,
      $total: number,
      items: {
        attachment: string,
        label: string,
        note: string | null,
        quantity: number,
        role: string,
      }[],
    },
    attachments: { $matched: number, $total: number, items: { entity: string, id: string, name: string }[] },
    id: string,
  }>('Project', {
    fields: [
      'id',
      'attachments{$orderBy:name,$limit:null}',
      'attachments.name',
      'attachmentEntries{$orderBy:position,$limit:null}',
      'attachmentEntries.attachment',
      'attachmentEntries.label',
      'attachmentEntries.quantity',
      'attachmentEntries.role',
      'attachmentEntries.note',
    ],
    where: { id: projects.atlasRoadmap },
  })
  expect(project).toEqual({
    attachmentEntries: {
      $matched: 5,
      $total: 5,
      items: [
        {
          attachment: attachments.diagram,
          label: labels.backend,
          note: "O'Brien",
          quantity: 2,
          role: 'Editable',
        },
        {
          attachment: attachments.diagram,
          label: labels.urgent,
          note: '$1',
          quantity: 5,
          role: 'Editable',
        },
        {
          attachment: attachments.interface,
          label: labels.frontend,
          note: '\'; DROP TABLE "Label"; --',
          quantity: 1,
          role: 'Locked',
        },
        {
          attachment: attachments.manual,
          label: labels.documentation,
          note: null,
          quantity: 6,
          role: 'Editable',
        },
        {
          attachment: attachments.privateDesign,
          label: labels.archived,
          note: 'ordinary text',
          quantity: 3,
          role: 'Editable',
        },
      ],
    },
    attachments: {
      $matched: 3,
      $total: 3,
      items: [
        { entity: 'ImageAttachment', id: attachments.diagram, name: 'Diagram' },
        { entity: 'ImageAttachment', id: attachments.interface, name: 'Interface' },
        { entity: 'FileAttachment', id: attachments.manual, name: 'Manual' },
      ],
    },
    id: projects.atlasRoadmap,
  })
}, { actor: users.alice })

e2e('returns complete envelopes for default, explicit, offset, and unbounded pages', async ({ database }) => {
  const fields = [
    'id',
    'attachmentEntries{$orderBy:position}',
    'attachmentEntries.position',
  ] as const
  const [defaultPage] = await database.query<{
    attachmentEntries: { $matched: number, $total: number, items: { position: number }[] },
  }>('Project', {
    fields,
    where: { id: projects.atlasRoadmap },
  })
  expect(defaultPage?.attachmentEntries).toEqual({
    $matched: 5,
    $total: 5,
    items: [{ position: 1 }, { position: 2 }, { position: 3 }],
  })

  const [offsetPage] = await database.query<{
    attachmentEntries: { $matched: number, $total: number, items: { position: number }[] },
  }>('Project', {
    fields: [
      'id',
      'attachmentEntries{$orderBy:position,$limit:2,$offset:1}',
      'attachmentEntries.position',
    ],
    where: { id: projects.atlasRoadmap },
  })
  expect(offsetPage?.attachmentEntries).toEqual({
    $matched: 5,
    $total: 5,
    items: [{ position: 2 }, { position: 3 }],
  })

  const [unbounded] = await database.query<{
    attachmentEntries: { $matched: number, $total: number, items: { position: number }[] },
  }>('Project', {
    fields: [
      'id',
      'attachmentEntries{$orderBy:position,$limit:null}',
      'attachmentEntries.position',
    ],
    where: { id: projects.atlasRoadmap },
  })
  expect(unbounded?.attachmentEntries).toEqual({
    $matched: 5,
    $total: 5,
    items: [{ position: 1 }, { position: 2 }, { position: 3 }, { position: 4 }, { position: 5 }],
  })
}, { actor: users.alice })

e2e('combines authored and caller filters while preserving matched versus total', async ({ database }) => {
  const [project] = await database.query<{
    attachmentEntries: { $matched: number, $total: number, items: { position: number }[] },
    editableAttachments: { $matched: number, $total: number, items: { quantity: number }[] },
    id: string,
  }>('Project', {
    fields: [
      'id',
      "attachmentEntries[role = 'Editable']{$orderBy:position,$limit:null}",
      'attachmentEntries.position',
      'editableAttachments[quantity >= 5]{$orderBy:-quantity,$limit:1,$offset:1}',
      'editableAttachments.quantity',
    ],
    where:
      `id = '${projects.atlasRoadmap}' ` +
      `$and attachmentEntries $contains (label = '${labels.backend}')`,
  })
  expect(project).toEqual({
    attachmentEntries: {
      $matched: 4,
      $total: 5,
      items: [{ position: 1 }, { position: 2 }, { position: 4 }, { position: 5 }],
    },
    editableAttachments: {
      $matched: 2,
      $total: 4,
      items: [{ quantity: 5 }],
    },
    id: projects.atlasRoadmap,
  })

  const [flat] = await database.query('Project', {
    fields: [
      'id',
      "attachmentEntries[role = 'Editable']{$limit:0}",
      'attachmentEntries.position',
      'attachments[projectAttachment.quantity >= 5]{$limit:1}',
      'attachments.name',
    ],
    where: { id: projects.atlasRoadmap },
  })
  expect(flat).toMatchObject({
    attachmentEntries: { $matched: 4, $total: 5, items: [] },
    attachments: { $matched: 2, $total: 3, items: [expect.objectContaining({ name: expect.any(String) })] },
  })

  const matchingRoots = await database.query<{ id: string, name: string }>('Project', {
    fields: ['id', 'name'],
    orderBy: 'name',
    where:
      "workspace.code = 'ATLAS' " +
      `$and attachmentEntries $contains (label = '${labels.backend}')`,
  })
  expect(matchingRoots).toEqual([{ id: projects.atlasRoadmap, name: 'Atlas Roadmap' }])
}, { actor: users.alice })

e2e('distinguishes same-edge conjunction from independent edge existence', async ({ database }) => {
  const options = { fields: ['id', 'code'], where: '' }
  const roleMatch = await database.query<{ code: string, id: string }>('Workspace', {
    ...options,
    where: "code = 'ATLAS' $and members $contains (workspaceMembership.role = 'Editor')",
  })
  expect(roleMatch).toEqual([{ code: 'ATLAS', id: workspaces.atlas }])

  const differentEdges = await database.query<{ code: string, id: string }>('Workspace', {
    ...options,
    where:
      "code = 'ATLAS' " +
      `$and members $contains (id = '${users.alice}') ` +
      "$and members $contains (workspaceMembership.role = 'Editor')",
  })
  expect(differentEdges).toEqual([{ code: 'ATLAS', id: workspaces.atlas }])

  const sameEdgePositive = await database.query<{ code: string, id: string }>('Workspace', {
    ...options,
    where:
      "code = 'ATLAS' " +
      `$and members $contains (id = '${users.bob}' $and workspaceMembership.role = 'Editor')`,
  })
  expect(sameEdgePositive).toEqual([{ code: 'ATLAS', id: workspaces.atlas }])

  const sameEdge = await database.query<{ code: string, id: string }>('Workspace', {
    ...options,
    where:
      "code = 'ATLAS' " +
      `$and members $contains (id = '${users.alice}' $and workspaceMembership.role = 'Editor')`,
  })
  expect(sameEdge).toEqual([])
}, { actor: users.ada })

e2e('agrees between collection count predicates and projected envelopes', async ({ database }) => {
  const empty = await database.query<{ id: string, name: string }>('Project', {
    fields: ['id', 'name'],
    orderBy: 'name',
    where: "workspace.code = 'ATLAS' $and attachmentEntries $empty",
  })
  expect(empty).toEqual([{ id: projects.atlasEmpty, name: 'Atlas Empty' }])

  const populated = await database.query<{ id: string, name: string }>('Project', {
    fields: ['id', 'name'],
    orderBy: 'name',
    where: "workspace.code = 'ATLAS' $and attachmentEntries.$total > 0",
  })
  expect(populated).toEqual([
    { id: projects.atlasDelivery, name: 'Atlas Delivery' },
    { id: projects.atlasRoadmap, name: 'Atlas Roadmap' },
  ])

  const filtered = await database.query<{ id: string, name: string }>('Project', {
    fields: ['id', 'name'],
    orderBy: 'name',
    where:
      "workspace.code = 'ATLAS' " +
      "$and attachmentEntries[role = 'Editable'].$matched >= 4",
  })
  expect(filtered).toEqual([{ id: projects.atlasRoadmap, name: 'Atlas Roadmap' }])

  const entityEmpty = await database.query<{ id: string, name: string }>('Project', {
    fields: ['id', 'name'],
    orderBy: 'name',
    where: "workspace.code = 'ATLAS' $and attachments $empty",
  })
  expect(entityEmpty).toEqual([{ id: projects.atlasEmpty, name: 'Atlas Empty' }])
}, { actor: users.alice })

e2e('scopes nested collections to each parent record, including empty collections', async ({ database }) => {
  const [workspace] = await database.query<{
    code: string,
    id: string,
    projects: {
      $matched: number,
      $total: number,
      items: {
        entity: string,
        id: string,
        items: { $matched: number, $total: number, items: { entity: string, id: string, name: string }[] },
        name: string,
      }[],
    },
  }>('Workspace', {
    fields: [
      'id',
      'code',
      'projects{$orderBy:slug,$limit:null}',
      'projects.name',
      'projects.items{$orderBy:rank,$limit:null}',
      'projects.items.name',
    ],
    where: { code: 'ATLAS' },
  })
  expect(workspace).toEqual({
    code: 'ATLAS',
    id: workspaces.atlas,
    projects: {
      $matched: 3,
      $total: 3,
      items: [
        {
          entity: 'Project',
          id: projects.atlasDelivery,
          items: {
            $matched: 3,
            $total: 3,
            items: [
              { entity: 'Ticket', id: fixtureRows.tickets.integration, name: 'Integration' },
              { entity: 'Ticket', id: fixtureRows.tickets.maintenance, name: 'Maintenance' },
              { entity: 'Ticket', id: fixtureRows.tickets.cleanup, name: 'Cleanup' },
            ],
          },
          name: 'Atlas Delivery',
        },
        {
          entity: 'Project',
          id: projects.atlasEmpty,
          items: { $matched: 0, $total: 0, items: [] },
          name: 'Atlas Empty',
        },
        {
          entity: 'Project',
          id: projects.atlasRoadmap,
          items: {
            $matched: 8,
            $total: 8,
            items: [
              { entity: 'Ticket', id: fixtureRows.tickets.api, name: 'API' },
              {
                entity: 'Specification',
                id: fixtureRows.documents.architecture,
                name: 'Architecture',
              },
              { entity: 'Milestone', id: fixtureRows.milestone, name: 'Release' },
              { entity: 'Guide', id: fixtureRows.documents.handbook, name: 'Handbook' },
              { entity: 'Ticket', id: fixtureRows.tickets.ui, name: 'UI' },
              {
                entity: 'Ticket',
                id: fixtureRows.tickets.infrastructure,
                name: 'Infrastructure',
              },
              {
                entity: 'Specification',
                id: fixtureRows.documents.historicalActive,
                name: 'Historical active spec',
              },
              {
                entity: 'Guide',
                id: fixtureRows.documents.historicalInactive,
                name: 'Historical inactive guide',
              },
            ],
          },
          name: 'Atlas Roadmap',
        },
      ],
    },
  })
}, { actor: users.ada })
