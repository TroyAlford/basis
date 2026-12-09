import type { PostgresDatabase } from '../../libraries/server/source/Database'
import { ADMIN_ROLE_ID } from '../../libraries/server/source/Graph'
import { referenceGraph } from './referenceGraph'

const uuid = (value: number): string => `00000000-0000-4000-8000-${String(value).padStart(12, '0')}`

const users = {
  ada: uuid(101),
  alice: uuid(102),
  blocked: uuid(109),
  bob: uuid(103),
  claire: uuid(104),
  contractorDan: uuid(105),
  disposable: uuid(110),
  eve: uuid(106),
  hugo: uuid(107),
  retired: uuid(108),
}

const profiles = { alice: uuid(111), bob: uuid(112), claire: uuid(113) }
const workspaces = { atlas: uuid(201), beacon: uuid(202), cipher: uuid(203), portfolio: uuid(204) }
const projects = {
  atlasDelivery: uuid(302),
  atlasEmpty: uuid(303),
  atlasRoadmap: uuid(301),
  beaconRoadmap: uuid(304),
  cipherResearch: uuid(305),
  portfolioArchive: uuid(306),
}
const tickets = {
  api: uuid(401),
  backlog: uuid(405),
  cleanup: uuid(407),
  infrastructure: uuid(403),
  integration: uuid(404),
  maintenance: uuid(406),
  ui: uuid(402),
}
const milestone = uuid(410)
const documents = {
  architecture: uuid(420),
  handbook: uuid(430),
  historicalActive: uuid(432),
  historicalInactive: uuid(433),
  research: uuid(431),
  researchGuide: uuid(434),
}
const reviews = {
  apiApproved: uuid(501),
  apiRejected: uuid(502),
  architectureApproved: uuid(504),
  integrationApproved: uuid(505),
  operationsRejected: uuid(506),
  uiPending: uuid(503),
}
const revisions = {
  architecture1: uuid(601),
  architecture2: uuid(602),
  handbook1: uuid(603),
  operations1: uuid(604),
  unassigned: uuid(605),
}
const sections = {
  apiReference: uuid(702),
  confidential: uuid(705),
  deployment: uuid(703),
  design: uuid(701),
  operations: uuid(704),
}
const attachments = {
  diagram: uuid(801),
  interface: uuid(802),
  manual: uuid(803),
  operationsBackup: uuid(808),
  privateDesign: uuid(804),
  researchData: uuid(805),
  unattachedFile: uuid(807),
  unattachedImage: uuid(806),
}
const annotations = {
  diagram1: uuid(901),
  diagram2: uuid(902),
  interface: uuid(903),
  privateDesign: uuid(904),
  unattached: uuid(905),
}
const labels = {
  archived: uuid(1205),
  backend: uuid(1201),
  documentation: uuid(1203),
  frontend: uuid(1202),
  unused: uuid(1206),
  urgent: uuid(1204),
}
const announcements = {
  atlas: uuid(1304),
  empty: uuid(1305),
  guest: uuid(1302),
  member: uuid(1303),
  public: uuid(1301),
}
const accounts = { atlas: '900000000000000001', beacon: '900000000000000002' }

const portfolioTickets = Array.from({ length: 120 }, (_, index) => uuid(2000 + index))
const portfolioReviews = Array.from({ length: 120 }, (_, index) => uuid(2200 + index))

/** Deterministic identities and seed rows for the reference application. */
export const fixtureRows = {
  accounts,
  annotations,
  announcements,
  attachments,
  documents,
  labels,
  milestone,
  portfolio: { reviews: portfolioReviews, tickets: portfolioTickets },
  profiles,
  projects,
  reviews,
  revisions,
  sections,
  tickets,
  users,
  workspaces,
} as const

/**
 * Insert the deterministic reference application baseline as owner.
 * @param database - Owner database bound to the reference Graph.
 */
export async function seedReference(database: PostgresDatabase): Promise<void> {
  const create = async (entity: string, values: Record<string, unknown>): Promise<unknown> => {
    try {
      return await database.create(entity as never, values as never)
    } catch (error) {
      throw new Error(
        `seed ${entity} ${String(values.id)}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      )
    }
  }

  const role = (name: string): string => {
    const details = referenceGraph.role(name)
    if (!details) throw new Error(`Reference role ${name} is missing`)
    return details.id
  }

  const people = [
    {
      department: 'Engineering',
      email: 'ada@example.com',
      employeeNumber: 'E-001',
      id: users.ada,
      name: 'Ada',
      roles: [ADMIN_ROLE_ID],
      type: 'Employee',
      visible: true,
    },
    {
      department: 'Engineering',
      email: 'alice@example.com',
      employeeNumber: 'E-002',
      id: users.alice,
      manager: users.ada,
      name: 'Alice',
      roles: [role('editor'), role('creator')],
      type: 'Employee',
      visible: true,
    },
    {
      department: 'Product',
      email: 'bob@example.com',
      employeeNumber: 'E-003',
      id: users.bob,
      manager: users.alice,
      name: 'Bob',
      roles: [role('editor'), role('creator')],
      type: 'Employee',
      visible: true,
    },
    {
      department: 'Design',
      email: 'claire@example.com',
      employeeNumber: 'E-004',
      id: users.claire,
      name: 'Claire',
      roles: [],
      type: 'Employee',
      visible: true,
    },
    {
      company: 'Dan LLC',
      email: 'dan@example.com',
      hourlyRate: 90,
      id: users.contractorDan,
      name: 'Dan',
      roles: [role('creator')],
      type: 'Contractor',
      visible: true,
    },
    {
      company: null,
      email: 'eve@example.com',
      hourlyRate: null,
      id: users.eve,
      name: 'Eve',
      roles: [],
      type: 'Contractor',
      visible: true,
    },
    {
      company: null,
      email: 'hugo@example.com',
      hourlyRate: null,
      id: users.hugo,
      name: 'Hugo',
      roles: [],
      type: 'Contractor',
      visible: false,
    },
    {
      department: 'Legacy',
      email: 'retired@example.com',
      employeeNumber: 'E-008',
      id: users.retired,
      name: 'Retired',
      roles: [],
      type: 'Employee',
      visible: true,
    },
    {
      department: 'Legacy',
      email: 'blocked@example.com',
      employeeNumber: 'E-009',
      id: users.blocked,
      name: 'Blocked',
      roles: [],
      type: 'Employee',
      visible: true,
    },
    {
      company: null,
      email: 'disposable@example.com',
      hourlyRate: null,
      id: users.disposable,
      name: 'Disposable',
      roles: [],
      type: 'Contractor',
      visible: true,
    },
  ]

  for (const [index, person] of people.entries()) {
    if (person.type === 'Employee') {
      await create('Employee', {
        directoryVisible: person.visible,
        email: person.email,
        id: person.id,
        name: person.name,
        ...(person.manager === undefined ? {} : { manager: person.manager }),
        department: person.department,
        employeeNumber: person.employeeNumber,
        permissions: [],
      })
    } else {
      await create('Contractor', {
        company: person.company,
        directoryVisible: person.visible,
        email: person.email,
        hourlyRate: person.hourlyRate,
        id: person.id,
        name: person.name,
      })
    }
    const identity = uuid(1500 + index)
    await database.sql`
      INSERT INTO "Entity" ("id", "name", "entity")
      VALUES (${identity}, ${`local:${person.email}`}, 'ExternalIdentity')
    `
    await database.sql`
      INSERT INTO "ExternalIdentity" ("id", "provider", "subject", "revoked", "user.id")
      VALUES (${identity}, 'local', ${person.email}, FALSE, ${person.id})
    `
    for (const roleId of person.roles) {
      await database.sql`
        INSERT INTO "UserRole" ("user.id", "role.id")
        VALUES (${person.id}, ${roleId})
      `
    }
  }

  for (const [userId, id] of Object.entries(profiles)) {
    await create('Profile', {
      biography: `${userId} biography`,
      id,
      name: `${userId} profile`,
      timezone: 'UTC',
      user: users[userId as keyof typeof users],
    })
  }

  await create('UserFollow', { followed: users.bob, follower: users.alice })
  await create('UserFollow', { followed: users.alice, follower: users.claire })
  await create('UserFollow', { followed: users.contractorDan, follower: users.bob })

  const workspaceRows = [
    { approved: true, code: 'ATLAS', id: workspaces.atlas, owner: users.alice, published: true },
    { approved: true, code: 'BEACON', id: workspaces.beacon, owner: users.contractorDan, published: true },
    { approved: false, code: 'CIPHER', id: workspaces.cipher, owner: users.contractorDan, published: false },
    { approved: false, code: 'PORTFOLIO', id: workspaces.portfolio, owner: users.ada, published: false },
  ]
  for (const workspace of workspaceRows) {
    await create('Workspace', { ...workspace, name: workspace.code })
  }
  for (const membership of [
    { role: 'Owner', user: users.alice, workspace: workspaces.atlas },
    { role: 'Editor', user: users.bob, workspace: workspaces.atlas },
    { role: 'Viewer', user: users.claire, workspace: workspaces.atlas },
    { role: 'Viewer', user: users.hugo, workspace: workspaces.atlas },
    { role: 'Owner', user: users.contractorDan, workspace: workspaces.beacon },
    { role: 'Manager', user: users.bob, workspace: workspaces.beacon },
    { role: 'Editor', user: users.alice, workspace: workspaces.beacon },
    { role: 'Viewer', user: users.claire, workspace: workspaces.beacon },
    { role: 'Owner', user: users.contractorDan, workspace: workspaces.cipher },
    { role: 'Viewer', user: users.eve, workspace: workspaces.cipher },
    { role: 'Owner', user: users.ada, workspace: workspaces.portfolio },
  ]) {
    await create('WorkspaceMembership', { ...membership })
  }

  const projectRows = [
    {
      code: 'ATLAS-ROADMAP',
      id: projects.atlasRoadmap,
      name: 'Atlas Roadmap',
      slug: 'roadmap',
      workspace: workspaces.atlas,
    },
    {
      code: 'ATLAS-DELIVERY',
      id: projects.atlasDelivery,
      name: 'Atlas Delivery',
      slug: 'delivery',
      workspace: workspaces.atlas,
    },
    { code: 'ATLAS-EMPTY', id: projects.atlasEmpty, name: 'Atlas Empty', slug: 'empty', workspace: workspaces.atlas },
    {
      code: 'BEACON-ROADMAP',
      id: projects.beaconRoadmap,
      name: 'Beacon Roadmap',
      slug: 'roadmap',
      workspace: workspaces.beacon,
    },
    {
      code: 'CIPHER-RESEARCH',
      id: projects.cipherResearch,
      name: 'Cipher Research',
      slug: 'research',
      workspace: workspaces.cipher,
    },
    {
      code: 'PORTFOLIO-ARCHIVE',
      id: projects.portfolioArchive,
      name: 'Portfolio Archive',
      slug: 'archive',
      workspace: workspaces.portfolio,
    },
  ]
  for (const project of projectRows) {
    await create('Project', { ...project, active: true, description: project.name })
  }

  const itemBase = {
    active: true,
    aliases: null,
    details: null,
    dueOn: '2030-01-01',
    metadata: {},
    owner: users.alice,
    publishedAt: '2020-01-01T00:00:00Z',
    relatedIds: [],
    score: 5,
    status: 'Open',
    tags: [],
  }
  await create('Ticket', {
    ...itemBase,
    estimate: 7,
    id: tickets.api,
    metadata: { kind: 'ticket', meta: { active: true } },
    name: 'API',
    project: projects.atlasRoadmap,
    rank: 10,
    scores: [1, 2, 2],
    severity: 'High',
    tags: ['urgent', 'important'],
    title: 'API',
  })
  await create('Ticket', {
    ...itemBase,
    estimate: null,
    id: tickets.ui,
    metadata: { kind: 'other' },
    name: 'UI',
    parent: tickets.api,
    project: projects.atlasRoadmap,
    rank: 25,
    score: 7,
    scores: [3],
    severity: 'Medium',
    tags: ['urgent'],
    title: 'UI',
  })
  await create('Ticket', {
    ...itemBase,
    estimate: 9,
    id: tickets.infrastructure,
    metadata: {},
    name: 'Infrastructure',
    parent: tickets.api,
    project: projects.atlasRoadmap,
    rank: 35,
    score: 0,
    scores: [],
    severity: 'Low',
    tags: [],
    title: 'Infrastructure',
  })
  await create('Milestone', {
    ...itemBase,
    id: milestone,
    name: 'Release',
    project: projects.atlasRoadmap,
    rank: 15,
    targetDate: '2030-06-01',
    title: 'Release',
  })
  await create('Specification', {
    ...itemBase,
    approved: false,
    estimate: 7,
    id: documents.architecture,
    name: 'Architecture',
    profile: profiles.alice,
    project: projects.atlasRoadmap,
    rank: 12,
    technical: true,
    title: 'Architecture',
    version: '1.0',
  })
  await create('Guide', {
    ...itemBase,
    active: false,
    approved: true,
    audience: 'Members',
    estimate: null,
    id: documents.handbook,
    name: 'Handbook',
    profile: profiles.alice,
    project: projects.atlasRoadmap,
    rank: 18,
    status: 'Closed',
    title: 'Handbook',
  })
  await create('Ticket', {
    ...itemBase,
    estimate: 3,
    id: tickets.integration,
    metadata: ['a', 'b'],
    name: 'Integration',
    owner: users.bob,
    project: projects.atlasDelivery,
    rank: 10,
    score: 2,
    scores: [2, 1, 1],
    severity: 'Low',
    tags: ['b', 'a'],
    title: 'Integration',
  })
  await create('Specification', {
    ...itemBase,
    approved: false,
    estimate: 7,
    id: documents.research,
    name: 'Operations',
    owner: users.bob,
    project: projects.beaconRoadmap,
    rank: 10,
    technical: false,
    title: 'Operations',
    version: '1.0',
  })
  await create('Guide', {
    ...itemBase,
    audience: 'Researchers',
    estimate: 7,
    id: documents.researchGuide,
    name: 'Research',
    owner: users.contractorDan,
    project: projects.cipherResearch,
    rank: 10,
    title: 'Research',
  })
  await create('Ticket', {
    ...itemBase,
    estimate: null,
    id: tickets.backlog,
    metadata: { kind: 'ticket' },
    name: 'Backlog',
    rank: 10,
    score: 10,
    scores: [1, 2],
    severity: 'Low',
    tags: ['a', 'b'],
    title: 'Backlog',
  })
  await create('Ticket', {
    ...itemBase,
    details: null,
    estimate: null,
    id: tickets.maintenance,
    metadata: { kind: null },
    name: 'Maintenance',
    owner: users.bob,
    project: projects.atlasDelivery,
    rank: 20,
    score: 5,
    scores: [4],
    severity: 'Medium',
    tags: ['c'],
    title: 'Maintenance',
  })
  await create('Ticket', {
    ...itemBase,
    details: { nested: [1, 2] },
    estimate: 2,
    id: tickets.cleanup,
    metadata: {},
    name: 'Cleanup',
    owner: users.bob,
    project: projects.atlasDelivery,
    rank: 22,
    score: 5,
    scores: [],
    severity: 'Low',
    tags: [],
    title: 'Cleanup',
  })

  await create('Review', {
    comment: 'Approved',
    id: reviews.apiApproved,
    name: 'API approved',
    outcome: 'Approved',
    rating: 8,
    reviewer: users.bob,
    ticket: tickets.api,
  })
  await create('Review', {
    comment: 'Rejected',
    id: reviews.apiRejected,
    name: 'API rejected',
    outcome: 'Rejected',
    rating: 2,
    reviewer: users.claire,
    ticket: tickets.api,
  })
  await create('Review', {
    comment: 'Pending',
    id: reviews.uiPending,
    name: 'UI pending',
    outcome: 'Pending',
    rating: 5,
    reviewer: users.bob,
    ticket: tickets.ui,
  })
  await create('Review', {
    comment: 'Approved',
    document: documents.architecture,
    id: reviews.architectureApproved,
    name: 'Architecture approved',
    outcome: 'Approved',
    rating: 9,
    reviewer: users.bob,
  })
  await create('Review', {
    comment: 'Approved',
    id: reviews.integrationApproved,
    name: 'Integration approved',
    outcome: 'Approved',
    rating: 7,
    reviewer: users.alice,
    ticket: tickets.integration,
  })
  await create('Review', {
    comment: 'Rejected',
    document: documents.research,
    id: reviews.operationsRejected,
    name: 'Operations rejected',
    outcome: 'Rejected',
    rating: 3,
    reviewer: users.alice,
  })

  await create('Revision', {
    content: 'architecture 1',
    document: documents.architecture,
    id: revisions.architecture1,
    name: 'Architecture rev 1',
    owner: users.alice,
    version: '1',
  })
  await create('Revision', {
    content: 'architecture 2',
    document: documents.architecture,
    id: revisions.architecture2,
    name: 'Architecture rev 2',
    owner: users.alice,
    version: '2',
  })
  await create('Revision', {
    content: 'handbook 1',
    document: documents.handbook,
    id: revisions.handbook1,
    name: 'Handbook rev 1',
    owner: users.alice,
    version: '1',
  })
  await create('Revision', {
    content: 'operations 1',
    document: documents.research,
    id: revisions.operations1,
    name: 'Operations rev 1',
    owner: users.bob,
    version: '1',
  })
  await create('Revision', {
    content: 'unassigned',
    id: revisions.unassigned,
    name: 'Unassigned revision',
    version: '0',
  })
  await database.sql`
    UPDATE "Document"
    SET "currentRevision.id" = ${revisions.architecture2}
    WHERE "id" = ${documents.architecture}
  `
  await database.sql`
    UPDATE "Document"
    SET "currentRevision.id" = ${revisions.handbook1}
    WHERE "id" = ${documents.handbook}
  `
  await database.sql`
    UPDATE "Document"
    SET "currentRevision.id" = ${revisions.operations1}
    WHERE "id" = ${documents.research}
  `

  const sectionRows = [
    {
      backupDocument: documents.researchGuide,
      document: documents.architecture,
      heading: 'Design',
      id: sections.design,
      position: 1,
    },
    { document: documents.architecture, heading: 'API Reference', id: sections.apiReference, position: 2 },
    {
      backupDocument: documents.architecture,
      document: documents.researchGuide,
      heading: 'Deployment',
      id: sections.deployment,
      position: 1,
    },
    {
      backupDocument: documents.researchGuide,
      document: documents.research,
      heading: 'Operations',
      id: sections.operations,
      position: 2,
    },
    { document: documents.researchGuide, heading: 'Confidential', id: sections.confidential, position: 3 },
  ]
  for (const section of sectionRows) {
    await create('Section', { ...section, name: section.heading })
  }

  const attachmentRows = [
    {
      filename: 'diagram.png',
      height: 480,
      id: attachments.diagram,
      name: 'Diagram',
      owner: users.alice,
      section: sections.design,
      size: 100,
      type: 'ImageAttachment',
      url: '/diagram.png',
      visible: true,
      width: 640,
    },
    {
      filename: 'interface.png',
      height: 600,
      id: attachments.interface,
      name: 'Interface',
      owner: users.alice,
      section: sections.apiReference,
      size: 200,
      type: 'ImageAttachment',
      url: '/interface.png',
      visible: true,
      width: 800,
    },
    {
      checksum: 'manual-checksum',
      filename: 'manual.pdf',
      id: attachments.manual,
      mediaType: 'application/pdf',
      name: 'Manual',
      owner: users.alice,
      section: sections.design,
      size: 300,
      type: 'FileAttachment',
      visible: true,
    },
    {
      filename: 'private.png',
      height: 100,
      id: attachments.privateDesign,
      name: 'Private Design',
      owner: users.bob,
      size: 400,
      type: 'ImageAttachment',
      url: '/private.png',
      visible: false,
      width: 100,
    },
    {
      checksum: 'data-checksum',
      filename: 'data.csv',
      id: attachments.researchData,
      mediaType: 'text/csv',
      name: 'Research Data',
      owner: users.contractorDan,
      section: sections.confidential,
      size: 500,
      type: 'FileAttachment',
      visible: false,
    },
    {
      filename: 'unattached.png',
      height: 200,
      id: attachments.unattachedImage,
      name: 'Unattached Image',
      owner: users.alice,
      size: 600,
      type: 'ImageAttachment',
      url: '/unattached.png',
      visible: true,
      width: 200,
    },
    {
      checksum: 'unattached-checksum',
      filename: 'unattached.txt',
      id: attachments.unattachedFile,
      mediaType: 'text/plain',
      name: 'Unattached File',
      owner: users.alice,
      size: 700,
      type: 'FileAttachment',
      visible: true,
    },
    {
      filename: 'backup.png',
      height: 300,
      id: attachments.operationsBackup,
      name: 'Operations Backup',
      owner: users.bob,
      size: 800,
      type: 'ImageAttachment',
      url: '/backup.png',
      visible: true,
      width: 300,
    },
  ]
  for (const attachment of attachmentRows) {
    const { type, ...values } = attachment
    await create(type, values)
  }
  await database.sql`
    UPDATE "Document"
    SET "backupAttachment.id" = ${attachments.privateDesign}
    WHERE "id" = ${documents.architecture}
  `
  await database.sql`
    UPDATE "Document"
    SET "backupAttachment.id" = ${attachments.operationsBackup}
    WHERE "id" = ${documents.research}
  `

  const labelRows = [
    { code: 'backend', color: '#000000', id: labels.backend, name: 'Backend', sortOrder: 1 },
    { code: 'frontend', color: '#111111', id: labels.frontend, name: 'Frontend', sortOrder: 2 },
    { code: 'documentation', color: '#222222', id: labels.documentation, name: 'Documentation', sortOrder: 3 },
    { code: 'urgent', color: '#333333', id: labels.urgent, name: 'Urgent', sortOrder: 4 },
    { code: 'archived', color: '#444444', id: labels.archived, name: 'Archived', sortOrder: 5 },
    { code: 'unused', color: '#555555', id: labels.unused, name: 'Unused', sortOrder: 6 },
  ]
  for (const label of labelRows) {
    await create('Label', label)
  }

  const projectAttachmentRows = [
    {
      attachment: attachments.diagram,
      label: labels.backend,
      note: "O'Brien",
      position: 1,
      project: projects.atlasRoadmap,
      quantity: 2,
      role: 'Editable',
    },
    {
      attachment: attachments.diagram,
      label: labels.urgent,
      note: '$1',
      position: 2,
      project: projects.atlasRoadmap,
      quantity: 5,
      role: 'Editable',
    },
    {
      attachment: attachments.interface,
      label: labels.frontend,
      note: '\'; DROP TABLE "Label"; --',
      position: 3,
      project: projects.atlasRoadmap,
      quantity: 1,
      role: 'Locked',
    },
    {
      attachment: attachments.manual,
      label: labels.documentation,
      note: null,
      position: 4,
      project: projects.atlasRoadmap,
      quantity: 6,
      role: 'Editable',
    },
    {
      attachment: attachments.privateDesign,
      label: labels.archived,
      note: 'ordinary text',
      position: 5,
      project: projects.atlasRoadmap,
      quantity: 3,
      role: 'Editable',
    },
    {
      attachment: attachments.interface,
      label: labels.frontend,
      note: 'delivery',
      position: 1,
      project: projects.atlasDelivery,
      quantity: 5,
      role: 'Editable',
    },
    {
      attachment: attachments.manual,
      label: labels.documentation,
      note: 'delivery manual',
      position: 2,
      project: projects.atlasDelivery,
      quantity: 1,
      role: 'Editable',
    },
    {
      attachment: attachments.privateDesign,
      label: labels.backend,
      note: 'beacon',
      position: 1,
      project: projects.beaconRoadmap,
      quantity: 5,
      role: 'Editable',
    },
    {
      attachment: attachments.researchData,
      label: labels.archived,
      note: 'cipher',
      position: 1,
      project: projects.cipherResearch,
      quantity: 7,
      role: 'Editable',
    },
  ]
  for (const edge of projectAttachmentRows) {
    await create('ProjectAttachment', { ...edge })
  }

  const sectionLabelRows = [
    { label: labels.backend, position: 1, section: sections.design },
    { label: labels.documentation, position: 1, section: sections.apiReference },
    { label: labels.urgent, position: 1, section: sections.deployment },
    { label: labels.backend, position: 1, section: sections.operations },
    { label: labels.archived, position: 1, section: sections.confidential },
  ]
  for (const edge of sectionLabelRows) {
    await create('SectionLabel', { ...edge })
  }

  const annotationRows = [
    {
      attachment: attachments.diagram,
      content: 'diagram 1',
      id: annotations.diagram1,
      name: 'Diagram annotation 1',
      owner: users.alice,
    },
    {
      attachment: attachments.diagram,
      content: 'diagram 2',
      id: annotations.diagram2,
      name: 'Diagram annotation 2',
      owner: users.alice,
    },
    {
      attachment: attachments.interface,
      content: 'interface',
      id: annotations.interface,
      name: 'Interface annotation',
      owner: users.alice,
    },
    {
      attachment: attachments.privateDesign,
      content: 'private',
      id: annotations.privateDesign,
      name: 'Private annotation',
      owner: users.bob,
    },
    { content: 'unattached', id: annotations.unattached, name: 'Unattached annotation', owner: users.alice },
  ]
  for (const annotation of annotationRows) {
    await create('Annotation', annotation)
  }

  const announcementRows = [
    { audience: 'Public', id: announcements.public, message: 'public', name: 'Public announcement' },
    { audience: 'Guest', id: announcements.guest, message: 'guest', name: 'Guest announcement' },
    { audience: 'Member', id: announcements.member, message: 'member', name: 'Member announcement' },
    {
      audience: 'Project',
      id: announcements.atlas,
      message: 'atlas',
      name: 'Atlas announcement',
      project: projects.atlasRoadmap,
    },
    {
      audience: 'Project',
      id: announcements.empty,
      message: 'empty',
      name: 'Empty announcement',
      project: projects.atlasEmpty,
    },
  ]
  for (const announcement of announcementRows) {
    await create('Announcement', announcement)
  }

  await create('SubscriptionAccount', {
    accountNumber: 'SUB-ATLAS',
    balance: 100,
    id: accounts.atlas,
    name: 'Atlas subscription',
    plan: 'Atlas',
    renewalDate: '2030-01-01',
    workspace: workspaces.atlas,
  })
  await create('SubscriptionAccount', {
    accountNumber: 'SUB-BEACON',
    balance: 200,
    id: accounts.beacon,
    name: 'Beacon subscription',
    plan: 'Beacon',
    renewalDate: '2030-02-01',
    workspace: workspaces.beacon,
  })

  for (const [index, ticketId] of portfolioTickets.entries()) {
    await create('Ticket', {
      ...itemBase,
      active: index % 4 !== 0,
      estimate: index % 5,
      id: ticketId,
      metadata: { index },
      name: `Portfolio ticket ${index + 1}`,
      owner: users.ada,
      project: projects.portfolioArchive,
      rank: index + 1,
      score: index % 11,
      scores: [index % 10],
      severity: index % 3 === 0 ? 'High' : index % 3 === 1 ? 'Medium' : 'Low',
      status: index % 4 === 0 ? 'Closed' : 'Open',
      tags: [`tag-${index % 5}`],
      title: `Portfolio ticket ${index + 1}`,
    })
    await create('Review', {
      comment: `review ${index + 1}`,
      id: portfolioReviews[index],
      name: `Portfolio review ${index + 1}`,
      outcome: index % 3 === 0 ? 'Approved' : index % 3 === 1 ? 'Rejected' : 'Pending',
      rating: index % 11,
      reviewer: index % 2 === 0 ? users.ada : users.alice,
      ticket: ticketId,
    })
  }

  await database.sql`
    UPDATE "Project"
    SET "featuredItem.id" = ${tickets.api}
    WHERE "id" = ${projects.atlasRoadmap}
  `
  await database.sql`
    UPDATE "User"
    SET "favorite.id" = ${projects.atlasRoadmap}
    WHERE "id" = ${users.alice}
  `
  await database.sql`
    UPDATE "User"
    SET "favorite.id" = ${documents.architecture}
    WHERE "id" = ${users.bob}
  `

}
