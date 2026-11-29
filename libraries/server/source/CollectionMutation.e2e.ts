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

const publicActions = {
  [Action.Create]: Security.Public,
  [Action.Delete]: Security.Public,
  [Action.Read]: Security.Public,
  [Action.Update]: Security.Public,
} as const

const graph = new Graph({
  entities: [
    {
      fields: [
        { field: 'email', type: 'String' },
        { field: 'nickname', nullable: true, type: 'String' },
        { field: 'manager', nullable: true, target: 'User', type: 'Entity' },
      ],
      name: 'User',
      security: publicActions,
    },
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
      fields: [{ field: 'title', type: 'String' }],
      name: 'Asset',
      security: publicActions,
    },
    {
      extends: 'Asset',
      fields: [{ field: 'url', type: 'String' }],
      name: 'ImageAsset',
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
          field: 'editableMemberships',
          target: 'Membership',
          type: 'Collection',
          via: "Membership[project = @ $and role != 'locked']",
        },
        {
          field: 'contributors',
          target: 'User',
          type: 'Collection',
          via: 'Membership[project = @].user',
        },
        {
          field: 'assets',
          target: 'Asset',
          type: 'Collection',
          via: 'ProjectAsset[project = @].asset',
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
  }, {
    between: [
      { field: 'project', target: 'Project' },
      { field: 'asset', target: 'Asset' },
    ],
    fields: [],
    name: 'ProjectAsset',
    security: publicActions,
  }],
})

const inverseShadowGraph = new Graph({
  entities: [{
    fields: [
      { field: 'title', type: 'String' },
      { field: 'parent', nullable: true, target: 'Parent', type: 'Entity' },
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
  }, {
    fields: [
      { field: 'title', type: 'String' },
      { field: 'parent', inverse: 'children', nullable: true, target: 'Parent', type: 'Entity' },
    ],
    name: 'Child',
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

/*
 * This fixture defines its Graph dynamically, so generated consumer contracts
 * are not available at compile time. The generated no-assertion consumer path
 * is exercised by Codegen.test.ts; this local shape is runtime-test plumbing.
 */
type NavigableRecord = MutationRecord & Readonly<Record<
  'assets' | 'children' | 'contributors' | 'editableMemberships' | 'members' | 'memberships',
  CollectionMutationTarget
>>

const endpointReadGraph = new Graph({
  entities: [
    {
      fields: [
        { field: 'email', type: 'String' },
        { field: 'visible', type: 'Boolean' },
      ],
      name: 'User',
      security: {
        [Action.Read]: { where: 'visible = true' },
      },
    },
    {
      fields: [{ field: 'title', type: 'String' }],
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
    security: publicActions,
  }],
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
        const project = await sql.create('Project', { name: 'Project', title: 'Project' }) as NavigableRecord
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
        expect(await membership.edit({ role: 'admin' })).toMatchObject({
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

        const movedFrom = await sql.create('User', { email: 'from@example.com', name: 'From' })
        const movedTo = await sql.create('User', { email: 'to@example.com', name: 'To' })
        const moving = await sql.create('Membership', {
          project: projectId,
          role: 'member',
          user: movedFrom,
        })
        expect(await moving.edit({ user: movedTo })).toMatchObject({
          edited: 1,
          record: { project: projectId, role: 'member', user: movedTo.id },
        })
      })
    }, { graph })
  })

  test('uses one required-field and value-validation pipeline for entities and relationships', async () => {
    await withDatabase('shared-create-validation', null, async database => {
      const entityFailure = await failure(() => database.create('Project', { name: 'Missing title' }))
      expect(entityFailure).toMatchObject({ code: 'validation', path: '/values/title' })

      const project = await database.create('Project', { name: 'Project', title: 'Project' })
      const user = await database.create('User', { email: 'validation@example.com', name: 'Validation' })
      const projectId = identify(project)
      const userId = identify(user)
      const relationshipFailure = await failure(() => database.create('Membership', {
        project: projectId,
        role: 'member',
      }))
      expect(relationshipFailure).toMatchObject({ code: 'validation', path: '/values/user' })

      const identityFailure = await failure(() => database.create('Membership', {
        id: randomUUID(),
        project: projectId,
        role: 'member',
        user: userId,
      }))
      expect(identityFailure).toMatchObject({
        code: 'validation',
        path: '/values/id',
      })
      expect(identityFailure.message).toContain('not a relationship field')

      expect(await database.edit('Project', { id: randomUUID() }, { title: 'Missing' }))
        .toEqual({ edited: 0 })
      expect(await database.delete('Membership', { user: randomUUID() })).toEqual({ deleted: 0 })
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
        expect(cleared.items).toEqual(expect.arrayContaining([
          expect.objectContaining({ parent: expect.objectContaining({ id: parentId }) }),
        ]))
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
        await project.members.add({ role: 'restored', user: linusId })
        await expect(removed.items[0]?.edit({ role: 'hacked' }))
          .rejects.toThrow(/can no longer be mutated/u)
        expect(await query<{ readonly memberships: Envelope<MembershipItem> }>('Project', {
          fields: ['memberships.role', 'memberships.user'],
          where: { id: projectId },
        })).toMatchObject([{
          memberships: {
            items: expect.arrayContaining([
              expect.objectContaining({ role: 'restored', user: linusId }),
            ]),
          },
        }])
        await sql.delete('Membership', { user: linusId })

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

        const locked = await sql.create('Membership', {
          project: projectId,
          role: 'locked',
          user: linusId,
        })
        expect(await project.editableMemberships.remove(locked)).toMatchObject({
          $matched: 0,
          $total: 3,
        })
        expect(await query<{ readonly memberships: Envelope<MembershipItem> }>('Project', {
          fields: ['memberships{$limit:null}'],
          where: { id: projectId },
        })).toMatchObject([{
          memberships: {
            $matched: 4,
            $total: 4,
            items: expect.arrayContaining([
              expect.objectContaining({ role: 'locked', user: linusId }),
            ]),
          },
        }])
        expect(await project.editableMemberships.edit("role == 'viewer'", {
          role: 'reviewer',
        })).toMatchObject({
          $matched: 1,
          $total: 3,
          items: [{ project: projectId, role: 'reviewer', user: graceId }],
        })

        const cleared = await project.members.clear()
        expect(cleared.$total).toBe(0)
        expect(cleared.$matched).toBe(4)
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

  test('associates and removes existing records through polymorphic collections', async () => {
    await withDatabase('polymorphic-collection-mutations', null, async database => {
      await database.tx(async sql => {
        const query = <T>(entity: string, options: QueryOptions) => (
          queryEntity<T>(transactionClient(sql), database.entities, entity, options)
        )
        const project = await sql.create('Project', { name: 'Project', title: 'Project' }) as NavigableRecord
        const image = await sql.create('ImageAsset', { name: 'Image', title: 'Image', url: 'image.png' })
        expect(await project.assets.add(image)).toMatchObject({
          $matched: 1,
          $total: 1,
          items: [{ asset: image.id, project: project.id }],
        })
        expect(await project.assets.remove(image)).toMatchObject({
          $matched: 1,
          $total: 0,
          items: [{ asset: image.id, project: project.id }],
        })
        expect(await query('ImageAsset', { fields: ['id'], where: { id: image.id } }))
          .toEqual([{ id: image.id }])
      })
    }, { graph })
  })

  test('filters relationship mutations through canonical endpoint references', async () => {
    await withDatabase('relationship-endpoint-filter-mutations', null, async database => {
      await database.tx(async sql => {
        const project = await sql.create('Project', { name: 'Project', title: 'Project' })
        const other = await sql.create('Project', { name: 'Other', title: 'Other' })
        const ada = await sql.create('User', { email: 'ada@example.com', name: 'Ada' })
        const grace = await sql.create('User', { email: 'grace@example.com', name: 'Grace' })
        await sql.create('Membership', {
          project: project.id,
          role: 'member',
          user: ada.id,
        })
        await sql.create('Membership', {
          project: project.id,
          role: 'member',
          user: grace.id,
        })
        await sql.create('Membership', {
          project: other.id,
          role: 'member',
          user: ada.id,
        })

        expect(await sql.edit(
          'Membership',
          "user.email == 'ada@example.com' $and project.title == 'Project'",
          { role: 'admin' },
        )).toMatchObject({
          edited: 1,
          record: { project: project.id, role: 'admin', user: ada.id },
        })
        expect(await sql.delete('Membership', {
          filters: [
            { field: 'user.email', operator: Operator.Comparison.Equal, value: 'ada@example.com' },
            { field: 'project.title', operator: Operator.Comparison.Equal, value: 'Other' },
          ],
          operator: Operator.Logical.And,
        })).toEqual({ deleted: 1 })
        expect(await sql.query<{
          readonly memberships: Envelope<MembershipItem>,
        }>('Project', {
          fields: ['memberships.user'],
          where: { id: project.id },
        })).toMatchObject([{ memberships: { $matched: 2, $total: 2 } }])
      })
    }, { graph })
  })

  test('preserves canonical SQL semantics for endpoint predicates', async () => {
    await withDatabase('relationship-endpoint-predicate-semantics', null, async database => {
      await database.tx(async sql => {
        const ada = await sql.create('User', {
          email: 'ada@example.com',
          manager: null,
          name: 'Ada',
          nickname: 'Ada',
        })
        const grace = await sql.create('User', {
          email: 'grace@example.com',
          manager: ada,
          name: 'Grace',
          nickname: null,
        })
        const linus = await sql.create('User', {
          email: 'linus@example.com',
          manager: grace,
          name: 'Linus',
          nickname: 'Linus',
        })

        const inequality = await sql.create('Project', { name: 'Inequality', title: 'Inequality' })
        await sql.create('Membership', [
          { project: inequality, role: 'member', user: ada },
          { project: inequality, role: 'member', user: grace },
          { project: inequality, role: 'member', user: linus },
        ])
        expect(await sql.delete('Membership', {
          filters: [
            { field: 'project', operator: Operator.Comparison.Equal, value: inequality.id },
            {
              field: 'user.email',
              operator: Operator.Comparison.NotEqual,
              value: 'ada@example.com',
            },
          ],
          operator: Operator.Logical.And,
        })).toEqual({ deleted: 2 })
        expect(await sql.query<{ readonly memberships: Envelope<MembershipItem> }>('Project', {
          fields: ['memberships.user'],
          where: { id: inequality.id },
        })).toMatchObject([{ memberships: { $matched: 1, $total: 1 } }])

        const negation = await sql.create('Project', { name: 'Negation', title: 'Negation' })
        await sql.create('Membership', [
          { project: negation, role: 'member', user: ada },
          { project: negation, role: 'member', user: grace },
          { project: negation, role: 'member', user: linus },
        ])
        expect(await sql.delete('Membership', {
          filters: [
            { field: 'project', operator: Operator.Comparison.Equal, value: negation.id },
            {
              filters: [{
                field: 'user.email',
                operator: Operator.Comparison.Equal,
                value: 'ada@example.com',
              }],
              operator: Operator.Logical.Not,
            },
          ],
          operator: Operator.Logical.And,
        })).toEqual({ deleted: 2 })

        const nulls = await sql.create('Project', { name: 'Nulls', title: 'Nulls' })
        await sql.create('Membership', [
          { project: nulls, role: 'member', user: ada },
          { project: nulls, role: 'member', user: grace },
          { project: nulls, role: 'member', user: linus },
        ])
        expect(await sql.delete('Membership', {
          filters: [
            { field: 'project', operator: Operator.Comparison.Equal, value: nulls.id },
            {
              field: 'user.nickname',
              operator: Operator.Comparison.Equal,
              value: null,
            },
          ],
          operator: Operator.Logical.And,
        })).toEqual({ deleted: 1 })

        const multiHop = await sql.create('Project', { name: 'Multi hop', title: 'Multi hop' })
        await sql.create('Membership', [
          { project: multiHop, role: 'member', user: ada },
          { project: multiHop, role: 'member', user: grace },
          { project: multiHop, role: 'member', user: linus },
        ])
        expect(await sql.delete('Membership', {
          field: 'user.manager.email',
          operator: Operator.Comparison.Equal,
          value: 'ada@example.com',
        })).toEqual({ deleted: 1 })

        const upsert = await sql.create('Project', { name: 'Upsert', title: 'Upsert' })
        await sql.create('Membership', { project: upsert, role: 'member', user: ada })
        expect(await sql.upsert('Membership', {
          filters: [
            { field: 'project', operator: Operator.Comparison.Equal, value: upsert.id },
            {
              field: 'user.email',
              operator: Operator.Comparison.Equal,
              value: 'ada@example.com',
            },
          ],
          operator: Operator.Logical.And,
        }, { role: 'owner' })).toMatchObject({
          created: 0,
          edited: 1,
          record: { project: upsert.id, role: 'owner', user: ada.id },
        })

        const invalid = await failure(() => sql.delete('Membership', {
          field: 'user.missing',
          operator: Operator.Comparison.Equal,
          value: 'missing',
        }))
        expect(invalid.code).toBe('filter')
      })
    }, { graph })
  })

  test('restricts endpoint predicates to read-visible target records', async () => {
    const projectId = randomUUID()
    const visibleUser = randomUUID()
    const hiddenUser = randomUUID()
    await withDatabase('relationship-endpoint-read-authorization', null, async database => {
      await database.tx(async sql => {
        expect(await sql.delete('Membership', {
          field: 'user.email',
          operator: Operator.Comparison.Equal,
          value: 'hidden@example.com',
        })).toEqual({ deleted: 0 })
        expect(await sql.delete('Membership', {
          field: 'user.email',
          operator: Operator.Comparison.Equal,
          value: 'visible@example.com',
        })).toEqual({ deleted: 1 })
        const [remaining] = await sql<{ readonly count: number }[]>`
          SELECT COUNT(*)::INT AS count
          FROM "Membership"
          WHERE "user.id" = ${hiddenUser}
        `
        expect(remaining?.count).toBe(1)
      })
    }, {
      graph: endpointReadGraph,
      setup: async owner => {
        await owner.sql`
          INSERT INTO "Entity" ("id", "name", "entity")
          VALUES
            (${projectId}, 'Project', 'Project'),
            (${visibleUser}, 'Visible', 'User'),
            (${hiddenUser}, 'Hidden', 'User')
        `
        await owner.sql`
          INSERT INTO "Project" ("id", "title")
          VALUES (${projectId}, 'Project')
        `
        await owner.sql`
          INSERT INTO "User" ("id", "email", "visible")
          VALUES
            (${visibleUser}, 'visible@example.com', TRUE),
            (${hiddenUser}, 'hidden@example.com', FALSE)
        `
        await owner.sql`
          INSERT INTO "Membership" ("project.id", "user.id", "role")
          VALUES
            (${projectId}, ${visibleUser}, 'member'),
            (${projectId}, ${hiddenUser}, 'member')
        `
      },
    })
  })

  test('edits every selected relationship in one set operation', async () => {
    await withDatabase('relationship-batch-edit', null, async database => {
      await database.tx(async sql => {
        const project = await sql.create('Project', { name: 'Batch', title: 'Batch' })
        const users = [
          await sql.create('User', { email: 'batch-a@example.com', name: 'Batch A' }),
          await sql.create('User', { email: 'batch-b@example.com', name: 'Batch B' }),
          await sql.create('User', { email: 'batch-c@example.com', name: 'Batch C' }),
        ]
        await sql.create('Membership', users.map(user => ({
          project: project.id,
          role: 'member',
          user: user.id,
        })))

        expect(await sql.edit('Membership', { project: project.id }, { role: 'viewer' }))
          .toMatchObject({ edited: 3 })

        const [row] = await sql.query<{
          readonly memberships: Envelope<{ readonly role: string, readonly user: string }>,
        }>('Project', {
          fields: ['memberships.role', 'memberships.user'],
          where: { id: project.id },
        })
        expect(row?.memberships).toMatchObject({
          $matched: 3,
          $total: 3,
          items: expect.arrayContaining([
            { role: 'viewer', user: users[0]?.id },
            { role: 'viewer', user: users[1]?.id },
            { role: 'viewer', user: users[2]?.id },
          ]),
        })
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
        const project = await sql.create('Project', { name: 'Project', title: 'Project' }) as NavigableRecord
        projectId = identify(project)
        const ada = await sql.create('User', { email: 'ada@example.com', name: 'Ada' })
        adaId = identify(ada)
        expect(await (project).edit({ title: 'Renamed' })).toMatchObject({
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
      const child = leaked as NavigableRecord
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
        expect(await sql.delete('Membership', {
          field: 'user.email',
          operator: Operator.Comparison.Equal,
          value: 'fixed@example.com',
        })).toEqual({ deleted: 0 })
        expect(await sql.query<{ readonly memberships: Envelope<MembershipItem> }>('Project', {
          fields: ['memberships.user'],
          where: { id: projectId },
        })).toMatchObject([{ memberships: { $matched: 3, $total: 3 } }])
        expect(await sql.delete('Membership', {
          field: 'user.email',
          operator: Operator.Comparison.Equal,
          value: 'a@example.com',
        })).toEqual({ deleted: 1 })

        const cleared = await project.members.clear()
        expect(cleared).toMatchObject({ $matched: 1, $total: 1 })
        expect(cleared.items).toMatchObject([{ role: 'removable' }])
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

  test('rewrites multi-row composite identities without disturbing unaffected relationships', async () => {
    await withDatabase('relationship-composite-rewrite', null, async database => {
      await database.tx(async sql => {
        const source = await sql.create('Project', { name: 'Source', title: 'Source' })
        const target = await sql.create('Project', { name: 'Target', title: 'Target' })
        const users = [
          await sql.create('User', { email: 'rewrite-a@example.com', name: 'Rewrite A' }),
          await sql.create('User', { email: 'rewrite-b@example.com', name: 'Rewrite B' }),
          await sql.create('User', { email: 'rewrite-c@example.com', name: 'Rewrite C' }),
        ]
        const sourceId = identify(source)
        const targetId = identify(target)
        expect(await sql.create('Membership', [
          { project: sourceId, role: 'member', user: users[0] },
          { project: sourceId, role: 'member', user: users[1] },
          { project: targetId, role: 'member', user: users[2] },
        ])).toEqual({ created: 3 })

        expect(await sql.edit(
          'Membership',
          { project: sourceId },
          { project: targetId, role: 'moved' },
        )).toMatchObject({ edited: 2 })

        expect(await sql.edit('Membership', { project: sourceId }, { role: 'stale' }))
          .toEqual({ edited: 0 })
        expect(await sql.edit(
          'Membership',
          {
            filters: [
              { field: 'project', operator: Operator.Comparison.Equal, value: targetId },
              { field: 'role', operator: Operator.Comparison.Equal, value: 'moved' },
            ],
            operator: Operator.Logical.And,
          },
          { role: 'final' },
        )).toMatchObject({ edited: 2 })

        const [moved] = await sql.query<{
          readonly memberships: Envelope<MembershipItem>,
        }>('Project', {
          fields: ['memberships.project', 'memberships.role', 'memberships.user'],
          where: { id: targetId },
        })
        expect(moved?.memberships).toMatchObject({
          $matched: 3,
          $total: 3,
          items: expect.arrayContaining([
            { project: targetId, role: 'final', user: users[0]?.id },
            { project: targetId, role: 'final', user: users[1]?.id },
            { project: targetId, role: 'member', user: users[2]?.id },
          ]),
        })
      })
    }, { graph })
  })

  test('does not validate superseded composite identities at transaction completion', async () => {
    await withDatabase('relationship-identity-transition', null, async database => {
      await database.tx(async sql => {
        const source = await sql.create('Project', { name: 'Source', title: 'Source' })
        const target = await sql.create('Project', { name: 'Target', title: 'Target' })
        const user = await sql.create('User', { email: 'transition@example.com', name: 'Transition' })
        const sourceId = identify(source)
        const targetId = identify(target)
        const userId = identify(user)
        await sql.unsafe(
          'INSERT INTO "Membership" ("project.id", "user.id", "role") VALUES ($1, $2, $3)',
          [sourceId, userId, 'forbidden'],
        )

        expect(await sql.edit(
          'Membership',
          {
            filters: [
              { field: 'project', operator: Operator.Comparison.Equal, value: sourceId },
              { field: 'user', operator: Operator.Comparison.Equal, value: userId },
            ],
            operator: Operator.Logical.And,
          },
          { project: targetId, role: 'member' },
        )).toMatchObject({
          edited: 1,
          record: { project: targetId, role: 'member', user: userId },
        })
        const [moved] = await sql.query<{
          readonly memberships: Envelope<MembershipItem>,
        }>('Project', {
          fields: ['memberships.project', 'memberships.role', 'memberships.user'],
          where: { id: targetId },
        })
        expect(moved?.memberships.items).toEqual([
          { project: targetId, role: 'member', user: userId },
        ])
      })
    }, { graph })
  })

  test('returns zero when an entire relationship update population is unauthorized', async () => {
    const actor = randomUUID()
    const projectId = randomUUID()
    const userA = randomUUID()
    const userB = randomUUID()
    await withDatabase('collection-unauthorized-update', actor, async database => {
      expect(await database.edit('Membership', { project: projectId }, { role: 'viewer' }))
        .toEqual({ edited: 0 })

      await database.tx(async sql => {
        const edited = await sql.edit('Project', { id: projectId }, { title: 'Unauthorized' })
        const memberships = (edited.record as NavigableRecord | undefined)?.memberships
        if (memberships === undefined) throw new Error('Project record lost its memberships')
        expect(await memberships.edit({}, { role: 'viewer' })).toMatchObject({
          $matched: 0,
          items: [],
        })
      })
    }, {
      graph: restrictedGraph,
      setup: async owner => {
        await owner.sql`
          INSERT INTO "Entity" ("id", "name", "entity")
          VALUES
            (${actor}, 'Viewer', 'User'),
            (${projectId}, 'Unauthorized', 'Project'),
            (${userA}, 'A', 'User'),
            (${userB}, 'B', 'User')
        `
        await owner.sql`
          INSERT INTO "User" ("id", "email")
          VALUES
            (${actor}, 'viewer@example.com'),
            (${userA}, 'a@example.com'),
            (${userB}, 'b@example.com')
        `
        await owner.sql`
          INSERT INTO "Project" ("id", "title")
          VALUES (${projectId}, 'Unauthorized')
        `
        await owner.sql`
          INSERT INTO "Membership" ("project.id", "user.id", "role")
          VALUES
            (${projectId}, ${userA}, 'member'),
            (${projectId}, ${userB}, 'member')
        `
      },
    })
  })

  test('rolls back the complete operation when an authorized row fails to write', async () => {
    await withDatabase('relationship-partial-write', null, async database => {
      await database.tx(async sql => {
        const project = await sql.create('Project', { name: 'Partial', title: 'Partial' })
        const keep = await sql.create('User', { email: 'keep@example.com', name: 'Keep' })
        const skip = await sql.create('User', { email: 'skip@example.com', name: 'Skip' })
        await sql.create('Membership', [
          { project: project.id, role: 'keep', user: keep.id },
          { project: project.id, role: 'skip', user: skip.id },
        ])
        const failed = await failure(() => sql.edit(
          'Membership',
          { project: project.id },
          { role: 'viewer' },
        ))
        expect(failed.code).toBe('authorization')
        expect(failed.message).toContain('not authorized for update')
        const [row] = await sql.query<{
          readonly memberships: Envelope<MembershipItem>,
        }>('Project', {
          fields: ['memberships.role', 'memberships.user'],
          where: { id: project.id },
        })
        expect(row?.memberships.items).toEqual(expect.arrayContaining([
          { role: 'keep', user: keep.id },
          { role: 'skip', user: skip.id },
        ]))
        expect(row?.memberships.items.every(item => item.role !== 'viewer')).toBe(true)
      })
    }, {
      graph,
      setup: async setup => {
        await setup.sql.unsafe(`
          CREATE FUNCTION "basis_skip_membership_update"() RETURNS trigger AS $$
          BEGIN
            IF OLD."role" = 'skip' AND NEW."role" = 'viewer' THEN RETURN NULL; END IF;
            RETURN NEW;
          END;
          $$ LANGUAGE plpgsql
        `).simple()
        await setup.sql.unsafe(`
          CREATE TRIGGER "basis_skip_membership_update"
          BEFORE UPDATE ON "Membership"
          FOR EACH ROW EXECUTE FUNCTION "basis_skip_membership_update"()
        `).simple()
      },
    })
  })

  test('rejects unknown relationship fields without creating projected entities', async () => {
    await withDatabase('collection-unknown-fields', null, async database => {
      await database.tx(async sql => {
        const project = await sql.create('Project', { name: 'Project', title: 'Project' }) as NavigableRecord
        const image = await sql.create('ImageAsset', { name: 'Image', title: 'Image', url: 'image.png' })
        const before = await sql.query('Asset', { fields: ['id'], limit: null })
        const unknown = await failure(() => project.assets.add({
          asset: image.id,
          surprise: 'unknown',
        }))
        expect(unknown).toMatchObject({ code: 'validation' })
        expect(unknown.message).toContain('Unknown field "surprise"')
        const nested = await failure(() => project.assets.add({
          name: 'Nested',
          title: 'Nested',
          url: 'nested.png',
        }))
        expect(nested).toMatchObject({ code: 'validation' })
        expect(await sql.query('Asset', { fields: ['id'], limit: null })).toEqual(before)
        expect(await project.assets.edit({}, {})).toMatchObject({ $matched: 0, $total: 0 })
      })
    }, { graph })
  })

  test('keeps collection-relative and direct relationship creation equivalent', async () => {
    await withDatabase('collection-direct-equivalence', null, async database => {
      await database.tx(async sql => {
        const project = await sql.create('Project', { name: 'Project', title: 'Project' }) as NavigableRecord
        const ada = await sql.create('User', { email: 'equiv-ada@example.com', name: 'Ada' })
        const grace = await sql.create('User', { email: 'equiv-grace@example.com', name: 'Grace' })
        expect(await project.members.add({ role: 'owner', user: ada.id })).toMatchObject({
          $matched: 1,
          $total: 1,
        })
        expect(await sql.create('Membership', {
          project: project.id,
          role: 'owner',
          user: grace.id,
        })).toMatchObject({ project: project.id, role: 'owner', user: grace.id })
        expect(await project.memberships.edit({}, {})).toMatchObject({
          $matched: 2,
          $total: 2,
          items: expect.arrayContaining([
            { project: project.id, role: 'owner', user: ada.id },
            { project: project.id, role: 'owner', user: grace.id },
          ]),
        })
        const relativeUnknown = await failure(() => project.members.add({
          bogus: 'relative',
          role: 'member',
          user: ada.id,
        }))
        expect(relativeUnknown).toMatchObject({ code: 'validation' })
        const directUnknown = await failure(() => sql.create('Membership', {
          bogus: 'direct',
          project: project.id,
          role: 'member',
          user: grace.id,
        }))
        expect(directUnknown).toMatchObject({ code: 'validation' })
        expect(await project.memberships.edit({}, {})).toMatchObject({ $matched: 2, $total: 2 })
      })
    }, { graph })
  })

  test('aligns query and mutation scoping across collection kinds', async () => {
    await withDatabase('collection-scope-agreement', null, async database => {
      await database.tx(async sql => {
        const project = await sql.create('Project', { name: 'Project', title: 'Project' }) as NavigableRecord
        const users = [
          await sql.create('User', { email: 'scope-a@example.com', name: 'Scope A' }),
          await sql.create('User', { email: 'scope-b@example.com', name: 'Scope B' }),
          await sql.create('User', { email: 'scope-c@example.com', name: 'Scope C' }),
        ]
        await project.members.add(
          { role: 'member', user: users[0]?.id },
          { role: 'locked', user: users[1]?.id },
          { role: 'member', user: users[2]?.id },
        )
        const image = await sql.create('ImageAsset', {
          name: 'Scope image',
          title: 'Scope image',
          url: 'scope.png',
        })
        await project.assets.add(image)
        const parent = await sql.create('Parent', { name: 'Parent', title: 'Parent' }) as NavigableRecord
        await parent.children.add(
          { name: 'Child A', title: 'Child A' },
          { name: 'Child B', title: 'Child B' },
        )

        const [projectQuery] = await sql.query<{
          readonly assets: Envelope<{ readonly id: string, readonly title: string }>,
          readonly editableMemberships: Envelope<MembershipItem>,
          readonly memberships: Envelope<MembershipItem>,
        }>('Project', {
          fields: [
            'assets{$limit:null}',
            'assets.title',
            'editableMemberships.role',
            'editableMemberships.user',
            'memberships.role',
            'memberships.user',
          ],
          where: { id: project.id },
        })
        const allMemberships = await project.memberships.edit({}, {})
        const editableMemberships = await project.editableMemberships.edit({}, {})
        const projectMembers = (projectQuery?.memberships.items ?? [])
          .map(item => ({ role: item.role, user: item.user }))
          .sort((left, right) => String(left.user).localeCompare(String(right.user)))
        const editedMembers = allMemberships.items
          .map(item => ({ role: item.role, user: item.user }))
          .sort((left, right) => String(left.user).localeCompare(String(right.user)))
        expect(allMemberships.$matched).toBe(projectQuery?.memberships.$matched)
        expect(editedMembers).toEqual(projectMembers)
        const projectEditable = (projectQuery?.editableMemberships.items ?? [])
          .map(item => ({ role: item.role, user: item.user }))
          .sort((left, right) => String(left.user).localeCompare(String(right.user)))
        const editedEditable = editableMemberships.items
          .map(item => ({ role: item.role, user: item.user }))
          .sort((left, right) => String(left.user).localeCompare(String(right.user)))
        expect(editableMemberships.$matched).toBe(projectQuery?.editableMemberships.$matched)
        expect(editedEditable).toEqual(projectEditable)
        expect(editableMemberships.items.every(item => item.role !== 'locked')).toBe(true)
        const projectedAssets = await project.assets.edit({}, {})
        expect(projectedAssets.$matched).toBe(projectQuery?.assets.$matched)
        expect(projectedAssets.items.map(item => String(item.asset)).sort())
          .toEqual((projectQuery?.assets.items ?? []).map(item => item.id).sort())

        const [parentQuery] = await sql.query<{
          readonly children: Envelope<{ readonly title: string }>,
        }>('Parent', {
          fields: ['children.title'],
          where: { id: parent.id },
        })
        const children = await parent.children.edit({}, {})
        const queriedTitles = (parentQuery?.children.items ?? [])
          .map(item => item.title)
          .sort()
        const editedTitles = children.items.map(item => String(item.title)).sort()
        expect(children.$matched).toBe(parentQuery?.children.$matched)
        expect(editedTitles).toEqual(queriedTitles)
      })
    }, { graph })
  })

  test('uses the declared inverse reference when the owner has a same-named field', async () => {
    await withDatabase('inverse-shadow-reference', null, async database => {
      await database.tx(async sql => {
        const parent = await sql.create('Parent', { name: 'Parent', title: 'Parent' }) as NavigableRecord
        const shadow = await sql.create('Parent', { name: 'Shadow', title: 'Shadow' })
        expect(await sql.edit('Parent', { id: parent.id }, { parent: shadow.id }))
          .toMatchObject({ edited: 1 })
        expect(await parent.children.add({ name: 'Child', title: 'Child' })).toMatchObject({
          $matched: 1,
          items: [{ parent: { id: parent.id }, title: 'Child' }],
        })
        expect(await parent.children.edit({}, {})).toMatchObject({
          $matched: 1,
          items: [{ parent: { id: parent.id }, title: 'Child' }],
        })
      })
    }, { graph: inverseShadowGraph })
  })

  test('resolves compatible records and rejects incompatible references consistently', async () => {
    await withDatabase('record-identity-resolution', null, async database => {
      await database.tx(async sql => {
        const parent = await sql.create('Parent', { name: 'Parent', title: 'Parent' }) as NavigableRecord
        const other = await sql.create('Parent', { name: 'Other', title: 'Other' }) as NavigableRecord
        const user = await sql.create('User', { email: 'record@example.com', name: 'Record' })
        const child = await sql.create('Child', { name: 'Child', parent: other.id, title: 'Child' })
        expect(await parent.children.add(child)).toMatchObject({
          $matched: 1,
          items: [{ id: child.id, parent: { id: parent.id }, title: 'Child' }],
        })
        const incompatibleAssociation = await failure(() => parent.children.add(user))
        expect(incompatibleAssociation).toMatchObject({ code: 'validation' })
        const incompatibleReference = await failure(() => sql.create('Child', {
          name: 'Invalid',
          parent: user,
          title: 'Invalid',
        }))
        expect(incompatibleReference).toMatchObject({ code: 'validation' })
        expect(incompatibleReference.path).toBe('/values/parent')
        expect(await sql.create('Child', {
          name: 'Compatible',
          parent,
          title: 'Compatible',
        })).toMatchObject({ parent: { id: parent.id } })
        expect(await parent.children.remove(child))
          .toMatchObject({ $matched: 1, items: [{ parent: { id: parent.id }, title: 'Child' }] })
        const second = await sql.create('Child', {
          name: 'Second',
          parent: parent.id,
          title: 'Second',
        })
        expect(await parent.children.remove(second.id)).toMatchObject({ $matched: 1 })
      })
    }, { graph })
  })

  test('keeps large scalar and composite keyed populations set-based', async () => {
    await withDatabase('large-keyed-populations', null, async database => {
      await database.tx(async sql => {
        const project = await sql.create('Project', { name: 'Large', title: 'Large' })
        const userIds = Array.from({ length: 1_000 }, (_value, index) => (
          `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`
        ))
        expect(await sql.create('User', userIds.map((id, index) => ({
          email: `large-${index}@example.com`,
          id,
          name: `Large ${index}`,
        })))).toEqual({ created: 1_000 })
        const created = await sql.create('Membership', userIds.map(user => ({
          project: project.id,
          role: 'member',
          user,
        })))
        expect(created).toEqual({ created: 1_000 })
        expect(await sql.edit('Membership', { project: project.id }, { role: 'viewer' }))
          .toMatchObject({ edited: 1_000 })
        const [row] = await sql.query<{
          readonly memberships: Envelope<MembershipItem>,
        }>('Project', {
          fields: ['memberships{$limit:null}'],
          where: { id: project.id },
        })
        expect(row?.memberships).toMatchObject({ $matched: 1_000, $total: 1_000 })
        expect(row?.memberships.items.every(item => item.role === 'viewer')).toBe(true)
        expect(await sql.delete('Membership', { project: randomUUID() })).toEqual({ deleted: 0 })
        expect(await sql.delete('Membership', { project: project.id })).toEqual({ deleted: 1_000 })
        expect(await sql.delete('Membership', { project: project.id })).toEqual({ deleted: 0 })
      })
    }, { graph })
  })
})
