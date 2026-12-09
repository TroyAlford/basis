import { expect } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { e2e } from '../../testing'
import { preparedE2E } from '../../testing/e2eEnvironment'

interface ProjectRow {
  readonly id: string,
  readonly members: {
    readonly $matched: number,
    readonly $total: number,
    readonly items: readonly { readonly id: string }[],
  },
}

/**
 * Seed relationship users and one project as trusted owner.
 * @param projectId - Project identity.
 * @param ownerId - Project owner.
 * @param userIds - Additional user identities.
 * @returns A promise that settles after the seed.
 */
async function seedProject(
  projectId: string,
  ownerId: string,
  userIds: readonly string[],
): Promise<void> {
  await preparedE2E().database.asOwner(async owner => {
    await owner.create('RelationshipUser', [ownerId, ...userIds].map((id, index) => ({
      email: `relationship-${index}@example.com`,
      id,
      name: `Relationship User ${index}`,
    })))
    await owner.create('RelationshipProject', {
      id: projectId,
      name: 'Relationship Project',
      owner: ownerId,
    })
  })
}

const relationshipOwnerActor = randomUUID()

e2e('authorized relationship creation succeeds through the owner predicate', async ({ database }) => {
  const owner = relationshipOwnerActor
  const member = randomUUID()
  const nativeMember = randomUUID()
  const projectId = randomUUID()
  await seedProject(projectId, owner, [member, nativeMember])

  expect(await database.create('Membership', {
    project: projectId,
    role: 'viewer',
    user: member,
  })).toMatchObject({ project: projectId, role: 'viewer', user: member })
  await database.tx(async sql => {
    await sql.unsafe(
      'INSERT INTO "Membership" ("project.id", "user.id", "role") VALUES ($1, $2, $3)',
      [projectId, nativeMember, 'viewer'],
    )
  })
  const [project] = await database.query<ProjectRow>('RelationshipProject', {
    fields: ['id', 'members.id'],
    where: { id: projectId },
  })
  expect(project?.members.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: member }),
    expect.objectContaining({ id: nativeMember }),
  ]))
  expect(await database.sql<{ count: number }[]>`
    SELECT COUNT(*)::INT AS count
    FROM "Membership"
    WHERE "project.id" = ${projectId}
  `).toEqual([{ count: 2 }])
}, { actor: relationshipOwnerActor })

const relationshipSelfActor = randomUUID()

e2e('a proposed membership cannot satisfy its own admin authorization predicate', async ({ database }) => {
  const owner = randomUUID()
  const actor = relationshipSelfActor
  const projectId = randomUUID()
  await seedProject(projectId, owner, [actor])

  await expect(database.tx(async sql => {
    await sql.create('Membership', { project: projectId, role: 'admin', user: actor })
  })).rejects.toThrow(/authoriz|row-level security/u)
  await expect(database.tx(async sql => {
    await sql.unsafe(
      'INSERT INTO "Membership" ("project.id", "user.id", "role") VALUES ($1, $2, $3)',
      [projectId, actor, 'admin'],
    )
  })).rejects.toThrow(/authoriz|row-level security/u)
  expect(await database.sql<{ count: number }[]>`
    SELECT COUNT(*)::INT AS count
    FROM "Membership"
    WHERE "project.id" = ${projectId}
  `).toEqual([{ count: 0 }])
}, { actor: relationshipSelfActor })

const relationshipStrangerActor = randomUUID()

e2e('an unauthorized relationship creation leaves no persisted change', async ({ database }) => {
  const owner = randomUUID()
  const stranger = relationshipStrangerActor
  const projectId = randomUUID()
  const otherProjectId = randomUUID()
  await seedProject(projectId, owner, [stranger])
  await preparedE2E().database.asOwner(async ownerDatabase => {
    await ownerDatabase.create('RelationshipProject', {
      id: otherProjectId,
      name: 'Other Project',
      owner,
    })
    await ownerDatabase.create('Membership', {
      project: otherProjectId,
      role: 'admin',
      user: stranger,
    })
  })

  expect(await database.query('RelationshipProject', {
    fields: ['id'],
    where: { id: projectId },
  })).toEqual([])
  expect(await database.query('RelationshipProject', {
    fields: ['id'],
    where: { id: otherProjectId },
  })).toEqual([{ id: otherProjectId }])
  await expect(database.tx(async sql => {
    await sql.create('Membership', {
      project: projectId,
      role: 'viewer',
      user: stranger,
    })
  })).rejects.toThrow(/authoriz|row-level security/u)
  await expect(database.tx(async sql => {
    await sql.unsafe(
      'INSERT INTO "Membership" ("project.id", "user.id", "role") VALUES ($1, $2, $3)',
      [projectId, stranger, 'viewer'],
    )
  })).rejects.toThrow(/authoriz|row-level security/u)
  expect(await preparedE2E().database.asOwner(async ownerDatabase => (
    ownerDatabase.sql<{ count: number }[]>`
      SELECT COUNT(*)::INT AS count
      FROM "Membership"
      WHERE "project.id" = ${projectId}
    `
  ))).toEqual([{ count: 0 }])
}, { actor: relationshipStrangerActor })

const relationshipAdminActor = randomUUID()

e2e('an existing delegated admin can create another membership', async ({ database }) => {
  const owner = randomUUID()
  const admin = relationshipAdminActor
  const member = randomUUID()
  const projectId = randomUUID()
  await seedProject(projectId, owner, [admin, member])
  await preparedE2E().database.asOwner(async ownerDatabase => {
    await ownerDatabase.create('Membership', {
      project: projectId,
      role: 'admin',
      user: admin,
    })
  })

  expect(await database.create('Membership', {
    project: projectId,
    role: 'viewer',
    user: member,
  })).toMatchObject({ project: projectId, role: 'viewer', user: member })
  const [project] = await database.query<ProjectRow>('RelationshipProject', {
    fields: ['id', 'members.id'],
    where: { id: projectId },
  })
  expect(project?.members.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: admin }),
    expect.objectContaining({ id: member }),
  ]))
  expect(await database.sql<{ count: number }[]>`
    SELECT COUNT(*)::INT AS count
    FROM "Membership"
    WHERE "project.id" = ${projectId}
  `).toEqual([{ count: 2 }])
}, { actor: relationshipAdminActor })
