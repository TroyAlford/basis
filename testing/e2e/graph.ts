import { Action, Constraint, Graph, Operator, Security } from 'basis/server'

export const noteDefinition = {
  fields: [
    { field: 'id', format: 'UUID' },
    { field: 'title', type: 'String' },
    { field: 'active', type: 'Boolean' },
    { field: 'score', type: 'Number' },
    { field: 'dueOn', type: 'Date' },
    { field: 'publishedAt', type: 'Timestamp' },
  ],
  name: 'Note',
}

/** The Account entity fixture used by ordinary database tests. */
export const accountDefinition = {
  fields: [
    { field: 'id', format: 'Snowflake' },
    { field: 'label', type: 'String' },
  ],
  name: 'Account',
}

/** The NumberRow entity fixture used by ordinary database tests. */
export const numberRowDefinition = {
  fields: [
    { field: 'id', format: 'UUID' },
    { field: 'value', type: 'Number' },
  ],
  name: 'NumberRow',
}

/** The nullable QueryRow entity fixture used by predicate tests. */
export const queryRowDefinition = {
  fields: [
    { field: 'id', format: 'UUID' },
    { field: 'active', type: 'Boolean' },
    { field: 'externalId', type: 'Number' },
    { field: 'rank', type: 'Number' },
    { field: 'score', type: 'Number' },
    { field: 'title', type: 'String' },
  ],
  name: 'QueryRow',
}

/** The User entity used by reference-field query tests. */
export const userDefinition = {
  fields: [
    { field: 'id', format: 'UUID' },
    { field: 'label', type: 'String' },
  ],
  name: 'User',
}

/** The Article entity used by reference-field query tests. */
export const articleDefinition = {
  fields: [
    { field: 'id', format: 'UUID' },
    { field: 'title', type: 'String' },
    { field: 'owner', target: 'User', type: 'Entity' },
  ],
  name: 'Article',
}

/** Restricted role used by fixture graph policies. */
export const FIXTURE_APP_ROLE = 'basis_app'
/** Single schema owned by the one fixture graph. */
export const FIXTURE_SCHEMA = 'basis_fixture_v2'

/** Deterministic identities and rows seeded into the one fixture graph. */
export const fixtureRows = {
  account: '1001',
  alice: '00000000-0000-4000-8000-000000000101',
  anonymousNote: '00000000-0000-4000-8000-000000000102',
  article: '00000000-0000-4000-8000-000000000125',
  auditActorA: '00000000-0000-4000-8000-000000000201',
  auditActorB: '00000000-0000-4000-8000-000000000202',
  auditActorC: '00000000-0000-4000-8000-000000000203',
  auditIdentity: '00000000-0000-4000-8000-000000000204',
  batchBadgeA: '00000000-0000-4000-8000-000000000131',
  batchBadgeB: '00000000-0000-4000-8000-000000000132',
  batchGroup: '00000000-0000-4000-8000-000000000128',
  batchMemberA: '00000000-0000-4000-8000-000000000129',
  batchMemberB: '00000000-0000-4000-8000-000000000130',
  bob: '00000000-0000-4000-8000-000000000103',
  editorWorkspace: '00000000-0000-4000-8000-000000000126',
  guardedWorkspace: '00000000-0000-4000-8000-000000000113',
  hiddenWorkspace: '00000000-0000-4000-8000-000000000112',
  invalidChildDocument: '00000000-0000-4000-8000-000000000114',
  invalidParentDocument: '00000000-0000-4000-8000-000000000115',
  linkedNote: '00000000-0000-4000-8000-000000000104',
  memberNote: '00000000-0000-4000-8000-000000000105',
  note: '00000000-0000-4000-8000-000000000122',
  numberRow: '00000000-0000-4000-8000-000000000123',
  openTask: '00000000-0000-4000-8000-000000000106',
  orphanDocument: '00000000-0000-4000-8000-000000000116',
  orphanRevision: '00000000-0000-4000-8000-000000000117',
  otherTask: '00000000-0000-4000-8000-000000000107',
  ownedGroupA: '00000000-0000-4000-8000-000000000133',
  ownedGroupB: '00000000-0000-4000-8000-000000000134',
  ownedMemberA: '00000000-0000-4000-8000-000000000135',
  ownedMemberB: '00000000-0000-4000-8000-000000000136',
  ownerA: '00000000-0000-4000-8000-000000000118',
  ownerB: '00000000-0000-4000-8000-000000000119',
  project: '00000000-0000-4000-8000-000000000108',
  queryRow: '00000000-0000-4000-8000-000000000124',
  revisionA: '00000000-0000-4000-8000-000000000120',
  secondProject: '00000000-0000-4000-8000-000000000109',
  thirdProject: '00000000-0000-4000-8000-000000000110',
  validDocument: '00000000-0000-4000-8000-000000000121',
  viewerWorkspace: '00000000-0000-4000-8000-000000000127',
  visibleWorkspace: '00000000-0000-4000-8000-000000000111',
} as const

/** Explicit public access for validation fixture entities. */
const publicActions = {
  [Action.Create]: Security.Public,
  [Action.Delete]: Security.Public,
  [Action.Read]: Security.Public,
  [Action.Update]: Security.Public,
} as const

/**
 * The one canonical fixture graph.
 *
 * One seeded fixture installs this model once; graph tests reserve a transaction
 * and run as the restricted app role.
 */
export const fixtureGraph = new Graph({
  entities: JSON.stringify({
    entities: [
      noteDefinition,
      accountDefinition,
      numberRowDefinition,
      queryRowDefinition,
      {
        constraints: [{
          description: 'Blocked identities cannot be deactivated.',
          name: 'activeBlocked',
          type: Constraint.Validation,
          where: "deletedAt = null or label != 'Blocked'",
        }],
        fields: [
          { field: 'id', format: 'UUID' },
          { field: 'label', type: 'String' },
          { field: 'email', type: 'String' },
        ],
        name: 'User',
        security: {
          [Action.Delete]: Security.Public,
          [Action.Read]: Security.Public,
        },
      },
      {
        extends: 'User',
        fields: [],
        name: 'MemberUser',
      },
      {
        fields: [
          { field: 'id', format: 'UUID' },
          { field: 'title', type: 'String' },
          { field: 'owner', target: 'User', type: 'Entity' },
        ],
        name: 'Article',
      },
      {
        fields: [
          { field: 'id', format: 'UUID' },
          { field: 'label', type: 'String' },
          { field: 'email', type: 'String' },
          { field: 'favorite', target: 'Entity', type: 'Entity' },
          { field: 'manager', target: 'User', type: 'Entity' },
          { field: 'permissions', type: 'String' },
        ],
        name: 'SystemUser',
      },
      {
        fields: [
          { field: 'id', format: 'UUID' },
          { field: 'label', type: 'String' },
          { field: 'email', type: 'String' },
          { field: 'company', type: 'String' },
        ],
        name: 'Client',
      },
      {
        fields: [
          { field: 'id', format: 'UUID' },
          { field: 'label', type: 'String' },
          { field: 'email', type: 'String' },
        ],
        name: 'MtiUser',
      },
      {
        extends: 'MtiUser',
        fields: [
          { field: 'favorite', target: 'Entity', type: 'Entity' },
          { field: 'manager', target: 'MtiUser', type: 'Entity' },
          { field: 'permissions', type: 'String' },
        ],
        name: 'MtiSystemUser',
      },
      {
        extends: 'MtiUser',
        fields: [{ field: 'company', type: 'String' }],
        name: 'MtiClient',
      },
      {
        fields: [
          { field: 'id', format: 'Snowflake' },
          { field: 'title', type: 'String' },
        ],
        name: 'Book',
      },
      {
        extends: 'Book',
        fields: [{ field: 'genre', type: 'String' }],
        name: 'Novel',
      },
      {
        fields: [
          { field: 'id', format: 'UUID' },
          { field: 'car', target: 'CycleCar', type: 'Entity' },
        ],
        name: 'CycleUser',
      },
      {
        fields: [
          { field: 'id', format: 'UUID' },
          { field: 'user', target: 'CycleUser', type: 'Entity' },
        ],
        name: 'CycleCar',
      },
      {
        fields: [
          { field: 'id', format: 'UUID' },
          { field: 'parent', target: 'TreeNode', type: 'Entity' },
        ],
        name: 'TreeNode',
      },
      {
        fields: [{ field: 'title', type: 'String' }],
        name: 'AnonymousNote',
        security: { [Action.Read]: { where: '$me = null' } },
      },
      {
        fields: [{ field: 'title', type: 'String' }],
        name: 'MemberNote',
        security: { [Action.Read]: { where: '$me != null' } },
      },
      {
        fields: [
          { field: 'title', type: 'String' },
          { field: 'workspace', inverse: 'projects', target: 'Workspace', type: 'Entity' },
          {
            cardinality: 'Many',
            field: 'tasks',
            inverse: 'project',
            target: 'Task',
            type: 'Inverse',
          },
        ],
        name: 'Project',
        security: { [Action.Read]: Security.Public },
      },
      {
        fields: [
          { field: 'title', type: 'String' },
          { field: 'project', inverse: 'tasks', target: 'Project', type: 'Entity' },
        ],
        name: 'Task',
        security: { [Action.Read]: { where: 'project.workspace.members $contains (id = $me)' } },
      },
      {
        fields: [
          { field: 'title', type: 'String' },
          {
            cardinality: 'Many',
            field: 'projects',
            inverse: 'workspace',
            target: 'Project',
            type: 'Inverse',
          },
        ],
        name: 'Workspace',
        security: {
          [Action.Read]: {
            where: "$me != null $and projects $contains (title = 'visible' AND tasks $contains (title = 'open'))",
          },
        },
      },
      {
        fields: [{ field: 'label', type: 'String' }],
        name: 'Owner',
        security: publicActions,
      },
      {
        fields: [{ field: 'owner', nullable: true, target: 'Owner', type: 'Entity' }],
        name: 'Revision',
        security: publicActions,
      },
      {
        constraints: [{
          description: 'A record must remain ok.',
          name: 'recordStatus',
          type: Constraint.Validation,
          where: "status = 'ok'",
        }],
        fields: [
          { field: 'title', type: 'String' },
          { field: 'status', type: 'String' },
        ],
        name: 'Record',
        security: publicActions,
      },
      {
        constraints: [{
          description: 'A document must stay flagged.',
          name: 'documentFlag',
          type: Constraint.Validation,
          where: 'flag = true',
        }, {
          description: 'An optional revision belongs to the document owner.',
          name: 'consistentRevisionOwner',
          type: Constraint.Validation,
          where: 'revision = null OR owner = revision.owner',
        }],
        extends: 'Record',
        fields: [
          { field: 'flag', type: 'Boolean' },
          { field: 'note', type: 'String' },
          { field: 'owner', target: 'Owner', type: 'Entity' },
          { field: 'revision', nullable: true, target: 'Revision', type: 'Entity' },
        ],
        name: 'Document',
      },
      {
        fields: [
          { field: 'document', nullable: true, target: 'Document', type: 'Entity' },
          { field: 'title', type: 'String' },
        ],
        name: 'Section',
        security: publicActions,
      },
      {
        constraints: [{
          description: 'A section document belongs to the asset owner.',
          name: 'consistentSectionOwner',
          type: Constraint.Validation,
          where: 'section = null OR section.document.owner = owner',
        }],
        fields: [
          { field: 'owner', target: 'Owner', type: 'Entity' },
          { field: 'section', nullable: true, target: 'Section', type: 'Entity' },
        ],
        name: 'Asset',
        security: publicActions,
      },
      {
        constraints: [{
          description: 'An optional asset belongs to the piece owner.',
          name: 'consistentAssetOwner',
          type: Constraint.Validation,
          where: 'asset = null OR asset.owner = owner',
        }],
        fields: [
          { field: 'asset', nullable: true, target: 'Asset', type: 'Entity' },
          { field: 'owner', target: 'Owner', type: 'Entity' },
        ],
        name: 'Piece',
        security: publicActions,
      },
      {
        fields: [
          { field: 'title', type: 'String' },
          { field: 'workspace', target: 'Workspace', type: 'Entity' },
        ],
        name: 'Resource',
        security: {
          [Action.Create]: [{
            where: "workspace.members $contains (id = $me $and workspaceMembership.role = 'Owner')",
          }, {
            where: "workspace.members $contains (id = $me $and workspaceMembership.role = 'Editor')",
          }],
          [Action.Read]: Security.Public,
        },
      },
      {
        fields: [{ field: 'scores', items: { type: 'Number' }, type: 'Array' }],
        name: 'ArrayResource',
        security: {
          [Action.Create]: { where: 'scores $contains (@ >= 2)' },
          [Action.Read]: Security.Public,
        },
      },
      {
        fields: [
          { field: 'title', type: 'String' },
          { field: 'workspace', target: 'Workspace', type: 'Entity' },
        ],
        name: 'CreateRoot',
        security: {
          [Action.Create]: [{
            where: "workspace.members $contains (id = $me $and workspaceMembership.role = 'Owner')",
          }, {
            where: "workspace.members $contains (id = $me $and workspaceMembership.role = 'Editor')",
          }],
          [Action.Read]: Security.Public,
        },
      },
      {
        extends: 'CreateRoot',
        fields: [],
        name: 'CreateLeaf',
      },
      {
        extends: 'CreateRoot',
        fields: [],
        name: 'CreateSibling',
      },
      {
        constraints: [{
          description: 'A guarded workspace must remain flagged.',
          name: 'guardedFlag',
          type: Constraint.Validation,
          where: 'flag = true',
        }],
        fields: [
          { field: 'flag', type: 'Boolean' },
          { field: 'title', type: 'String' },
        ],
        name: 'GuardedWorkspace',
        security: {
          [Action.Create]: { where: '$me != null' },
          [Action.Delete]: { where: '$me = null' },
          [Action.Read]: { where: '$me != null $and members $contains (id = $me)' },
          [Action.Update]: { where: '$me != null' },
        },
      },
      {
        fields: [
          { field: 'label', type: 'String' },
          { field: 'members', target: 'BatchMember', type: 'Collection', via: 'BatchGroupMember[group = @].member' },
          { field: 'entries', target: 'BatchGroupMember', type: 'Collection', via: 'BatchGroupMember[group = @]' },
        ],
        name: 'BatchGroup',
        security: publicActions,
      },
      {
        fields: [
          { field: 'label', type: 'String' },
          { field: 'badges', target: 'BatchBadge', type: 'Collection', via: 'BatchMemberBadge[member = @].badge' },
        ],
        name: 'BatchMember',
        security: publicActions,
      },
      {
        fields: [{ field: 'label', type: 'String' }],
        name: 'BatchBadge',
        security: publicActions,
      },
      {
        fields: [
          { field: 'owner', target: 'User', type: 'Entity' },
          { field: 'label', type: 'String' },
          {
            field: 'members',
            target: 'OwnedBatchMember',
            type: 'Collection',
            via: 'OwnedBatchMembership[group = @].member',
          },
        ],
        name: 'OwnedBatchGroup',
        security: { [Action.Read]: { where: 'owner = $me' } },
      },
      {
        fields: [
          { field: 'owner', target: 'User', type: 'Entity' },
          { field: 'label', type: 'String' },
        ],
        name: 'OwnedBatchMember',
        security: { [Action.Read]: { where: 'owner = $me' } },
      },
      {
        fields: [{ field: 'email', type: 'String', unique: true }],
        name: 'MutationPerson',
        security: publicActions,
      },
      {
        extends: 'MutationPerson',
        fields: [],
        name: 'MutationUser',
      },
      {
        extends: 'MutationPerson',
        fields: [{ field: 'department', type: 'String' }],
        name: 'MutationEmployee',
      },
      {
        fields: [
          { field: 'title', maxLength: 20, type: 'String' },
          { default: 0, field: 'score', maximum: 10, minimum: 0, type: 'Number' },
          { field: 'owner', nullable: false, target: 'MutationPerson', type: 'Entity' },
          { field: 'tags', items: { type: 'String' }, nullable: true, type: 'Array' },
          { field: 'payload', nullable: true, type: 'JSON' },
        ],
        name: 'MutationArticle',
        security: publicActions,
      },
      {
        fields: [
          { field: 'article', nullable: false, target: 'MutationArticle', type: 'Entity' },
          { field: 'body', type: 'String' },
        ],
        name: 'MutationComment',
        security: publicActions,
      },
      {
        fields: [
          { field: 'email', type: 'String' },
          { field: 'nickname', nullable: true, type: 'String' },
          { field: 'manager', nullable: true, target: 'CMUser', type: 'Entity' },
        ],
        name: 'CMUser',
        security: publicActions,
      },
      {
        fields: [
          { field: 'title', type: 'String' },
          { field: 'parent', nullable: true, target: 'CMParent', type: 'Entity' },
          {
            cardinality: 'Many',
            field: 'children',
            inverse: 'parent',
            target: 'CMChild',
            type: 'Inverse',
          },
        ],
        name: 'CMParent',
        security: publicActions,
      },
      {
        fields: [
          { field: 'title', type: 'String' },
          { field: 'parent', inverse: 'children', nullable: true, target: 'CMParent', type: 'Entity' },
        ],
        name: 'CMChild',
        security: publicActions,
      },
      {
        fields: [{ field: 'title', type: 'String' }],
        name: 'CMAsset',
        security: publicActions,
      },
      {
        extends: 'CMAsset',
        fields: [{ field: 'url', type: 'String' }],
        name: 'CMImageAsset',
      },
      {
        fields: [
          { field: 'title', type: 'String' },
          { field: 'memberships', target: 'CMMembership', type: 'Collection', via: 'CMMembership[project = @]' },
          {
            field: 'editableMemberships',
            target: 'CMMembership',
            type: 'Collection',
            via: "CMMembership[project = @ $and role != 'locked']",
          },
          {
            field: 'contributors',
            target: 'CMUser',
            type: 'Collection',
            via: 'CMMembership[project = @].user',
          },
          {
            field: 'assets',
            target: 'CMAsset',
            type: 'Collection',
            via: 'CMProjectAsset[project = @].asset',
          },
        ],
        name: 'CMProject',
        security: publicActions,
      },
      {
        fields: [
          { field: 'email', type: 'String' },
          { default: true, field: 'visible', type: 'Boolean' },
        ],
        name: 'CRUser',
        security: {
          ...publicActions,
          [Action.Read]: { where: 'visible = true' },
        },
      },
      {
        fields: [
          { field: 'title', type: 'String' },
          { field: 'memberships', target: 'CRMembership', type: 'Collection', via: 'CRMembership[project = @]' },
        ],
        name: 'CRProject',
        security: publicActions,
      },
      {
        fields: [
          { field: 'id', format: 'UUID' },
          { field: 'title', type: 'String' },
        ],
        name: 'AuditItem',
        security: publicActions,
      },
      {
        fields: [
          { field: 'id', format: 'UUID' },
          { field: 'title', type: 'String' },
        ],
        name: 'AuditBaseRecord',
        security: publicActions,
      },
      {
        extends: 'AuditBaseRecord',
        fields: [{ field: 'detail', type: 'String' }],
        name: 'AuditDetailedRecord',
      },
      {
        fields: [
          { field: 'label', type: 'String' },
          {
            field: 'following',
            target: 'TraversalPerson',
            type: 'Collection',
            via: 'TraversalFollow[follower = @].followed',
          },
          {
            field: 'followers',
            target: 'TraversalPerson',
            type: 'Collection',
            via: 'TraversalFollow[followed = @].follower',
          },
        ],
        name: 'TraversalPerson',
        security: publicActions,
      },
      {
        fields: [
          {
            field: 'items',
            target: 'FilterItem',
            type: 'Collection',
            via: 'FilterGroupItem[group = @].item',
          },
        ],
        name: 'FilterGroup',
        security: publicActions,
      },
      {
        fields: [
          { field: 'title', type: 'String' },
          { field: 'enabled', type: 'Boolean' },
        ],
        name: 'FilterItem',
        security: publicActions,
      },
      {
        fields: [{ field: 'email', type: 'String' }],
        name: 'RelationshipUser',
        security: publicActions,
      },
      {
        fields: [
          { field: 'owner', target: 'RelationshipUser', type: 'Entity' },
          {
            field: 'members',
            target: 'RelationshipUser',
            type: 'Collection',
            via: 'Membership[project = @].user',
          },
        ],
        name: 'RelationshipProject',
        security: {
          [Action.Create]: { where: 'owner = $me' },
          [Action.Delete]: { where: 'owner = $me' },
          [Action.Read]: [
            { where: 'owner = $me' },
            { where: 'members $contains (id = $me)' },
          ],
          [Action.Update]: { where: 'owner = $me' },
        },
      },
      {
        fields: [{ field: 'label', type: 'String' }],
        name: 'InverseUser',
        security: { [Action.Create]: Security.Public, [Action.Read]: Security.Public },
      },
      {
        fields: [
          { field: 'label', type: 'String' },
          { cardinality: 'One', field: 'profile', inverse: 'person', target: 'InverseProfile', type: 'Inverse' },
        ],
        name: 'InversePerson',
        security: { [Action.Create]: Security.Public, [Action.Read]: Security.Public },
      },
      {
        fields: [
          { field: 'label', type: 'String' },
          { field: 'owner', target: 'InverseUser', type: 'Entity' },
          { field: 'person', inverse: 'profile', target: 'InversePerson', type: 'Entity' },
          { cardinality: 'Many', field: 'items', inverse: 'profile', target: 'InverseItem', type: 'Inverse' },
        ],
        name: 'InverseProfile',
        security: {
          [Action.Create]: Security.Public,
          [Action.Read]: { where: 'owner = $me' },
        },
      },
      {
        fields: [
          { field: 'label', type: 'String' },
          { field: 'owner', target: 'InverseUser', type: 'Entity' },
          { field: 'profile', inverse: 'items', target: 'InverseProfile', type: 'Entity' },
        ],
        name: 'InverseItem',
        security: {
          [Action.Create]: Security.Public,
          [Action.Read]: { where: 'owner = $me' },
        },
      },
      {
        fields: [
          {
            field: 'groups',
            target: 'FilterContractGroup',
            type: 'Collection',
            via: 'FilterContractMembership[item = @].group',
          },
          {
            field: 'entries',
            target: 'FilterContractMembership',
            type: 'Collection',
            via: 'FilterContractMembership[item = @]',
          },
          {
            field: 'entriesCopy',
            target: 'FilterContractMembership',
            type: 'Collection',
            via: 'FilterContractMembership[item = @]',
          },
        ],
        name: 'FilterContractItem',
        security: { [Action.Read]: Security.Public },
      },
      {
        fields: [{ field: 'label', type: 'String' }],
        name: 'FilterContractGroup',
        security: { [Action.Read]: Security.Public },
      },
      {
        fields: [],
        name: 'ConcreteUser',
        security: { [Action.Read]: { where: 'id = $me' } },
      },
      {
        fields: [],
        name: 'ConcreteWorkspace',
        security: { [Action.Read]: Security.Public },
      },
      {
        fields: [
          { field: 'workspace', target: 'ConcreteWorkspace', type: 'Entity' },
          { field: 'backup', nullable: true, target: 'ConcreteArt', type: 'Entity' },
        ],
        name: 'ConcreteDocument',
        security: { [Action.Read]: Security.Public },
      },
      {
        fields: [{ field: 'owner', target: 'ConcreteUser', type: 'Entity' }],
        name: 'ConcreteArt',
        security: { [Action.Read]: { where: 'owner = $me' } },
      },
      {
        fields: [
          { field: 'id', format: 'UUID' },
          { field: 'code', type: 'String', unique: true },
        ],
        name: 'MigrationProbe',
        security: publicActions,
      },
    ],
    relationships: [
      {
        between: [
          { field: 'workspace', inverse: 'members', target: 'GuardedWorkspace' },
          { field: 'user', inverse: 'guardedWorkspaces', target: 'User' },
        ],
        fields: [],
        name: 'GuardedMembership',
        security: publicActions,
      },
      {
        between: [
          { field: 'note', inverse: 'links', target: 'MemberNote' },
          { field: 'related', inverse: 'relatedLinks', target: 'MemberNote' },
        ],
        fields: [],
        name: 'ActorLink',
        security: { [Action.Read]: { where: '$me != null' } },
      },
      {
        between: [
          { field: 'group', target: 'BatchGroup' },
          { field: 'member', target: 'BatchMember' },
        ],
        fields: [{ field: 'quantity', type: 'Number' }],
        name: 'BatchGroupMember',
        security: publicActions,
      },
      {
        between: [
          { field: 'member', target: 'BatchMember' },
          { field: 'badge', target: 'BatchBadge' },
        ],
        fields: [],
        name: 'BatchMemberBadge',
        security: publicActions,
      },
      {
        between: [
          { field: 'group', target: 'OwnedBatchGroup' },
          { field: 'member', target: 'OwnedBatchMember' },
        ],
        fields: [{ field: 'quantity', type: 'Number' }],
        name: 'OwnedBatchMembership',
        security: publicActions,
      },
      {
        between: [
          { field: 'project', inverse: 'members', target: 'CMProject' },
          { field: 'user', inverse: 'projects', target: 'CMUser' },
        ],
        constraints: [{
          description: 'A membership role cannot be forbidden.',
          name: 'allowedRole',
          type: Constraint.Validation,
          where: "role != 'forbidden'",
        }],
        fields: [{ default: 'member', field: 'role', type: 'String' }],
        name: 'CMMembership',
        security: publicActions,
      },
      {
        between: [
          { field: 'project', target: 'CMProject' },
          { field: 'asset', target: 'CMAsset' },
        ],
        fields: [],
        name: 'CMProjectAsset',
        security: publicActions,
      },
      {
        between: [
          { field: 'project', inverse: 'members', target: 'CRProject' },
          { field: 'user', inverse: 'projects', target: 'CRUser' },
        ],
        fields: [{ default: 'member', field: 'role', type: 'String' }],
        name: 'CRMembership',
        security: {
          [Action.Create]: { role: 'editor' },
          [Action.Delete]: [
            { role: 'admin' },
            {
              role: 'editor',
              where: {
                field: 'role',
                operator: Operator.Comparison.Equal,
                value: 'removable',
              },
            },
          ],
          [Action.Read]: Security.Public,
          [Action.Update]: { role: 'editor' },
        },
      },
      {
        between: [
          { field: 'user', target: 'User' },
          { field: 'item', target: 'AuditItem' },
        ],
        fields: [{ field: 'role', type: 'String' }],
        name: 'AuditMembership',
        security: publicActions,
      },
      {
        between: [
          { field: 'follower', target: 'TraversalPerson' },
          { field: 'followed', target: 'TraversalPerson' },
        ],
        fields: [],
        name: 'TraversalFollow',
        security: publicActions,
      },
      {
        between: [
          { field: 'group', target: 'FilterGroup' },
          { field: 'item', target: 'FilterItem' },
        ],
        fields: [{ field: 'quantity', type: 'Number' }],
        name: 'FilterGroupItem',
        security: publicActions,
      },
      {
        between: [
          { field: 'project', target: 'RelationshipProject' },
          { field: 'user', target: 'RelationshipUser' },
        ],
        fields: [{ field: 'role', type: 'String' }],
        name: 'Membership',
        security: {
          [Action.Create]: [
            { where: 'project.owner = $me' },
            { where: "project.members $contains (id = $me $and membership.role = 'admin')" },
          ],
          [Action.Delete]: [
            { where: 'project.owner = $me' },
            { where: "project.members $contains (id = $me $and membership.role = 'admin')" },
          ],
          [Action.Read]: [
            { where: 'project.owner = $me' },
            { where: "project.members $contains (id = $me $and membership.role = 'admin')" },
          ],
          [Action.Update]: [
            { where: 'project.owner = $me' },
            { where: "project.members $contains (id = $me $and membership.role = 'admin')" },
          ],
        },
      },
      {
        between: [
          { field: 'item', target: 'FilterContractItem' },
          { field: 'group', target: 'FilterContractGroup' },
        ],
        fields: [{ field: 'quantity', type: 'Number' }],
        name: 'FilterContractMembership',
        security: {
          [Action.Create]: Security.Public,
          [Action.Read]: Security.Public,
        },
      },
      {
        between: [
          { field: 'workspace', inverse: 'members', target: 'Workspace' },
          { field: 'user', inverse: 'workspaces', target: 'User' },
        ],
        fields: [{ field: 'role', type: 'String' }],
        name: 'WorkspaceMembership',
        security: { [Action.Read]: { role: 'admin' } },
      },
    ],
  }),
  roles: {
    admin: { name: 'Admin' },
    editor: { name: 'Editor' },
  },
  schema: FIXTURE_SCHEMA,
})

/** The one canonical fixture model. */
export const sharedEntities = fixtureGraph.definitions

export default fixtureGraph
