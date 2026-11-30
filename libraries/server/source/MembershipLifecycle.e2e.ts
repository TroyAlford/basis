import { expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import type { DatabaseContext } from '../testing/DatabaseFixture'
import { withDatabase } from '../testing/DatabaseFixture'
import { Constraint } from './EntityDefinitions'
import { Action, Graph, Security } from './Graph'
import { Operator } from './Operator'

const publicActions = {
  [Action.Create]: Security.Public,
  [Action.Delete]: Security.Public,
  [Action.Read]: Security.Public,
  [Action.Update]: Security.Public,
} as const

const ownerRule = {
  where: 'members $contains (id = $me $and groupMembership.role = \'owner\')',
} as const
const relationshipOwnerRule = {
  where: 'group.members $contains (id = $me $and groupMembership.role = \'owner\')',
} as const

const graph = new Graph({
  entities: [
    {
      fields: [{ field: 'email', type: 'String' }],
      name: 'User',
      security: publicActions,
    },
    {
      constraints: [{
        description: 'A Group must retain at least one owner.',
        name: 'groupOwnerRequired',
        type: Constraint.Validation,
        where: 'owners $contains (name != \'\')',
      }],
      fields: [
        { default: 1, field: 'revision', type: 'Number' },
        { field: 'createdBy', target: 'User', type: 'Entity' },
        {
          field: 'members',
          target: 'User',
          type: 'Collection',
          via: 'GroupMembership[group = @].user',
        },
        {
          field: 'owners',
          target: 'User',
          type: 'Collection',
          via: 'GroupMembership[group = @ $and role = \'owner\'].user',
        },
      ],
      name: 'Group',
      security: {
        [Action.Create]: { where: 'createdBy = $me' },
        [Action.Delete]: ownerRule,
        [Action.Read]: Security.Public,
        [Action.Update]: ownerRule,
      },
    },
  ],
  relationships: [{
    between: [
      { field: 'group', onDelete: 'Cascade', target: 'Group' },
      { field: 'user', target: 'User' },
    ],
    fields: [{ field: 'role', type: 'String' }],
    name: 'GroupMembership',
    security: {
      [Action.Create]: [
        {
          where: 'group.createdBy = $me $and group.$inserted = true ' +
            '$and user.id = $me $and role = \'owner\'',
        },
        relationshipOwnerRule,
      ],
      [Action.Delete]: relationshipOwnerRule,
      [Action.Read]: Security.Public,
      [Action.Update]: relationshipOwnerRule,
    },
  }],
})
interface GroupRow {
  readonly id: string,
  readonly members: {
    readonly $matched: number,
    readonly $total: number,
    readonly items: readonly { readonly role: string, readonly user: string }[],
  },
}

/**
 * Seed the test users.
 * @param owner - Owner database context.
 * @param ids - User identities.
 * @returns A promise that settles after the seed.
 */
async function seedUsers(
  owner: DatabaseContext,
  ids: readonly string[],
): Promise<void> {
  await owner.create('User', ids.map((id, index) => ({
    email: `user-${index}@example.com`,
    id,
    name: `User ${index}`,
  })))
}

test('creates an aggregate and its initial owner membership in one transaction', async () => {
  const actor = randomUUID()
  const groupId = randomUUID()
  await withDatabase('membership-bootstrap', actor, async database => {
    await database.tx(async sql => {
      await sql.create('Group', { createdBy: actor, id: groupId, name: 'Bootstrap' })
      await sql.create('GroupMembership', { group: groupId, role: 'owner', user: actor })
    })
    const [group] = await database.query<GroupRow>('Group', {
      fields: ['id', 'members.id', 'members.role'],
      where: { id: groupId },
    })
    expect(group?.members.items).toMatchObject([{ id: actor, role: 'owner' }])
  }, {
    graph,
    setup: owner => seedUsers(owner, [actor]),
  })
})

test('rejects an aggregate without an owner', async () => {
  const actor = randomUUID()
  await withDatabase('membership-owner-required', actor, async database => {
    await expect(database.tx(async sql => {
      await sql.create('Group', { createdBy: actor, id: randomUUID(), name: 'Ownerless' })
    })).rejects.toThrow('groupOwnerRequired')
  }, {
    graph,
    setup: owner => seedUsers(owner, [actor]),
  })
})

test('does not bootstrap ownership of an existing aggregate or for an unrelated user', async () => {
  const creator = randomUUID()
  const owner = randomUUID()
  const groupId = randomUUID()
  await withDatabase('membership-existing-bootstrap', creator, async database => {
    await expect(database.tx(async sql => {
      await sql.unsafe(
        'INSERT INTO "GroupMembership" ("group.id", "user.id", "role") VALUES ($1, $2, \'owner\')',
        [groupId, creator],
      )
    })).rejects.toThrow()
    await expect(database.tx(async sql => {
      await sql.create('GroupMembership', { group: groupId, role: 'owner', user: creator })
    })).rejects.toThrow(/authoriz|constraint|row-level security/u)

    await expect(database.tx(async sql => {
      await sql.create('GroupMembership', { group: groupId, role: 'owner', user: owner })
    })).rejects.toThrow(/authoriz|constraint|row-level security/u)
  }, {
    graph,
    setup: async ownerContext => {
      await seedUsers(ownerContext, [creator, owner])
      await ownerContext.tx(async sql => {
        await sql.create('Group', {
          createdBy: creator,
          id: groupId,
          name: 'Existing',
          revision: 1,
        })
        await sql.create('GroupMembership', {
          group: groupId,
          role: 'owner',
          user: owner,
        })
      })
      // Model a separate committed transaction for the existing aggregate.
      await ownerContext.sql`
        DELETE FROM basis.provenance WHERE "id" = ${groupId}
      `
    },
  })
})

test('cannot assign initial ownership to an unrelated user', async () => {
  const creator = randomUUID()
  const other = randomUUID()
  const groupId = randomUUID()
  await withDatabase('membership-unrelated-bootstrap', creator, async database => {
    await expect(database.tx(async sql => {
      await sql.create('Group', { createdBy: creator, id: groupId, name: 'Unrelated' })
      await sql.create('GroupMembership', { group: groupId, role: 'owner', user: other })
    })).rejects.toThrow()
    expect(await database.query('Group', { fields: ['id'], where: { id: groupId } })).toEqual([])
  }, {
    graph,
    setup: owner => seedUsers(owner, [creator, other]),
  })
})

test('removing or demoting the last owner fails and preserves the population', async () => {
  const actor = randomUUID()
  const groupId = randomUUID()
  await withDatabase('membership-last-owner', actor, async database => {
    await database.tx(async sql => {
      await sql.create('Group', { createdBy: actor, id: groupId, name: 'Last owner' })
      await sql.create('GroupMembership', { group: groupId, role: 'owner', user: actor })
    })

    await expect(database.tx(async sql => {
      await sql.delete('GroupMembership', { group: groupId })
    })).rejects.toThrow(/authoriz|groupOwnerRequired/u)
    await expect(database.tx(async sql => {
      await sql.edit('GroupMembership', { group: groupId }, { role: 'viewer' })
    })).rejects.toThrow(/authoriz|groupOwnerRequired/u)

    const [group] = await database.query<GroupRow>('Group', {
      fields: ['id', 'members.id', 'members.role'],
      where: { id: groupId },
    })
    expect(group?.members.items).toMatchObject([{ id: actor, role: 'owner' }])
  }, {
    graph,
    setup: owner => seedUsers(owner, [actor]),
  })
})

test('cascades an authorized parent delete while preserving referenced users and other groups', async () => {
  const actor = randomUUID()
  const viewer = randomUUID()
  const groupId = randomUUID()
  const otherGroup = randomUUID()
  await withDatabase('membership-cascade', actor, async database => {
    await database.tx(async sql => {
      await sql.create('Group', { createdBy: actor, id: groupId, name: 'Delete me' })
      await sql.create('GroupMembership', { group: groupId, role: 'owner', user: actor })
    })
    await database.tx(async sql => {
      await sql.create('GroupMembership', { group: groupId, role: 'viewer', user: viewer })
      await sql.create('Group', { createdBy: actor, id: otherGroup, name: 'Keep me' })
      await sql.create('GroupMembership', { group: otherGroup, role: 'owner', user: actor })
    })

    expect(await database.delete('Group', {
      filters: [
        { field: 'id', operator: Operator.Comparison.Equal, value: groupId },
        { field: 'revision', operator: Operator.Comparison.Equal, value: 1 },
      ],
      operator: Operator.Logical.And,
    })).toEqual({ deleted: 1 })
    expect(await database.query('Group', { fields: ['id'], where: { id: groupId } })).toEqual([])
    expect(await database.query('Group', { fields: ['id'], where: { id: otherGroup } })).toEqual([{ id: otherGroup }])
    expect(await database.query('User', { fields: ['id'], where: { id: viewer } })).toEqual([{ id: viewer }])
    expect(await database.sql<{ count: number }[]>`
      SELECT COUNT(*)::INT AS count
      FROM "GroupMembership"
      WHERE "group.id" = ${groupId}
    `).toEqual([{ count: 0 }])
  }, {
    graph,
    setup: owner => seedUsers(owner, [actor, viewer]),
  })
})

test('an unauthorized parent delete removes neither parent nor dependents', async () => {
  const owner = randomUUID()
  const viewer = randomUUID()
  const groupId = randomUUID()
  await withDatabase('membership-unauthorized-delete', viewer, async database => {
    expect(await database.delete('Group', {
      filters: [
        { field: 'id', operator: Operator.Comparison.Equal, value: groupId },
        { field: 'revision', operator: Operator.Comparison.Equal, value: 1 },
      ],
      operator: Operator.Logical.And,
    })).toEqual({ deleted: 0 })
    expect(await database.query('Group', { fields: ['id'], where: { id: groupId } })).toEqual([{ id: groupId }])
    expect(await database.sql<{ count: number }[]>`
      SELECT COUNT(*)::INT AS count
      FROM "GroupMembership"
      WHERE "group.id" = ${groupId}
    `).toEqual([{ count: 2 }])
  }, {
    graph,
    setup: async ownerContext => {
      await seedUsers(ownerContext, [owner, viewer])
      await ownerContext.tx(async sql => {
        await sql.create('Group', {
          createdBy: owner,
          id: groupId,
          name: 'Protected',
          revision: 1,
        })
        await sql.create('GroupMembership', [
          { group: groupId, role: 'owner', user: owner },
          { group: groupId, role: 'viewer', user: viewer },
        ])
      })
    },
  })
})

test('keeps restrictive foreign-key deletion as the default', async () => {
  const owner = randomUUID()
  const groupId = randomUUID()
  await withDatabase('membership-restrictive-user-delete', owner, async database => {
    await database.tx(async sql => {
      await sql.create('Group', { createdBy: owner, id: groupId, name: 'Restrictive' })
      await sql.create('GroupMembership', { group: groupId, role: 'owner', user: owner })
    })

    await expect(database.tx(async sql => {
      await sql.delete('User', { id: owner })
    })).rejects.toThrow()
    expect(await database.query('User', { fields: ['id'], where: { id: owner } })).toEqual([{ id: owner }])
  }, {
    graph,
    setup: ownerContext => seedUsers(ownerContext, [owner]),
  })
})
