import { Action, Constraint, Graph, Operator, Security } from 'basis/server'

export const FIXTURE_SCHEMA = 'basis_fixture_v2'

const publicActions = {
  [Action.Create]: Security.Public,
  [Action.Delete]: Security.Public,
  [Action.Read]: Security.Public,
  [Action.Update]: Security.Public,
} as const

const workspaceAccess = '$me != null $and (owner = $me $or members $contains (id = $me))'
const workspaceManagement =
  '$me != null $and (owner = $me $or memberships $contains ' +
  "(user.id = $me $and role = 'Manager'))"
const projectAccess = '$me != null $and (workspace.owner = $me $or workspace.members $contains (id = $me))'
const projectManagement =
  '$me != null $and (workspace.owner = $me $or workspace.memberships ' +
  "$contains (user.id = $me $and role = 'Manager'))"
const membershipManagement =
  '$me != null $and (workspace.owner = $me $or workspace.memberships ' +
  "$contains (user.id = $me $and role = 'Manager'))"
const workWorkspace =
  'project.workspace.memberships $contains (user.id = $me $and ' +
  "(role = 'Owner' $or role = 'Manager' $or role = 'Editor'))"
const unattachedOwner = 'project = null $and owner = $me'
const workWrite = `rank < %RANK% $and (${workWorkspace} $or ${unattachedOwner})`
const nullableJsonAccess = {
  filters: [
    {
      filters: [{ field: 'metadata', operator: Operator.Comparison.Contains, value: null }],
      operator: Operator.Logical.Not,
    },
    {
      filters: [{ field: 'metadata', operator: Operator.Comparison.Contains, value: {} }],
      operator: Operator.Logical.Not,
    },
  ],
  operator: Operator.Logical.And,
}

const entities = [
  {
    constraints: [{
      description: 'A user whose name is Blocked cannot be deactivated.',
      name: 'blockedUserActive',
      type: Constraint.Validation,
      where: "deletedAt = null $or name != 'Blocked'",
    }],
    fields: [
      { field: 'email', type: 'String', unique: true },
      { default: true, field: 'directoryVisible', type: 'Boolean' },
      { field: 'manager', nullable: true, target: 'User', type: 'Entity' },
      { field: 'favorite', nullable: true, target: 'Entity', type: 'Entity' },
      { cardinality: 'One', field: 'profile', inverse: 'user', target: 'Profile', type: 'Inverse' },
      { field: 'following', target: 'User', type: 'Collection', via: 'UserFollow[follower = @].followed' },
      { field: 'followers', target: 'User', type: 'Collection', via: 'UserFollow[followed = @].follower' },
      { field: 'workspaces', target: 'Workspace', type: 'Collection', via: 'WorkspaceMembership[user = @].workspace' },
    ],
    name: 'User',
    security: {
      [Action.Create]: { role: 'admin' },
      [Action.Delete]: Security.Public,
      [Action.Read]: [
        { role: 'admin' },
        { where: 'directoryVisible = true' },
        { where: 'id = $me' },
      ],
      [Action.Update]: { role: 'admin' },
    },
  },
  {
    extends: 'User',
    fields: [
      { field: 'department', type: 'String' },
      { field: 'employeeNumber', type: 'String', unique: true },
      { default: [], field: 'permissions', items: { type: 'String' }, type: 'Array' },
    ],
    name: 'Employee',
  },
  {
    extends: 'User',
    fields: [
      { field: 'company', nullable: true, type: 'String' },
      { field: 'hourlyRate', nullable: true, type: 'Number' },
    ],
    name: 'Contractor',
  },
  {
    fields: [
      { field: 'user', inverse: 'profile', target: 'User', type: 'Entity', unique: true },
      { field: 'biography', nullable: true, type: 'String' },
      { default: 'UTC', field: 'timezone', type: 'String' },
      { cardinality: 'Many', field: 'documents', inverse: 'profile', target: 'Document', type: 'Inverse' },
    ],
    name: 'Profile',
    security: {
      [Action.Create]: [{ role: 'admin' }, { where: 'user = $me' }],
      [Action.Delete]: [{ role: 'admin' }, { where: 'user = $me' }],
      [Action.Read]: [{ role: 'admin' }, { where: 'user = $me' }],
      [Action.Update]: [{ role: 'admin' }, { where: 'user = $me' }],
    },
  },
  {
    constraints: [{
      description: 'A published workspace must be approved.',
      name: 'publishedWorkspaceApproved',
      type: Constraint.Validation,
      where: 'published = false $or approved = true',
    }],
    fields: [
      { field: 'code', type: 'String', unique: true },
      { field: 'owner', target: 'User', type: 'Entity' },
      { default: false, field: 'published', type: 'Boolean' },
      { default: false, field: 'approved', type: 'Boolean' },
      { cardinality: 'Many', field: 'projects', inverse: 'workspace', target: 'Project', type: 'Inverse' },
      { field: 'members', target: 'User', type: 'Collection', via: 'WorkspaceMembership[workspace = @].user' },
      {
        field: 'memberships',
        target: 'WorkspaceMembership',
        type: 'Collection',
        via: 'WorkspaceMembership[workspace = @]',
      },
    ],
    name: 'Workspace',
    security: {
      [Action.Create]: { role: 'admin' },
      [Action.Delete]: { role: 'admin' },
      [Action.Read]: [{ role: 'admin' }, { where: workspaceAccess }],
      [Action.Update]: [{ role: 'admin' }, { where: workspaceManagement }],
    },
  },
  {
    constraints: [{
      description: 'A project slug is unique within its workspace.',
      fields: ['workspace', 'slug'],
      name: 'projectWorkspaceSlug',
      type: Constraint.Structural,
    }],
    fields: [
      { field: 'code', type: 'String', unique: true },
      { field: 'slug', type: 'String' },
      { field: 'workspace', inverse: 'projects', target: 'Workspace', type: 'Entity' },
      { field: 'description', nullable: true, type: 'String' },
      { default: true, field: 'active', type: 'Boolean' },
      { field: 'featuredItem', nullable: true, target: 'WorkItem', type: 'Entity' },
      { cardinality: 'Many', field: 'items', inverse: 'project', target: 'WorkItem', type: 'Inverse' },
      {
        field: 'attachments',
        target: 'Attachment',
        type: 'Collection',
        via: 'ProjectAttachment[project = @].attachment',
      },
      {
        field: 'attachmentEntries',
        target: 'ProjectAttachment',
        type: 'Collection',
        via: 'ProjectAttachment[project = @]',
      },
      {
        field: 'editableAttachments',
        target: 'ProjectAttachment',
        type: 'Collection',
        via: "ProjectAttachment[project = @ $and role != 'Locked']",
      },
      {
        field: 'substantialAttachments',
        target: 'ProjectAttachment',
        type: 'Collection',
        via: 'ProjectAttachment[project = @ $and quantity > 4]',
      },
    ],
    name: 'Project',
    security: {
      [Action.Create]: [{ role: 'admin' }, { where: projectManagement }],
      [Action.Delete]: [{ role: 'admin' }, { where: projectManagement }],
      [Action.Read]: [{ role: 'admin' }, { where: projectAccess }],
      [Action.Update]: [{ role: 'admin' }, { where: projectManagement }],
    },
  },
  {
    constraints: [
      {
        description: 'A closed work item cannot remain active.',
        name: 'closedWorkItemInactive',
        type: Constraint.Validation,
        where: "status != 'Closed' $or active = false",
      },
    ],
    fields: [
      { field: 'project', inverse: 'items', nullable: true, target: 'Project', type: 'Entity' },
      { field: 'parent', inverse: 'children', nullable: true, target: 'WorkItem', type: 'Entity' },
      { cardinality: 'Many', field: 'children', inverse: 'parent', target: 'WorkItem', type: 'Inverse' },
      { field: 'owner', target: 'User', type: 'Entity' },
      { field: 'assignee', nullable: true, target: 'User', type: 'Entity' },
      { field: 'title', maxLength: 80, type: 'String' },
      { field: 'description', nullable: true, type: 'String' },
      { default: 'Open', enum: 'WorkStatus', field: 'status', type: 'Enum' },
      { default: true, field: 'active', type: 'Boolean' },
      { field: 'rank', type: 'Number' },
      { default: 0, field: 'score', maximum: 10, minimum: 0, type: 'Number' },
      { field: 'dueOn', nullable: true, type: 'Date' },
      { field: 'publishedAt', nullable: true, type: 'Timestamp' },
      { default: [], field: 'tags', items: { type: 'String' }, type: 'Array' },
      { field: 'aliases', items: { type: 'String' }, nullable: true, type: 'Array' },
      { default: [], field: 'relatedIds', items: { format: 'UUID', type: 'ID' }, type: 'Array' },
      { default: {}, field: 'metadata', type: 'JSON' },
      { field: 'details', nullable: true, type: 'JSON' },
    ],
    name: 'WorkItem',
    security: {
      [Action.Create]: [
        { role: 'admin' },
        { grant: 'createWork', where: workWrite.replace('%RANK%', '40') },
      ],
      [Action.Delete]: [
        { role: 'admin' },
        { grant: 'editWork', where: workWrite.replace('%RANK%', '40') },
      ],
      [Action.Read]: [
        { role: 'admin' },
        { where: `rank < 30 $and (owner = $me $or ${workWorkspace})` },
      ],
      [Action.Update]: [
        { role: 'admin' },
        { grant: 'editWork', where: workWrite.replace('%RANK%', '20') },
      ],
    },
  },
  {
    extends: 'WorkItem',
    fields: [
      { field: 'estimate', nullable: true, type: 'Number' },
      { enum: 'TicketSeverity', field: 'severity', type: 'Enum' },
      { default: [], field: 'scores', items: { type: 'Number' }, type: 'Array' },
      { cardinality: 'Many', field: 'reviews', inverse: 'ticket', target: 'Review', type: 'Inverse' },
    ],
    name: 'Ticket',
  },
  {
    extends: 'WorkItem',
    fields: [{ field: 'targetDate', type: 'Date' }],
    name: 'Milestone',
  },
  {
    constraints: [
      {
        description: 'A closed document must be approved.',
        name: 'closedDocumentApproved',
        type: Constraint.Validation,
        where: "status != 'Closed' $or approved = true",
      },
      {
        description: 'The current revision owner must match the document owner.',
        name: 'documentRevisionOwner',
        type: Constraint.Validation,
        where: 'currentRevision = null $or currentRevision.owner = owner',
      },
    ],
    extends: 'WorkItem',
    fields: [
      { field: 'estimate', nullable: true, type: 'Number' },
      { default: false, field: 'approved', type: 'Boolean' },
      { field: 'profile', inverse: 'documents', nullable: true, target: 'Profile', type: 'Entity' },
      { field: 'currentRevision', nullable: true, target: 'Revision', type: 'Entity' },
      { field: 'backupAttachment', nullable: true, target: 'ImageAttachment', type: 'Entity' },
      { cardinality: 'Many', field: 'reviews', inverse: 'document', target: 'Review', type: 'Inverse' },
      { cardinality: 'Many', field: 'revisions', inverse: 'document', target: 'Revision', type: 'Inverse' },
      { cardinality: 'Many', field: 'sections', inverse: 'document', target: 'Section', type: 'Inverse' },
    ],
    name: 'Document',
  },
  {
    extends: 'Document',
    fields: [
      { field: 'version', type: 'String' },
      { default: true, field: 'technical', type: 'Boolean' },
    ],
    name: 'Specification',
  },
  {
    extends: 'Document',
    fields: [{ field: 'audience', type: 'String' }],
    name: 'Guide',
  },
  {
    constraints: [{
      description: 'Exactly one review target must be present.',
      name: 'reviewOneTarget',
      type: Constraint.Validation,
      where: '(ticket = null $and document != null) $or (ticket != null $and document = null)',
    }],
    fields: [
      { field: 'reviewer', target: 'User', type: 'Entity' },
      { field: 'ticket', inverse: 'reviews', nullable: true, target: 'Ticket', type: 'Entity' },
      { field: 'document', inverse: 'reviews', nullable: true, target: 'Document', type: 'Entity' },
      { enum: 'ReviewOutcome', field: 'outcome', type: 'Enum' },
      { field: 'comment', type: 'String' },
      { field: 'rating', maximum: 10, minimum: 0, type: 'Number' },
    ],
    name: 'Review',
    security: {
      [Action.Create]: [{ role: 'admin' }, { where: '(ticket.owner = $me) $or (document.owner = $me)' }],
      [Action.Delete]: [{ role: 'admin' }, { where: '(ticket.owner = $me) $or (document.owner = $me)' }],
      [Action.Read]: [{ role: 'admin' }, { where: '(ticket.owner = $me) $or (document.owner = $me)' }],
      [Action.Update]: [{ role: 'admin' }, { where: '(ticket.owner = $me) $or (document.owner = $me)' }],
    },
  },
  {
    fields: [
      { field: 'document', inverse: 'revisions', nullable: true, target: 'Document', type: 'Entity' },
      { field: 'owner', nullable: true, target: 'User', type: 'Entity' },
      { field: 'version', type: 'String' },
      { field: 'content', type: 'String' },
    ],
    name: 'Revision',
    security: {
      [Action.Create]: [{ role: 'admin' }, { where: 'document.owner = $me' }],
      [Action.Delete]: [{ role: 'admin' }, { where: 'document.owner = $me' }],
      [Action.Read]: [{ role: 'admin' }, { where: 'owner = $me $or document.owner = $me' }],
      [Action.Update]: [{ role: 'admin' }, { where: 'document.owner = $me' }],
    },
  },
  {
    fields: [
      { field: 'document', inverse: 'sections', target: 'Document', type: 'Entity' },
      { field: 'backupDocument', nullable: true, target: 'Document', type: 'Entity' },
      { field: 'heading', type: 'String' },
      { field: 'position', type: 'Number' },
      { cardinality: 'Many', field: 'attachments', inverse: 'section', target: 'Attachment', type: 'Inverse' },
      { field: 'labels', target: 'Label', type: 'Collection', via: 'SectionLabel[section = @].label' },
    ],
    name: 'Section',
    security: {
      [Action.Create]: [{ role: 'admin' }, { where: 'document.owner = $me' }],
      [Action.Delete]: [{ role: 'admin' }, { where: 'document.owner = $me' }],
      [Action.Read]: [{ role: 'admin' }, { where: 'document.owner = $me' }],
      [Action.Update]: [{ role: 'admin' }, { where: 'document.owner = $me' }],
    },
  },
  {
    constraints: [{
      description: 'An attached section document owner must match the attachment owner.',
      name: 'attachmentSectionOwner',
      type: Constraint.Validation,
      where: 'section = null $or section.document.owner = owner',
    }],
    fields: [
      { field: 'owner', target: 'User', type: 'Entity' },
      { field: 'section', inverse: 'attachments', nullable: true, target: 'Section', type: 'Entity' },
      { field: 'filename', type: 'String' },
      { field: 'size', minimum: 0, type: 'Number' },
      { default: true, field: 'visible', type: 'Boolean' },
      { cardinality: 'Many', field: 'annotations', inverse: 'attachment', target: 'Annotation', type: 'Inverse' },
    ],
    name: 'Attachment',
    security: {
      [Action.Create]: [{ role: 'admin' }, { where: 'owner = $me' }],
      [Action.Delete]: [{ role: 'admin' }, { where: 'owner = $me' }],
      [Action.Read]: [{ role: 'admin' }, { where: 'visible = true $or owner = $me' }],
      [Action.Update]: [{ role: 'admin' }, { where: 'owner = $me' }],
    },
  },
  {
    extends: 'Attachment',
    fields: [
      { field: 'width', minimum: 1, type: 'Number' },
      { field: 'height', minimum: 1, type: 'Number' },
      { field: 'url', type: 'String' },
    ],
    name: 'ImageAttachment',
  },
  {
    extends: 'Attachment',
    fields: [
      { field: 'mediaType', type: 'String' },
      { field: 'checksum', type: 'String' },
    ],
    name: 'FileAttachment',
  },
  {
    constraints: [{
      description: 'An attached annotation must share its attachment owner.',
      name: 'annotationAttachmentOwner',
      type: Constraint.Validation,
      where: 'attachment = null $or attachment.owner = owner',
    }],
    fields: [
      { field: 'attachment', inverse: 'annotations', nullable: true, target: 'Attachment', type: 'Entity' },
      { field: 'owner', target: 'User', type: 'Entity' },
      { field: 'content', type: 'String' },
    ],
    name: 'Annotation',
    security: {
      [Action.Create]: [{ role: 'admin' }, { where: 'attachment = null $or attachment.owner = $me' }],
      [Action.Delete]: [{ role: 'admin' }, { where: 'attachment = null $or attachment.owner = $me' }],
      [Action.Read]: [{ role: 'admin' }, { where: 'attachment = null $or attachment.owner = $me' }],
      [Action.Update]: [{ role: 'admin' }, { where: 'attachment = null $or attachment.owner = $me' }],
    },
  },
  {
    fields: [
      { field: 'code', type: 'String', unique: true },
      { field: 'color', nullable: true, type: 'String' },
      { default: 0, field: 'sortOrder', type: 'Number' },
    ],
    name: 'Label',
    security: publicActions,
  },
  {
    fields: [
      { enum: 'AnnouncementAudience', field: 'audience', type: 'Enum' },
      { field: 'project', nullable: true, target: 'Project', type: 'Entity' },
      { field: 'message', type: 'String' },
    ],
    name: 'Announcement',
    security: {
      [Action.Create]: { role: 'admin' },
      [Action.Delete]: { role: 'admin' },
      [Action.Read]: [
        { where: "audience = 'Public'" },
        { where: "audience = 'Guest' $and $me = null" },
        { where: "audience = 'Member' $and $me != null" },
        {
          where: "audience = 'Project' $and project.workspace.members $contains (id = $me) " +
            "$and project.items $contains (status = 'Open')",
        },
      ],
      [Action.Update]: { role: 'admin' },
    },
  },
  {
    fields: [
      { field: 'id', format: 'Snowflake' },
      { field: 'workspace', target: 'Workspace', type: 'Entity' },
      { field: 'accountNumber', type: 'String', unique: true },
      { default: 0, field: 'balance', type: 'Number' },
    ],
    name: 'BillingAccount',
    security: {
      [Action.Create]: [{ role: 'admin' }, { where: 'workspace.owner = $me' }],
      [Action.Delete]: [{ role: 'admin' }, { where: 'workspace.owner = $me' }],
      [Action.Read]: [{ role: 'admin' }, { where: 'workspace.owner = $me' }],
      [Action.Update]: [{ role: 'admin' }, { where: 'workspace.owner = $me' }],
    },
  },
  {
    extends: 'BillingAccount',
    fields: [
      { field: 'plan', type: 'String' },
      { field: 'renewalDate', type: 'Date' },
    ],
    name: 'SubscriptionAccount',
  },
]

const relationships = [
  {
    between: [
      { field: 'workspace', target: 'Workspace' },
      { field: 'user', target: 'User' },
    ],
    fields: [{ enum: 'WorkspaceRole', field: 'role', type: 'Enum' }],
    name: 'WorkspaceMembership',
    security: {
      [Action.Create]: [{ role: 'admin' }, { where: membershipManagement }],
      [Action.Delete]: [{ role: 'admin' }, { where: membershipManagement }],
      [Action.Read]: [{ role: 'admin' }, { where: membershipManagement }],
      [Action.Update]: [{ role: 'admin' }, { where: membershipManagement }],
    },
  },
  {
    between: [
      { field: 'project', target: 'Project' },
      { field: 'attachment', target: 'Attachment' },
      { field: 'label', target: 'Label' },
    ],
    fields: [
      { field: 'quantity', maximum: 100, minimum: 1, type: 'Number' },
      { field: 'position', minimum: 0, type: 'Number' },
      { enum: 'AttachmentRole', field: 'role', type: 'Enum' },
      { field: 'note', nullable: true, type: 'String' },
    ],
    name: 'ProjectAttachment',
    security: {
      [Action.Create]: [
        { role: 'admin' },
        {
          grant: 'editWork',
          where:
            'project.workspace.memberships $contains (user.id = $me $and ' +
            "(role = 'Owner' $or role = 'Manager' $or role = 'Editor'))",
        },
      ],
      [Action.Delete]: [
        { role: 'admin' },
        {
          grant: 'editWork',
          where:
            'project.workspace.memberships $contains (user.id = $me $and ' +
            "(role = 'Owner' $or role = 'Manager' $or role = 'Editor')) " +
            "$and role != 'Locked'",
        },
      ],
      [Action.Read]: [{ role: 'admin' }, { where: 'project.workspace.members $contains (id = $me)' }],
      [Action.Update]: [
        { role: 'admin' },
        {
          grant: 'editWork',
          where:
            'project.workspace.memberships $contains (user.id = $me $and ' +
            "(role = 'Owner' $or role = 'Manager' $or role = 'Editor'))",
        },
      ],
    },
  },
  {
    between: [
      { field: 'follower', target: 'User' },
      { field: 'followed', target: 'User' },
    ],
    fields: [],
    name: 'UserFollow',
    security: {
      [Action.Create]: [{ role: 'admin' }, { where: 'follower = $me' }],
      [Action.Delete]: [{ role: 'admin' }, { where: 'follower = $me' }],
      [Action.Read]: Security.Public,
      [Action.Update]: [{ role: 'admin' }, { where: 'follower = $me' }],
    },
  },
  {
    between: [
      { field: 'project', target: 'Project' },
      { field: 'label', target: 'Label' },
    ],
    fields: [
      { field: 'note', nullable: true, type: 'String' },
      { field: 'metadata', nullable: true, type: 'JSON' },
    ],
    name: 'ProjectFlag',
    security: {
      [Action.Delete]: { where: nullableJsonAccess },
      [Action.Read]: { where: nullableJsonAccess },
      [Action.Update]: { where: nullableJsonAccess },
    },
  },
  {
    between: [
      { field: 'section', target: 'Section' },
      { field: 'label', target: 'Label' },
    ],
    fields: [{ field: 'position', minimum: 0, type: 'Number' }],
    name: 'SectionLabel',
    security: {
      [Action.Create]: { role: 'admin' },
      [Action.Delete]: { role: 'admin' },
      [Action.Read]: [
        { role: 'admin' },
        {
          where: 'section.document.project.workspace.members $contains (id = $me) $or ' +
            'section.backupDocument.project.workspace.members $contains (id = $me)',
        },
      ],
      [Action.Update]: { role: 'admin' },
    },
  },
]

const enums = {
  AnnouncementAudience: { Guest: 'Guest.', Member: 'Member.', Project: 'Project.', Public: 'Public.' },
  AttachmentRole: { Editable: 'Editable attachment.', Locked: 'Locked attachment.' },
  ReviewOutcome: { Approved: 'Approved.', Pending: 'Pending.', Rejected: 'Rejected.' },
  TicketSeverity: { High: 'High.', Low: 'Low.', Medium: 'Medium.' },
  WorkStatus: { Archived: 'Archived.', Closed: 'Closed.', InProgress: 'In progress.', Open: 'Open.' },
  WorkspaceRole: { Editor: 'Editor.', Manager: 'Manager.', Owner: 'Owner.', Viewer: 'Viewer.' },
}

export const referenceGraph = new Graph({
  entities: JSON.stringify({ entities, enums }),
  grants: {
    createWork: { description: 'Create work items.' },
    editWork: { description: 'Edit work items.' },
  },
  relationships: relationships as never,
  roles: {
    creator: { grants: ['createWork'], name: 'Creator' },
    editor: { grants: ['editWork'], name: 'Editor' },
  },
  schema: FIXTURE_SCHEMA,
  security: {
    ExternalIdentity: { [Action.Manage]: { role: 'admin' } },
    Role: { [Action.Manage]: { role: 'admin' } },
    UserRole: { [Action.Manage]: { role: 'admin' } },
  },
})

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

export { referenceGraph as fixtureGraph }
export default referenceGraph
