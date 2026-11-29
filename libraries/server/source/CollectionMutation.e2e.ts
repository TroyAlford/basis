import { describe, expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { withDatabase } from '../testing/DatabaseFixture'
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

const restrictedGraph = new Graph({
  entities: [
    {
      fields: [
        { field: 'email', type: 'String' },
        { default: true, field: 'visible', type: 'Boolean' },
      ],
      name: 'User',
      security: {
        ...publicActions,
        [Action.Read]: { where: 'visible = true' },
      },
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

        const projected = await sql.query<{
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
        expect(await sql.query<{ readonly memberships: Envelope<MembershipItem> }>('Project', {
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

  test('creates, associates, edits, removes, and clears reference-backed collections', async () => {
    await withDatabase('reference-collection-mutations', null, async database => {
      await database.tx(async sql => {
        const parent = await sql.create('Parent', { name: 'Parent', title: 'Parent' }) as NavigableRecord
        const other = await sql.create('Parent', { name: 'Other', title: 'Other' }) as NavigableRecord
        const parentId = identify(parent)
        expect(await sql.edit('Parent', { id: parentId }, { parent: other.id }))
          .toMatchObject({ edited: 1, record: { parent: { id: other.id } } })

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
        const incompatible = await failure(() => parent.children.add(other))
        expect(incompatible).toMatchObject({ code: 'validation' })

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
        expect(await sql.query<{ readonly title: string }>('Child', {
          fields: ['title'],
          where: { id: otherChildId },
        })).toEqual([{ title: 'Shared' }])

        const removed = await parent.children.remove({ id: existingId })
        expect(removed).toMatchObject({ $matched: 1, $total: 3 })
        expect(removed.items[0]).toMatchObject({ id: existingId, title: 'Second' })
        expect(await sql.query('Child', { fields: ['id'], where: { id: existingId } }))
          .toEqual([{ id: existingId }])

        const cleared = await parent.children.clear()
        expect(cleared).toMatchObject({ $matched: 3, $total: 0 })
        expect(cleared.items).toHaveLength(3)
        expect(cleared.items).toEqual(expect.arrayContaining([
          expect.objectContaining({ parent: expect.objectContaining({ id: parentId }) }),
        ]))
        expect(await sql.query<{ readonly parent: unknown }>('Child', {
          fields: ['parent'],
          where: { id: firstId },
        })).toEqual([{ parent: null }])
        expect(await sql.query('Child', { fields: ['id'], where: { id: otherChildId } }))
          .toEqual([{ id: otherChildId }])
      })
    }, { graph })
  })

  test('creates, associates, edits, removes, and clears relationship-backed collections', async () => {
    await withDatabase('relationship-collection-mutations', null, async database => {
      await database.tx(async sql => {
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
        expect(await sql.query('User', { fields: ['id'], where: { id: linusId } }))
          .toEqual([{ id: linusId }])
        await project.members.add({ role: 'restored', user: linusId })
        await expect(removed.items[0]?.edit({ role: 'hacked' }))
          .rejects.toThrow(/can no longer be mutated/u)
        expect(await sql.query<{ readonly memberships: Envelope<MembershipItem> }>('Project', {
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
        const unknownField = await failure(() => project.members.add({
          role: 'member',
          surprise: 'unknown',
          user: adaId,
        }))
        expect(unknownField).toMatchObject({ code: 'validation' })
        expect(unknownField.message).toContain('Unknown field "surprise"')
        expect(await sql.query<{ readonly memberships: Envelope<MembershipItem> }>('Project', {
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
        expect(await sql.query<{ readonly memberships: Envelope<MembershipItem> }>('Project', {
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
        expect(await sql.query('User', {
          fields: ['id'],
          limit: null,
          orderBy: 'email',
        })).toHaveLength(4)
        expect(await sql.query<{ readonly memberships: Envelope<MembershipItem> }>('Project', {
          fields: ['memberships.user'],
          where: { id: projectId },
        })).toMatchObject([{ memberships: { $matched: 0, $total: 0 } }])
      })
    }, { graph })
  })

  test('associates and removes existing records through polymorphic collections', async () => {
    await withDatabase('polymorphic-collection-mutations', null, async database => {
      await database.tx(async sql => {
        const project = await sql.create('Project', { name: 'Project', title: 'Project' }) as NavigableRecord
        const image = await sql.create('ImageAsset', { name: 'Image', title: 'Image', url: 'image.png' })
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
        expect(await sql.query('Asset', { fields: ['id'], limit: null })).toEqual([{ id: image.id }])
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
        expect(await sql.query('ImageAsset', { fields: ['id'], where: { id: image.id } }))
          .toEqual([{ id: image.id }])
      })
    }, { graph })
  })

  test('applies endpoint predicates to the scoped relationship population', async () => {
    await withDatabase('relationship-endpoint-predicates', null, async database => {
      await database.tx(async sql => {
        const primary = await sql.create('Project', { name: 'Primary', title: 'Primary' })
        const control = await sql.create('Project', { name: 'Control', title: 'Control' })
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
        const primaryId = identify(primary)
        const controlId = identify(control)
        await sql.create('Membership', [
          { project: primaryId, role: 'member', user: ada.id },
          { project: primaryId, role: 'member', user: grace.id },
          { project: primaryId, role: 'member', user: linus.id },
          { project: controlId, role: 'member', user: ada.id },
          { project: controlId, role: 'member', user: grace.id },
          { project: controlId, role: 'member', user: linus.id },
        ])

        expect(await sql.edit(
          'Membership',
          "user.email == 'ada@example.com' $and project.title == 'Primary'",
          { role: 'admin' },
        )).toMatchObject({
          edited: 1,
          record: { project: primaryId, role: 'admin', user: ada.id },
        })
        expect(await sql.edit(
          'Membership',
          {
            filters: [
              { field: 'project', operator: Operator.Comparison.Equal, value: primaryId },
              {
                field: 'user.email',
                operator: Operator.Comparison.NotEqual,
                value: 'ada@example.com',
              },
            ],
            operator: Operator.Logical.And,
          },
          { role: 'viewer' },
        )).toMatchObject({ edited: 2 })
        expect(await sql.edit(
          'Membership',
          {
            filters: [
              { field: 'project', operator: Operator.Comparison.Equal, value: primaryId },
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
          },
          { role: 'member' },
        )).toMatchObject({ edited: 2 })
        expect(await sql.edit(
          'Membership',
          {
            filters: [
              { field: 'project', operator: Operator.Comparison.Equal, value: primaryId },
              {
                field: 'user.nickname',
                operator: Operator.Comparison.Equal,
                value: null,
              },
            ],
            operator: Operator.Logical.And,
          },
          { role: 'nullable' },
        )).toMatchObject({ edited: 1 })
        expect(await sql.edit(
          'Membership',
          {
            filters: [
              { field: 'project', operator: Operator.Comparison.Equal, value: primaryId },
              {
                field: 'user.manager.email',
                operator: Operator.Comparison.Equal,
                value: 'grace@example.com',
              },
            ],
            operator: Operator.Logical.And,
          },
          { role: 'managed' },
        )).toMatchObject({ edited: 1 })
        expect(await sql.upsert('Membership', {
          filters: [
            { field: 'project', operator: Operator.Comparison.Equal, value: primaryId },
            {
              field: 'user.email',
              operator: Operator.Comparison.Equal,
              value: 'linus@example.com',
            },
          ],
          operator: Operator.Logical.And,
        }, { role: 'owner' })).toMatchObject({
          created: 0,
          edited: 1,
          record: { project: primaryId, role: 'owner', user: linus.id },
        })

        const [primaryPopulation] = await sql.query<{
          readonly memberships: Envelope<MembershipItem>,
        }>('Project', {
          fields: ['memberships.role', 'memberships.user'],
          where: { id: primaryId },
        })
        expect(primaryPopulation?.memberships).toMatchObject({
          $matched: 3,
          $total: 3,
          items: expect.arrayContaining([
            { role: 'admin', user: ada.id },
            { role: 'nullable', user: grace.id },
            { role: 'owner', user: linus.id },
          ]),
        })
        const [controlPopulation] = await sql.query<{
          readonly memberships: Envelope<MembershipItem>,
        }>('Project', {
          fields: ['memberships.role', 'memberships.user'],
          where: { id: controlId },
        })
        expect(controlPopulation?.memberships).toMatchObject({
          $matched: 3,
          $total: 3,
          items: expect.arrayContaining([
            { role: 'member', user: ada.id },
            { role: 'member', user: grace.id },
            { role: 'member', user: linus.id },
          ]),
        })

        expect(await sql.delete('Membership', {
          filters: [
            { field: 'project', operator: Operator.Comparison.Equal, value: primaryId },
            {
              field: 'user.email',
              operator: Operator.Comparison.NotEqual,
              value: 'ada@example.com',
            },
          ],
          operator: Operator.Logical.And,
        })).toEqual({ deleted: 2 })
        const [remainingPrimary] = await sql.query<{
          readonly memberships: Envelope<MembershipItem>,
        }>('Project', {
          fields: ['memberships.role', 'memberships.user'],
          where: { id: primaryId },
        })
        expect(remainingPrimary?.memberships.items).toMatchObject([{ role: 'admin', user: ada.id }])
        const [remainingControl] = await sql.query<{
          readonly memberships: Envelope<MembershipItem>,
        }>('Project', {
          fields: ['memberships.role', 'memberships.user'],
          where: { id: controlId },
        })
        expect(remainingControl?.memberships).toMatchObject({
          $matched: 3,
          $total: 3,
          items: expect.arrayContaining([
            { role: 'member', user: ada.id },
            { role: 'member', user: grace.id },
            { role: 'member', user: linus.id },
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
        const project = await sql.create('Project', { name: 'Project', title: 'Project' }) as NavigableRecord
        projectId = identify(project)
        const ada = await sql.create('User', { email: 'ada@example.com', name: 'Ada' })
        adaId = identify(ada)
        expect(await (project).edit({ title: 'Renamed' })).toMatchObject({
          edited: 1,
          record: { id: projectId, title: 'Renamed' },
        })
        expect(await sql.query<{ readonly title: string }>('Project', {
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
    const hidden = randomUUID()
    const editor = restrictedGraph.role('editor')
    if (!editor) throw new Error('Editor role was not loaded')
    await withDatabase('collection-authorization', actor, async database => {
      await database.tx(async sql => {
        const project = await sql.create('Project', {
          name: 'Project',
          title: 'Project',
        }) as NavigableRecord
        const projectId = identify(project)
        const hiddenProject = await sql.create('Project', {
          name: 'Hidden project',
          title: 'Hidden project',
        })
        await sql.create('Membership', {
          project: hiddenProject.id,
          role: 'editor',
          user: hidden,
        })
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
          value: 'hidden@example.com',
        })).toEqual({ deleted: 0 })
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
        expect(await sql.query<{ readonly memberships: Envelope<MembershipItem> }>('Project', {
          fields: ['memberships.role'],
          where: { id: projectId },
        })).toMatchObject([{
          memberships: {
            $matched: 1,
            $total: 1,
            items: [{ role: 'fixed' }],
          },
        }])
        const [remainingHidden] = await sql<{ readonly count: number }[]>`
          SELECT COUNT(*)::INT AS count
          FROM "Membership"
          WHERE "user.id" = ${hidden}
        `
        expect(remainingHidden?.count).toBe(1)
      })
    }, {
      graph: restrictedGraph,
      setup: async owner => {
        await owner.sql`
          INSERT INTO "Entity" ("id", "name", "entity")
          VALUES
            (${actor}, 'Editor', 'User'),
            (${hidden}, 'Hidden', 'User')
        `
        await owner.sql`
          INSERT INTO "User" ("id", "email", "visible")
          VALUES
            (${actor}, 'editor@example.com', TRUE),
            (${hidden}, 'hidden@example.com', FALSE)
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

        const [sourcePopulation] = await sql.query<{
          readonly memberships: Envelope<MembershipItem>,
        }>('Project', {
          fields: ['memberships.user'],
          where: { id: sourceId },
        })
        expect(sourcePopulation?.memberships).toMatchObject({ $matched: 0, $total: 0 })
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
        expect(row?.memberships.items
          .map(item => ({ role: item.role, user: item.user }))
          .sort((left, right) => left.user.localeCompare(right.user)))
          .toEqual([
            { role: 'keep', user: keep.id },
            { role: 'skip', user: skip.id },
          ].sort((left, right) => left.user.localeCompare(right.user)))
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

})
