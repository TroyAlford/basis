import type { SQL as BunSQL } from 'bun'
import { quoteIdentifier } from '../../libraries/server/source/Database'
import { ADMIN_ROLE_ID } from '../../libraries/server/source/Graph'
import { preparedE2E } from '../../libraries/testing/e2eEnvironment'
import { fixtureRows } from './graph'

/**
 * Seed the deterministic fixture rows into the Basis fixture schema.
 * @param sql - Fixture owner transaction scoped to the fixture schema.
 */
async function seedFixtureRows(sql: BunSQL): Promise<void> {
  const row = fixtureRows
  await sql`
    INSERT INTO "Entity" ("id", "name", "entity")
    VALUES
      (${row.alice}, 'Alice', 'MemberUser'),
      (${row.bob}, 'Bob', 'MemberUser'),
      (${row.memberNote}, 'Member note', 'MemberNote'),
      (${row.linkedNote}, 'Linked note', 'MemberNote'),
      (${row.anonymousNote}, 'Anonymous note', 'AnonymousNote'),
      (${row.visibleWorkspace}, 'Visible workspace', 'Workspace'),
      (${row.editorWorkspace}, 'Editor workspace', 'Workspace'),
      (${row.viewerWorkspace}, 'Viewer workspace', 'Workspace'),
      (${row.hiddenWorkspace}, 'Hidden workspace', 'Workspace'),
      (${row.project}, 'Project', 'Project'),
      (${row.secondProject}, 'Second project', 'Project'),
      (${row.thirdProject}, 'Third project', 'Project'),
      (${row.openTask}, 'Open task', 'Task'),
      (${row.otherTask}, 'Other task', 'Task'),
      (${row.note}, 'Fixture note', 'Note'),
      (${row.account}, 'Fixture account', 'Account'),
      (${row.numberRow}, 'Fixture number row', 'NumberRow'),
      (${row.queryRow}, 'Fixture query row', 'QueryRow'),
      (${row.article}, 'Fixture article', 'Article')
  `
  await sql`
    INSERT INTO "User" ("id", "label", "email")
    VALUES
      (${row.alice}, 'Alice', 'alice@example.com'),
      (${row.bob}, 'Bob', 'bob@example.com')
  `
  await sql`
    INSERT INTO "MemberUser" ("id")
    VALUES (${row.alice}), (${row.bob})
  `
  await sql`
    INSERT INTO "Note" ("id", "title", "active", "score", "dueOn", "publishedAt")
    VALUES (${row.note}, 'Fixture note', TRUE, 3, '2030-01-01', '2020-01-01T00:00:00Z')
  `
  await sql`
    INSERT INTO "Account" ("id", "label")
    VALUES (${row.account}, 'Fixture account')
  `
  await sql`
    INSERT INTO "NumberRow" ("id", "value")
    VALUES (${row.numberRow}, 7)
  `
  await sql`
    INSERT INTO "QueryRow" ("id", "active", "externalId", "rank", "score", "title")
    VALUES (${row.queryRow}, TRUE, 1, 2, 3, 'Fixture query row')
  `
  await sql`
    INSERT INTO "Article" ("id", "title", "owner.id")
    VALUES (${row.article}, 'Fixture article', ${row.alice})
  `
  await sql`
    INSERT INTO "MemberNote" ("id", "title")
    VALUES (${row.memberNote}, 'Member note'), (${row.linkedNote}, 'Linked note')
  `
  await sql`
    INSERT INTO "AnonymousNote" ("id", "title")
    VALUES (${row.anonymousNote}, 'Anonymous note')
  `
  await sql`
    INSERT INTO "ActorLink" ("note.id", "related.id")
    VALUES (${row.memberNote}, ${row.linkedNote})
  `
  await sql`
    INSERT INTO "Workspace" ("id", "title")
    VALUES
      (${row.visibleWorkspace}, 'Visible workspace'),
      (${row.hiddenWorkspace}, 'Hidden workspace'),
      (${row.editorWorkspace}, 'Editor workspace'),
      (${row.viewerWorkspace}, 'Viewer workspace')
  `
  await sql`
    INSERT INTO "Project" ("id", "title", "workspace.id")
    VALUES
      (${row.project}, 'visible', ${row.visibleWorkspace}),
      (${row.secondProject}, 'visible', ${row.hiddenWorkspace}),
      (${row.thirdProject}, 'other', ${row.hiddenWorkspace})
  `
  await sql`
    INSERT INTO "Task" ("id", "title", "project.id")
    VALUES
      (${row.openTask}, 'open', ${row.project}),
      (${row.otherTask}, 'open', ${row.thirdProject})
  `
  await sql`
    INSERT INTO "WorkspaceMembership" ("workspace.id", "user.id", "role")
    VALUES
      (${row.visibleWorkspace}, ${row.alice}, 'Owner'),
      (${row.editorWorkspace}, ${row.alice}, 'Editor'),
      (${row.viewerWorkspace}, ${row.alice}, 'Viewer')
  `
  await sql`
    INSERT INTO "Entity" ("id", "name", "entity")
    VALUES
      (${row.ownerA}, 'Owner A', 'Owner'),
      (${row.ownerB}, 'Owner B', 'Owner'),
      (${row.revisionA}, 'Revision A', 'Revision'),
      (${row.orphanRevision}, 'Orphan revision', 'Revision'),
      (${row.validDocument}, 'Valid document', 'Document'),
      (${row.invalidChildDocument}, 'Invalid child document', 'Document'),
      (${row.invalidParentDocument}, 'Invalid parent document', 'Document'),
      (${row.orphanDocument}, 'Orphan document', 'Document'),
      (${row.guardedWorkspace}, 'Guarded workspace', 'GuardedWorkspace')
  `
  await sql`
    INSERT INTO "Entity" ("id", "name", "entity")
    VALUES
      (${row.batchGroup}, 'Batch group', 'BatchGroup'),
      (${row.batchMemberA}, 'Member A', 'BatchMember'),
      (${row.batchMemberB}, 'Member B', 'BatchMember'),
      (${row.batchBadgeA}, 'Badge A', 'BatchBadge'),
      (${row.batchBadgeB}, 'Badge B', 'BatchBadge'),
      (${row.ownedGroupA}, 'Owned group A', 'OwnedBatchGroup'),
      (${row.ownedGroupB}, 'Owned group B', 'OwnedBatchGroup'),
      (${row.ownedMemberA}, 'Owned member A', 'OwnedBatchMember'),
      (${row.ownedMemberB}, 'Owned member B', 'OwnedBatchMember')
  `
  await sql`
    INSERT INTO "BatchGroup" ("id", "label")
    VALUES (${row.batchGroup}, 'Batch group')
  `
  await sql`
    INSERT INTO "BatchMember" ("id", "label")
    VALUES (${row.batchMemberA}, 'Member A'), (${row.batchMemberB}, 'Member B')
  `
  await sql`
    INSERT INTO "BatchBadge" ("id", "label")
    VALUES (${row.batchBadgeA}, 'Badge A'), (${row.batchBadgeB}, 'Badge B')
  `
  await sql`
    INSERT INTO "OwnedBatchGroup" ("id", "label", "owner.id")
    VALUES
      (${row.ownedGroupA}, 'Owned group A', ${row.alice}),
      (${row.ownedGroupB}, 'Owned group B', ${row.bob})
  `
  await sql`
    INSERT INTO "OwnedBatchMember" ("id", "label", "owner.id")
    VALUES
      (${row.ownedMemberA}, 'Owned member A', ${row.alice}),
      (${row.ownedMemberB}, 'Owned member B', ${row.bob})
  `
  await sql`
    INSERT INTO "BatchGroupMember" ("group.id", "member.id", "quantity")
    VALUES (${row.batchGroup}, ${row.batchMemberA}, 1), (${row.batchGroup}, ${row.batchMemberB}, 2)
  `
  await sql`
    INSERT INTO "BatchMemberBadge" ("member.id", "badge.id")
    VALUES (${row.batchMemberA}, ${row.batchBadgeA}), (${row.batchMemberB}, ${row.batchBadgeB})
  `
  await sql`
    INSERT INTO "OwnedBatchMembership" ("group.id", "member.id", "quantity")
    VALUES
      (${row.ownedGroupA}, ${row.ownedMemberA}, 1),
      (${row.ownedGroupA}, ${row.ownedMemberB}, 2),
      (${row.ownedGroupB}, ${row.ownedMemberB}, 3)
  `
  await sql`
    INSERT INTO "Owner" ("id", "label")
    VALUES (${row.ownerA}, 'A'), (${row.ownerB}, 'B')
  `
  await sql`
    INSERT INTO "Revision" ("id", "owner.id")
    VALUES (${row.revisionA}, ${row.ownerA}), (${row.orphanRevision}, ${null})
  `
  await sql`
    INSERT INTO "Record" ("id", "title", "status")
    VALUES
      (${row.validDocument}, 'Valid', 'ok'),
      (${row.invalidChildDocument}, 'Invalid child', 'ok'),
      (${row.invalidParentDocument}, 'Invalid parent', 'bad'),
      (${row.orphanDocument}, 'Orphan', 'ok')
  `
  await sql`
    INSERT INTO "Document" ("id", "flag", "note", "owner.id", "revision.id")
    VALUES
      (${row.validDocument}, TRUE, 'note', ${row.ownerA}, ${row.revisionA}),
      (${row.invalidChildDocument}, FALSE, 'note', ${row.ownerA}, ${row.revisionA}),
      (${row.invalidParentDocument}, TRUE, 'note', ${row.ownerA}, ${row.revisionA}),
      (${row.orphanDocument}, TRUE, 'note', ${row.ownerA}, ${row.orphanRevision})
  `
  await sql`
    INSERT INTO "GuardedWorkspace" ("id", "flag", "title")
    VALUES (${row.guardedWorkspace}, TRUE, 'Guarded workspace')
  `
  await sql`
    INSERT INTO "GuardedMembership" ("workspace.id", "user.id")
    VALUES (${row.guardedWorkspace}, ${row.alice})
  `
  await sql`
    INSERT INTO "Entity" ("id", "name", "entity")
    VALUES
      (${row.auditActorA}, 'Actor A', 'MemberUser'),
      (${row.auditActorB}, 'Actor B', 'MemberUser'),
      (${row.auditActorC}, 'Actor C', 'MemberUser'),
      (${row.auditIdentity}, 'test:actor-a', 'ExternalIdentity')
  `
  await sql`
    INSERT INTO "User" ("id", "label", "email")
    VALUES
      (${row.auditActorA}, 'Actor A', 'actor-a@example.com'),
      (${row.auditActorB}, 'Actor B', 'actor-b@example.com'),
      (${row.auditActorC}, 'Actor C', 'actor-c@example.com')
  `
  await sql`
    INSERT INTO "MemberUser" ("id")
    VALUES (${row.auditActorA}), (${row.auditActorB}), (${row.auditActorC})
  `
  await sql`
    INSERT INTO "UserRole" ("user.id", "role.id")
    VALUES (${row.auditActorC}, ${ADMIN_ROLE_ID})
  `
  await sql`
    INSERT INTO "ExternalIdentity" ("id", "provider", "subject", "revoked", "user.id")
    VALUES (${row.auditIdentity}, 'test', 'actor-a', FALSE, ${row.auditActorA})
  `
}

const environment = preparedE2E()
await environment.database.asOwner(async owner => {
  await owner.tx(async sql => {
    await sql.unsafe(
      `set local search_path to ${quoteIdentifier(environment.graph.schema)}, public, basis, pg_temp`,
    ).simple()
    await seedFixtureRows(sql)
  })
})
