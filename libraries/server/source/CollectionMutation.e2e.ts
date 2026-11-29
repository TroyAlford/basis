import { describe, expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { withDatabase } from '../testing/DatabaseFixture'
import type { QueryOptions } from './Database'
import { queryEntity, transactionClient } from './Database'
import { Constraint } from './EntityDefinitions'
import { Action, Graph, Security } from './Graph'
import type { CollectionMutationTarget, MutationRecord } from './Mutation'
import { MutationError } from './Mutation'
import { Operator } from './Operator'

type NavigableRecord = MutationRecord & Readonly<Record<
  'children' | 'contributors' | 'members' | 'memberships',
  CollectionMutationTarget
>> & {
  edit(changes: Readonly<Record<string, unknown>>): Promise<{
    readonly edited: number,
    readonly record?: MutationRecord,
  }>,
}

const publicActions = {
  [Action.Create]: Security.Public,
  [Action.Delete]: Security.Public,
  [Action.Read]: Security.Public,
  [Action.Update]: Security.Public,
} as const

const graph = new Graph({
  entities: [
    { fields: [{ field: 'email', type: 'String' }], name: 'User', security: publicActions },
    {
      fields: [
        { field: 'title', type: 'String' },
        {
          cardinality: 'Many',
          field: 'children',
          inverse: 'parent',
          target: 'Child',
          type: 'Inverse',
        },
      ],
      name: 'Parent',
      security: publicActions,
    },
    {
      fields: [
        { field: 'title', type: 'String' },
        { field: 'parent', inverse: 'children', nullable: true, target: 'Parent', type: 'Entity' },
      ],
      name: 'Child',
      security: publicActions,
    },
    {
      fields: [
        { field: 'title', type: 'String' },
        {
          field: 'memberships',
          target: 'Membership',
          type: 'Collection',
          via: 'Membership[project = @]',
        },
        {
          field: 'contributors',
          target: 'User',
          type: 'Collection',
          via: 'Membership[project = @].user',
        },
      ],
      name: 'Project',
      security: publicActions,
    },
  ],
  relationships: [{
    between: [
      { field: 'project', inverse: 'members', target: 'Project' },
      { field: 'user', inverse: 'projects', target: 'User' },
    ],
    constraints: [{
      description: 'A membership role cannot be forbidden.',
      name: 'allowedRole',
      type: Constraint.Validation,
      where: "role != 'forbidden'",
    }],
    fields: [{ default: 'member', field: 'role', type: 'String' }],
    name: 'Membership',
    security: publicActions,
  }],
})

const restrictedGraph = new Graph({
  entities: [
    { fields: [{ field: 'email', type: 'String' }], name: 'User', security: publicActions },
    {
      fields: [
        { field: 'title', type: 'String' },
        {
          field: 'memberships',
          target: 'Membership',
          type: 'Collection',
          via: 'Membership[project = @]',
        },
      ],
      name: 'Project',
      security: publicActions,
    },
  ],
  relationships: [{
    between: [
      { field: 'project', inverse: 'members', target: 'Project' },
      { field: 'user', inverse: 'projects', target: 'User' },
    ],
    fields: [{ default: 'member', field: 'role', type: 'String' }],
    name: 'Membership',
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
  }],
  roles: {
    admin: { name: 'Admin' },
    editor: { name: 'Editor' },
  },
})

/** One collection envelope. */
interface Envelope<T> {
  readonly $matched: number,
  readonly $total: number,
  readonly items: readonly T[],
}

/** One projected membership record. */
interface MembershipItem {
  readonly project: string,
  readonly role: string,
  readonly user: string,
}

/**
 * Require one record identity.
 * @param record - Hydrated mutation record.
 * @param record.id - Hydrated record identity.
 * @returns Its identity.
 */
function identify(record: { readonly id?: string }): string {
  if (!record.id) throw new Error('Mutation did not return an entity identity')
  return record.id
}

/**
 * Capture one mutation failure.
 * @param work - Work expected to fail.
 * @returns The captured error.
 */
async function failure(work: () => Promise<unknown>): Promise<MutationError> {
  try {
    await work()
  } catch (error) {
    if (error instanceof MutationError) return error
    throw error
  }
  throw new Error('Expected mutation to fail')
}

describe('Graph relationship and collection mutations', () => {
  test('supports named relationship create, edit, upsert, delete, and composite identity', async () => {
    await withDatabase('relationship-mutations', null, async database => {
      await database.tx(async sql => {
        const query = <T>(entity: string, options: QueryOptions) => (
          queryEntity<T>(transactionClient(sql), database.entities, entity, options)
        )
        const project = await sql.create('Project', { name: 'Project', title: 'Project' })
        const ada = await sql.create('User', { email: 'ada@example.com', name: 'Ada' })
        const grace = await sql.create('User', { email: 'grace@example.com', name: 'Grace' })
        const projectId = identify(project)
        const adaId = identify(ada)
        const graceId = identify(grace)

        const membership = await sql.create('Membership', {
          project: projectId,
          role: 'owner',
          user: adaId,
        })
        expect(membership).toMatchObject({ project: projectId, role: 'owner', user: adaId })
        expect(Object.hasOwn(membership, 'id')).toBe(false)
        expect(await (membership as NavigableRecord).edit({ role: 'admin' })).toMatchObject({
          edited: 1,
          record: { project: projectId, role: 'admin', user: adaId },
        })

        const duplicate = await failure(() => sql.create('Membership', {
          project: projectId,
          role: 'owner',
          user: adaId,
        }))
        expect(duplicate.code).toBe('constraint')

        expect(await sql.edit(
          'Membership',
          { user: adaId },
          { role: 'admin' },
        )).toMatchObject({
          edited: 1,
          record: { project: projectId, role: 'admin', user: adaId },
        })
        expect(await sql.delete('Membership', { user: graceId })).toEqual({ deleted: 0 })

        const created = await sql.upsert(
          'Membership',
          { user: graceId },
          { project, role: 'editor', user: grace },
        )
        expect(created).toMatchObject({
          created: 1,
          edited: 0,
          record: { project: projectId, role: 'editor', user: graceId },
        })
        expect(await sql.upsert(
          'Membership',
          { user: graceId },
          { role: 'viewer' },
        )).toMatchObject({
          created: 0,
          edited: 1,
          record: { project: projectId, role: 'viewer', user: graceId },
        })

        const projected = await query<{
          readonly memberships: Envelope<MembershipItem>,
        }>('Project', {
          fields: ['memberships.project', 'memberships.role', 'memberships.user'],
          where: { id: projectId },
        })
        expect(projected[0]?.memberships).toMatchObject({ $matched: 2, $total: 2 })
        expect(projected[0]?.memberships.items).toHaveLength(2)
        expect(projected[0]?.memberships.items).toEqual(expect.arrayContaining([
          { project: projectId, role: 'admin', user: adaId },
          { project: projectId, role: 'viewer', user: graceId },
        ]))

        expect(await sql.delete('Membership', { user: graceId })).toEqual({ deleted: 1 })
        expect(await query<{ readonly memberships: Envelope<MembershipItem> }>('Project', {
          fields: ['memberships.user'],
          where: { id: projectId },
        })).toMatchObject([{ memberships: { $matched: 1, $total: 1 } }])
      })
    }, { graph })
  })

  test('creates, associates, edits, removes, and clears reference-backed collections', async () => {
    await withDatabase('reference-collection-mutations', null, async database => {
      await database.tx(async sql => {
        const query = <T>(entity: string, options: QueryOptions) => (
          queryEntity<T>(transactionClient(sql), database.entities, entity, options)
        )
        const parent = await sql.create('Parent', { name: 'Parent', title: 'Parent' }) as NavigableRecord
        const other = await sql.create('Parent', { name: 'Other', title: 'Other' }) as NavigableRecord
        const parentId = identify(parent)

        const created = await parent.children.add({ name: 'First', title: 'First' })
        expect(created).toMatchObject({
          $matched: 1,
          $total: 1,
          items: [{ entity: 'Child', name: 'First', parent: { id: parentId }, title: 'First' }],
        })
        const firstId = identify(created.items[0] as { readonly id?: string })

        const existing = await sql.create('Child', { name: 'Second', title: 'Second' })
        const existingId = identify(existing)
        expect(await parent.children.add(existing)).toMatchObject({
          $matched: 1,
          $total: 2,
          items: [{ id: existingId, parent: { id: parentId } }],
        })

        const variadic = await parent.children.add(
          { name: 'Third', title: 'Third' },
          { name: 'Fourth', title: 'Fourth' },
        )
        expect(variadic).toMatchObject({ $matched: 2, $total: 4 })
        expect(variadic.items).toHaveLength(2)

        const otherChild = await other.children.add({ name: 'Other child', title: 'Shared' })
        const otherChildId = identify(otherChild.items[0] as { readonly id?: string })
        expect(await parent.children.edit({ title: 'First' }, { title: 'Edited' }))
          .toMatchObject({
            $matched: 1,
            $total: 4,
            items: [{ id: firstId, title: 'Edited' }],
          })
        expect(await query<{ readonly title: string }>('Child', {
          fields: ['title'],
          where: { id: otherChildId },
        })).toEqual([{ title: 'Shared' }])

        const removed = await parent.children.remove({ id: existingId })
        expect(removed).toMatchObject({ $matched: 1, $total: 3 })
        expect(removed.items[0]).toMatchObject({ id: existingId, title: 'Second' })
        expect(await query('Child', { fields: ['id'], where: { id: existingId } }))
          .toEqual([{ id: existingId }])

        const cleared = await parent.children.clear()
        expect(cleared).toMatchObject({ $matched: 3, $total: 0 })
        expect(cleared.items).toHaveLength(3)
        expect(await query<{ readonly parent: unknown }>('Child', {
          fields: ['parent'],
          where: { id: firstId },
        })).toEqual([{ parent: null }])
        expect(await query('Child', { fields: ['id'], where: { id: otherChildId } }))
          .toEqual([{ id: otherChildId }])
      })
    }, { graph })
  })

  test('creates, associates, edits, removes, and clears relationship-backed collections', async () => {
    await withDatabase('relationship-collection-mutations', null, async database => {
      await database.tx(async sql => {
        const query = <T>(entity: string, options: QueryOptions) => (
          queryEntity<T>(transactionClient(sql), database.entities, entity, options)
        )
        const project = await sql.create('Project', { name: 'Project', title: 'Project' }) as NavigableRecord
        const projectId = identify(project)
        const ada = await sql.create('User', { email: 'ada@example.com', name: 'Ada' })
        const grace = await sql.create('User', { email: 'grace@example.com', name: 'Grace' })
        const linus = await sql.create('User', { email: 'linus@example.com', name: 'Linus' })
        const maya = await sql.create('User', { email: 'maya@example.com', name: 'Maya' })
        const adaId = identify(ada)
        const graceId = identify(grace)
        const linusId = identify(linus)
        const mayaId = identify(maya)

        const added = await project.members.add({ role: 'owner', user: adaId })
        expect(added).toMatchObject({
          $matched: 1,
          $total: 1,
          items: [{ project: projectId, role: 'owner', user: adaId }],
        })
        expect(await project.members.add(grace)).toMatchObject({
          $matched: 1,
          $total: 2,
          items: [{ project: projectId, role: 'member', user: graceId }],
        })
        expect(await project.members.add({ role: 'editor', user: linusId }))
          .toMatchObject({ $matched: 1, $total: 3 })

        expect(await project.members.edit({ user: graceId }, { role: 'viewer' }))
          .toMatchObject({
            $matched: 1,
            $total: 3,
            items: [{ project: projectId, role: 'viewer', user: graceId }],
          })

        const removed = await project.members.remove(linus)
        expect(removed).toMatchObject({
          $matched: 1,
          $total: 2,
          items: [{ project: projectId, role: 'editor', user: linusId }],
        })
        expect(await query('User', { fields: ['id'], where: { id: linusId } }))
          .toEqual([{ id: linusId }])

        const duplicate = await failure(() => project.members.add(
          { role: 'owner', user: adaId },
          { role: 'duplicate', user: adaId },
        ))
        expect(duplicate.code).toBe('constraint')
        expect(await query<{ readonly memberships: Envelope<MembershipItem> }>('Project', {
          fields: ['memberships.user'],
          where: { id: projectId },
        })).toMatchObject([{ memberships: { $matched: 2, $total: 2 } }])

        const explicit = await project.memberships.add({ role: 'contributor', user: linusId })
        expect(explicit).toMatchObject({
          $matched: 1,
          $total: 3,
          items: [{ project: projectId, role: 'contributor', user: linusId }],
        })
        expect(await project.contributors.add(maya)).toMatchObject({
          $matched: 1,
          $total: 4,
          items: [{ project: projectId, role: 'member', user: mayaId }],
        })
        expect(await project.memberships.edit({ user: linusId }, { role: 'reviewer' }))
          .toMatchObject({
            $matched: 1,
            $total: 4,
            items: [{ project: projectId, role: 'reviewer', user: linusId }],
          })
        expect(await project.memberships.remove(linus)).toMatchObject({
          $matched: 1,
          $total: 3,
          items: [{ project: projectId, role: 'reviewer', user: linusId }],
        })

        const cleared = await project.members.clear()
        expect(cleared.$total).toBe(0)
        expect(cleared.$matched).toBeGreaterThan(0)
        expect(await query('User', {
          fields: ['id'],
          limit: null,
          orderBy: 'email',
        })).toHaveLength(4)
        expect(await query<{ readonly memberships: Envelope<MembershipItem> }>('Project', {
          fields: ['memberships.user'],
          where: { id: projectId },
        })).toMatchObject([{ memberships: { $matched: 0, $total: 0 } }])
      })
    }, { graph })
  })

  test('applies relationship validation, invalid references, and transaction-bound targets', async () => {
    await withDatabase('collection-validation-lifecycle', null, async database => {
      let projectId = ''
      let adaId = ''
      await database.tx(async sql => {
        const query = <T>(entity: string, options: QueryOptions) => (
          queryEntity<T>(transactionClient(sql), database.entities, entity, options)
        )
        const project = await sql.create('Project', { name: 'Project', title: 'Project' })
        projectId = identify(project)
        const ada = await sql.create('User', { email: 'ada@example.com', name: 'Ada' })
        adaId = identify(ada)
        expect(await (project as NavigableRecord).edit({ title: 'Renamed' })).toMatchObject({
          edited: 1,
          record: { id: projectId, title: 'Renamed' },
        })
        expect(await query<{ readonly title: string }>('Project', {
          fields: ['title'],
          where: { id: projectId },
        })).toEqual([{ title: 'Renamed' }])
      })

      const invalidRole = await failure(() => database.create('Membership', {
        project: projectId,
        role: 'forbidden',
        user: adaId,
      }))
      expect(invalidRole.code).toBe('constraint')
      expect(invalidRole.message).toContain('allowedRole')

      const invalidReference = await failure(() => database.create('Membership', {
        project: projectId,
        role: 'member',
        user: '00000000-0000-4000-8000-000000000099',
      }))
      expect(invalidReference.code).toBe('constraint')
      expect(await database.query<{ readonly memberships: Envelope<MembershipItem> }>('Project', {
        fields: ['memberships.user'],
        where: { id: projectId },
      })).toMatchObject([{ memberships: { $matched: 0, $total: 0 } }])

      let leaked: MutationRecord | undefined
      await database.tx(async sql => {
        leaked = await sql.create('Parent', { name: 'Leaked', title: 'Leaked' })
      })
      if (!leaked) throw new Error('Parent was not created')
      const child = leaked as unknown as NavigableRecord
      await expect(child.children.add({ name: 'Late', title: 'Late' }))
        .rejects.toThrow(/after their transaction completed/u)
    }, { graph })
  })

  test('applies restricted-actor authorization and removes only the authorized population', async () => {
    const actor = randomUUID()
    const editor = restrictedGraph.role('editor')
    if (!editor) throw new Error('Editor role was not loaded')
    await withDatabase('collection-authorization', actor, async database => {
      await database.tx(async sql => {
        const query = <T>(entity: string, options: QueryOptions) => (
          queryEntity<T>(transactionClient(sql), database.entities, entity, options)
        )
        const project = await sql.create('Project', { name: 'Project', title: 'Project' }) as NavigableRecord
        const projectId = identify(project)
        const removableA = await sql.create('User', { email: 'a@example.com', name: 'A' })
        const fixed = await sql.create('User', { email: 'fixed@example.com', name: 'Fixed' })
        const removableB = await sql.create('User', { email: 'b@example.com', name: 'B' })
        await project.members.add(
          { role: 'removable', user: identify(removableA) },
          { role: 'fixed', user: identify(fixed) },
          { role: 'removable', user: identify(removableB) },
        )

        const cleared = await project.members.clear()
        expect(cleared).toMatchObject({ $matched: 2, $total: 1 })
        expect(cleared.items.map(item => item.role)).toEqual(['removable', 'removable'])
        expect(await query<{ readonly memberships: Envelope<MembershipItem> }>('Project', {
          fields: ['memberships.role'],
          where: { id: projectId },
        })).toMatchObject([{
          memberships: {
            $matched: 1,
            $total: 1,
            items: [{ role: 'fixed' }],
          },
        }])
      })
    }, {
      graph: restrictedGraph,
      setup: async owner => {
        await owner.sql`
          INSERT INTO "Entity" ("id", "name", "entity")
          VALUES (${actor}, 'Editor', 'User')
        `
        await owner.sql`
          INSERT INTO "User" ("id", "email")
          VALUES (${actor}, 'editor@example.com')
        `
        await owner.sql`
          INSERT INTO "UserRole" ("user.id", "role.id")
          VALUES (${actor}, ${editor.id})
        `
      },
    })
  })
})
