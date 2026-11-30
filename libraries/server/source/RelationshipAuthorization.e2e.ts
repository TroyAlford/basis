import { expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import type { DatabaseContext } from '../testing/DatabaseFixture'
import { withDatabase } from '../testing/DatabaseFixture'
import { Action, Graph, Security } from './Graph'

const publicActions = {
  [Action.Create]: Security.Public,
  [Action.Delete]: Security.Public,
  [Action.Read]: Security.Public,
  [Action.Update]: Security.Public,
} as const

const adminRule = {
  where: 'project.members $contains (' +
    'id = $me ' +
    "$and membership.role = 'admin' " +
    "$and memberships $contains (role = 'admin')" +
    ')',
} as const

const graph = new Graph({
  entities: [
    {
      fields: [
        { field: 'email', type: 'String' },
        {
          field: 'memberships',
          target: 'Membership',
          type: 'Collection',
          via: 'Membership[user = @]',
        },
      ],
      name: 'User',
      security: publicActions,
    },
    {
      fields: [
        { field: 'owner', target: 'User', type: 'Entity' },
        {
          field: 'members',
          target: 'User',
          type: 'Collection',
          via: 'Membership[project = @].user',
        },
      ],
      name: 'Project',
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
  ],
  relationships: [{
    between: [
      { field: 'project', target: 'Project' },
      { field: 'user', target: 'User' },
    ],
    fields: [{ field: 'role', type: 'String' }],
    name: 'Membership',
    security: {
      [Action.Create]: [
        { where: 'project.owner = $me' },
        adminRule,
      ],
      [Action.Delete]: [
        { where: 'project.owner = $me' },
        adminRule,
      ],
      [Action.Read]: [
        { where: 'project.owner = $me' },
        adminRule,
      ],
      [Action.Update]: [
        { where: 'project.owner = $me' },
        adminRule,
      ],
    },
  }],
})

interface ProjectRow {
  readonly id: string,
  readonly members: {
    readonly $matched: number,
    readonly $total: number,
    readonly items: readonly { readonly id: string }[],
  },
}

/**
 * Seed the project users and one project.
 * @param owner - Owner database context.
 * @param projectId - Project identity.
 * @param ownerId - Project owner.
 * @param userIds - Additional user identities.
 * @returns A promise that settles after the seed.
 */
async function seedProject(
  owner: DatabaseContext,
  projectId: string,
  ownerId: string,
  userIds: readonly string[],
): Promise<void> {
  await owner.create('User', [ownerId, ...userIds].map((id, index) => ({
    email: `relationship-${index}@example.com`,
    id,
    name: `Relationship User ${index}`,
  })))
  await owner.create('Project', {
    id: projectId,
    name: 'Relationship Project',
    owner: ownerId,
  })
}

test('authorized relationship creation succeeds through the owner predicate', async () => {
  const owner = randomUUID()
  const member = randomUUID()
  const nativeMember = randomUUID()
  const projectId = randomUUID()
  await withDatabase('relationship-owner-create', owner, async database => {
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
    const [project] = await database.query<ProjectRow>('Project', {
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
  }, {
    graph,
    setup: async ownerDatabase => seedProject(ownerDatabase, projectId, owner, [member, nativeMember]),
  })
})

test('a proposed membership cannot satisfy its own admin authorization predicate', async () => {
  const owner = randomUUID()
  const actor = randomUUID()
  const projectId = randomUUID()
  await withDatabase('relationship-self-authorization', actor, async database => {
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
  }, {
    graph,
    setup: async ownerDatabase => seedProject(ownerDatabase, projectId, owner, [actor]),
  })
})

test('an unauthorized relationship creation leaves no persisted change', async () => {
  const owner = randomUUID()
  const stranger = randomUUID()
  const projectId = randomUUID()
  const otherProjectId = randomUUID()
  await withDatabase('relationship-stranger-create', stranger, async database => {
    expect(await database.query('Project', {
      fields: ['id'],
      where: { id: projectId },
    })).toEqual([])
    expect(await database.query('Project', {
      fields: ['id'],
      where: { id: otherProjectId },
    })).toEqual([{ id: otherProjectId }])
    await expect(database.tx(async sql => {
      await sql.create('Membership', { project: projectId, role: 'viewer', user: stranger })
    })).rejects.toThrow(/authoriz|row-level security/u)
    await expect(database.tx(async sql => {
      await sql.unsafe(
        'INSERT INTO "Membership" ("project.id", "user.id", "role") VALUES ($1, $2, $3)',
        [projectId, stranger, 'viewer'],
      )
    })).rejects.toThrow(/authoriz|row-level security/u)
    expect(await database.asOwner(async ownerDatabase => (
      ownerDatabase.sql<{ count: number }[]>`
        SELECT COUNT(*)::INT AS count
        FROM "Membership"
        WHERE "project.id" = ${projectId}
      `
    ))).toEqual([{ count: 0 }])
  }, {
    graph,
    setup: async ownerDatabase => {
      await seedProject(ownerDatabase, projectId, owner, [stranger])
      await ownerDatabase.create('Project', {
        id: otherProjectId,
        name: 'Other Project',
        owner,
      })
      await ownerDatabase.create('Membership', {
        project: otherProjectId,
        role: 'admin',
        user: stranger,
      })
    },
  })
})

test('an existing delegated admin can create another membership', async () => {
  const owner = randomUUID()
  const admin = randomUUID()
  const member = randomUUID()
  const projectId = randomUUID()
  await withDatabase('relationship-admin-create', admin, async database => {
    expect(await database.create('Membership', {
      project: projectId,
      role: 'viewer',
      user: member,
    })).toMatchObject({ project: projectId, role: 'viewer', user: member })
    const [project] = await database.query<ProjectRow>('Project', {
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
  }, {
    graph,
    setup: async ownerDatabase => {
      await seedProject(ownerDatabase, projectId, owner, [admin, member])
      await ownerDatabase.create('Membership', {
        project: projectId,
        role: 'admin',
        user: admin,
      })
    },
  })
})
