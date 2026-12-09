import { describe, expect } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { fixtureGraph } from '../../../testing/e2e/graph'
import { e2e } from '../../testing'
import { preparedE2E } from '../../testing/e2eEnvironment'
import type { CollectionMutationTarget, MutationFilter, MutationRecord } from './Mutation'
import { MutationError } from './Mutation'
import { Operator } from './Operator'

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
  e2e('supports named relationship create, edit, upsert, delete, and composite identity', async ({ database }) => {
    await database.tx(async sql => {
      const project = await sql.create('CMProject', { name: 'CMProject', title: 'CMProject' }) as NavigableRecord
      const ada = await sql.create('CMUser', { email: 'ada@example.com', name: 'Ada' })
      const grace = await sql.create('CMUser', { email: 'grace@example.com', name: 'Grace' })
      const projectId = identify(project)
      const adaId = identify(ada)
      const graceId = identify(grace)

      const membership = await sql.create('CMMembership', {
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

      const duplicate = await failure(() => sql.create('CMMembership', {
        project: projectId,
        role: 'owner',
        user: adaId,
      }))
      expect(duplicate.code).toBe('constraint')

      expect(await sql.delete('CMMembership', { user: graceId })).toEqual({ deleted: 0 })

      const created = await sql.upsert(
        'CMMembership',
        { user: graceId },
        { project, role: 'editor', user: grace },
      )
      expect(created).toMatchObject({
        created: 1,
        edited: 0,
        record: { project: projectId, role: 'editor', user: graceId },
      })
      expect(await sql.upsert(
        'CMMembership',
        { user: graceId },
        { role: 'viewer' },
      )).toMatchObject({
        created: 0,
        edited: 1,
        record: { project: projectId, role: 'viewer', user: graceId },
      })

      const projected = await sql.query<{
        readonly memberships: Envelope<MembershipItem>,
      }>('CMProject', {
        fields: ['memberships.project', 'memberships.role', 'memberships.user'],
        where: { id: projectId },
      })
      expect(projected[0]?.memberships).toMatchObject({ $matched: 2, $total: 2 })
      expect(projected[0]?.memberships.items
        .map(item => ({ project: item.project, role: item.role, user: item.user }))
        .sort((left, right) => left.user.localeCompare(right.user)))
        .toEqual([
          { project: projectId, role: 'admin', user: adaId },
          { project: projectId, role: 'viewer', user: graceId },
        ].sort((left, right) => left.user.localeCompare(right.user)))

      expect(await sql.delete('CMMembership', { user: graceId })).toEqual({ deleted: 1 })
      expect(await sql.query<{ readonly memberships: Envelope<MembershipItem> }>('CMProject', {
        fields: ['memberships.user'],
        where: { id: projectId },
      })).toMatchObject([{ memberships: { $matched: 1, $total: 1 } }])

      const otherProject = await sql.create('CMProject', { name: 'Other', title: 'Other' })
      const moving = await sql.create('CMMembership', {
        project: projectId,
        role: 'member',
        user: grace,
      })
      expect(await moving.edit({ project: otherProject.id })).toMatchObject({
        edited: 1,
        record: { project: otherProject.id, role: 'member', user: graceId },
      })
    })
  })

  e2e('creates, associates, edits, removes, and clears reference-backed collections', async ({ database }) => {
    let expired: MutationRecord | undefined
    await database.tx(async sql => {
      const parent = await sql.create('CMParent', { name: 'CMParent', title: 'CMParent' }) as NavigableRecord
      const other = await sql.create('CMParent', { name: 'Other', title: 'Other' }) as NavigableRecord
      const parentId = identify(parent)
      expect(await sql.edit('CMParent', { id: parentId }, { parent: other.id }))
        .toMatchObject({ edited: 1, record: { parent: { id: other.id } } })

      const created = await parent.children.add({ name: 'First', title: 'First' })
      expect(created).toMatchObject({
        $matched: 1,
        $total: 1,
        items: [{ entity: 'CMChild', name: 'First', parent: { id: parentId }, title: 'First' }],
      })
      const firstId = identify(created.items[0] as { readonly id?: string })

      const existing = await sql.create('CMChild', { name: 'Second', title: 'Second' })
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
      expect(variadic.items.map(item => item.title).sort()).toEqual(['Fourth', 'Third'])

      const otherChild = await other.children.add({ name: 'Other child', title: 'Shared' })
      const otherChildId = identify(otherChild.items[0] as { readonly id?: string })
      expect(await parent.children.edit({ title: 'First' }, { title: 'Edited' }))
        .toMatchObject({
          $matched: 1,
          $total: 4,
          items: [{ id: firstId, title: 'Edited' }],
        })
      expect(await sql.query<{ readonly title: string }>('CMChild', {
        fields: ['title'],
        where: { id: otherChildId },
      })).toEqual([{ title: 'Shared' }])

      const removed = await parent.children.remove({ id: existingId })
      expect(removed).toMatchObject({ $matched: 1, $total: 3 })
      expect(removed.items[0]).toMatchObject({ id: existingId, title: 'Second' })
      expect(await sql.query('CMChild', { fields: ['id'], where: { id: existingId } }))
        .toEqual([{ id: existingId }])

      const cleared = await parent.children.clear()
      expect(cleared.$total).toBe(0)
      expect(cleared.items
        .map(item => ({ parent: (item.parent as { readonly id?: string }).id, title: item.title }))
        .sort((left, right) => String(left.title).localeCompare(String(right.title))))
        .toEqual([
          { parent: parentId, title: 'Edited' },
          { parent: parentId, title: 'Fourth' },
          { parent: parentId, title: 'Third' },
        ])
      expect(await sql.query<{ readonly parent: unknown }>('CMChild', {
        fields: ['parent'],
        where: { id: firstId },
      })).toEqual([{ parent: null }])
      expect(await sql.query('CMChild', { fields: ['id'], where: { id: otherChildId } }))
        .toEqual([{ id: otherChildId }])
      expired = await sql.create('CMParent', { name: 'Expired', title: 'Expired' })
    })
    if (!expired) throw new Error('Expired parent was not created')
    await expect((expired as NavigableRecord).children.add({ name: 'Late', title: 'Late' }))
      .rejects.toThrow(/after their transaction completed/u)
  })

  e2e('guards record and collection capabilities during owner elevation', async ({ database }) => {
    await database.tx(async sql => {
      const parent = await sql.create('CMParent', { name: 'CMParent', title: 'CMParent' }) as NavigableRecord
      const child = await sql.create('CMChild', { name: 'CMChild', title: 'Original' })
      const childId = identify(child)
      await parent.children.add({ name: 'Existing', title: 'Existing' })

      await preparedE2E().database.asOwner(async () => {
        await expect(child.edit({ title: 'Owner edit' }))
          .rejects.toThrow(/ordinary E2E database access|Ordinary database access/u)
        await expect(parent.children.add({ name: 'Blocked', title: 'Blocked' }))
          .rejects.toThrow(/ordinary E2E database access|Ordinary database access/u)
      })

      expect(await sql.query<{ readonly title: string }>('CMChild', {
        fields: ['title'],
        where: { id: childId },
      })).toEqual([{ title: 'Original' }])
      expect(await sql.query('CMChild', {
        fields: ['id'],
        where: { title: 'Blocked' },
      })).toEqual([])
      expect(await child.edit({ title: 'Allowed' })).toMatchObject({
        edited: 1,
        record: { title: 'Allowed' },
      })
      expect(await parent.children.add({ name: 'Allowed', title: 'Allowed' }))
        .toMatchObject({ $matched: 1 })
    })
  })

  e2e('creates, associates, edits, removes, and clears relationship-backed collections', async ({ database }) => {
    await database.tx(async sql => {
      const project = await sql.create('CMProject', { name: 'CMProject', title: 'CMProject' }) as NavigableRecord
      const projectId = identify(project)
      const ada = await sql.create('CMUser', { email: 'ada@example.com', name: 'Ada' })
      const grace = await sql.create('CMUser', { email: 'grace@example.com', name: 'Grace' })
      const linus = await sql.create('CMUser', { email: 'linus@example.com', name: 'Linus' })
      const maya = await sql.create('CMUser', { email: 'maya@example.com', name: 'Maya' })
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
      expect(await sql.query('CMUser', { fields: ['id'], where: { id: linusId } }))
        .toEqual([{ id: linusId }])
      await project.members.add({ role: 'restored', user: linusId })
      await expect(removed.items[0]?.edit({ role: 'hacked' }))
        .rejects.toThrow(/can no longer be mutated/u)
      const [restored] = await sql.query<{
        readonly memberships: Envelope<MembershipItem>,
      }>('CMProject', {
        fields: ['memberships.role', 'memberships.user'],
        where: { id: projectId },
      })
      expect(restored?.memberships.items
        .map(item => ({ role: item.role, user: item.user }))
        .sort((left, right) => left.user.localeCompare(right.user)))
        .toEqual([
          { role: 'owner', user: adaId },
          { role: 'viewer', user: graceId },
          { role: 'restored', user: linusId },
        ].sort((left, right) => left.user.localeCompare(right.user)))
      await sql.delete('CMMembership', { user: linusId })

      const duplicate = await failure(() => project.members.add(
        { role: 'restored', user: linusId },
        { role: 'duplicate', user: graceId },
      ))
      expect(duplicate.code).toBe('constraint')
      const unknownField = await failure(() => project.members.add({
        role: 'member',
        surprise: 'unknown',
        user: adaId,
      }))
      expect(unknownField).toMatchObject({ code: 'validation' })
      expect(unknownField.message).toContain('Unknown field "surprise"')
      const [persisted] = await sql.query<{
        readonly memberships: Envelope<MembershipItem>,
      }>('CMProject', {
        fields: ['memberships.role', 'memberships.user'],
        where: { id: projectId },
      })
      expect(persisted?.memberships.items
        .map(item => ({ role: item.role, user: item.user }))
        .sort((left, right) => left.user.localeCompare(right.user)))
        .toEqual([
          { role: 'owner', user: adaId },
          { role: 'viewer', user: graceId },
        ].sort((left, right) => left.user.localeCompare(right.user)))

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

      const locked = await sql.create('CMMembership', {
        project: projectId,
        role: 'locked',
        user: linusId,
      })
      expect(await project.editableMemberships.remove(locked)).toMatchObject({
        $matched: 0,
        $total: 3,
      })
      const [lockedPopulation] = await sql.query<{
        readonly memberships: Envelope<MembershipItem>,
      }>('CMProject', {
        fields: ['memberships{$limit:null}'],
        where: { id: projectId },
      })
      expect(lockedPopulation?.memberships.items
        .map(item => ({ role: item.role, user: item.user }))
        .sort((left, right) => left.user.localeCompare(right.user)))
        .toEqual([
          { role: 'owner', user: adaId },
          { role: 'viewer', user: graceId },
          { role: 'locked', user: linusId },
          { role: 'member', user: mayaId },
        ].sort((left, right) => left.user.localeCompare(right.user)))
      expect(await project.editableMemberships.edit("role == 'viewer'", {
        role: 'reviewer',
      })).toMatchObject({
        $matched: 1,
        $total: 3,
        items: [{ project: projectId, role: 'reviewer', user: graceId }],
      })

      const cleared = await project.members.clear()
      expect(cleared.$total).toBe(0)
      expect(cleared.items
        .map(item => ({ role: String(item.role), user: String(item.user) }))
        .sort((left, right) => left.user.localeCompare(right.user)))
        .toEqual([
          { role: 'owner', user: adaId },
          { role: 'reviewer', user: graceId },
          { role: 'locked', user: linusId },
          { role: 'member', user: mayaId },
        ].sort((left, right) => left.user.localeCompare(right.user)))
      expect((await sql.query<{ readonly id: string }>('CMUser', {
        fields: ['id'],
        limit: null,
        orderBy: 'email',
      })).map(user => user.id)).toEqual([adaId, graceId, linusId, mayaId])
      expect(await sql.query<{ readonly memberships: Envelope<MembershipItem> }>('CMProject', {
        fields: ['memberships.user'],
        where: { id: projectId },
      })).toMatchObject([{ memberships: { $matched: 0, $total: 0 } }])
    })
  })

  e2e('associates and removes existing records through polymorphic collections', async ({ database }) => {
    await database.tx(async sql => {
      const project = await sql.create('CMProject', { name: 'CMProject', title: 'CMProject' }) as NavigableRecord
      const image = await sql.create('CMImageAsset', { name: 'Image', title: 'Image', url: 'image.png' })
      const nested = await failure(() => project.assets.add({
        name: 'Nested',
        title: 'Nested',
        url: 'nested.png',
      }))
      expect(nested).toMatchObject({ code: 'validation' })
      expect(await sql.query('CMAsset', { fields: ['id'], limit: null })).toEqual([{ id: image.id }])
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
      expect(await sql.query('CMImageAsset', { fields: ['id'], where: { id: image.id } }))
        .toEqual([{ id: image.id }])
    })
  })

  e2e('applies endpoint predicates to the scoped relationship population', async ({ database }) => {
    await database.tx(async sql => {
      const primary = await sql.create('CMProject', { name: 'Primary', title: 'Primary' }) as NavigableRecord
      const control = await sql.create('CMProject', { name: 'Control', title: 'Control' })
      const ada = await sql.create('CMUser', {
        email: 'ada@example.com',
        manager: null,
        name: 'Ada',
        nickname: 'Ada',
      })
      const grace = await sql.create('CMUser', {
        email: 'grace@example.com',
        manager: ada,
        name: 'Grace',
        nickname: null,
      })
      const linus = await sql.create('CMUser', {
        email: 'linus@example.com',
        manager: grace,
        name: 'Linus',
        nickname: 'Linus',
      })
      const primaryId = identify(primary)
      const controlId = identify(control)
      await sql.create('CMMembership', [
        { project: primaryId, role: 'member', user: ada.id },
        { project: primaryId, role: 'member', user: grace.id },
        { project: primaryId, role: 'member', user: linus.id },
        { project: controlId, role: 'member', user: ada.id },
        { project: controlId, role: 'member', user: grace.id },
        { project: controlId, role: 'member', user: linus.id },
      ])

      const membershipItems = (items: readonly unknown[]) => items
        .map(item => {
          const record = item as { readonly role?: unknown, readonly user?: unknown }
          return { role: String(record.role), user: String(record.user) }
        })
        .sort((left, right) => left.user.localeCompare(right.user))

      const cases: readonly {
        readonly expected: readonly { readonly role: string, readonly user: string }[],
        readonly filter: MutationFilter,
        readonly role: string,
      }[] = [{
        expected: [{ role: 'admin', user: ada.id }],
        filter: "user.email == 'ada@example.com'",
        role: 'admin',
      }, {
        expected: [
          { role: 'viewer', user: grace.id },
          { role: 'viewer', user: linus.id },
        ],
        filter: {
          field: 'user.email',
          operator: Operator.Comparison.NotEqual,
          value: 'ada@example.com',
        },
        role: 'viewer',
      }, {
        expected: [
          { role: 'member', user: grace.id },
          { role: 'member', user: linus.id },
        ],
        filter: {
          filters: [{
            field: 'user.email',
            operator: Operator.Comparison.Equal,
            value: 'ada@example.com',
          }],
          operator: Operator.Logical.Not,
        },
        role: 'member',
      }, {
        expected: [{ role: 'nullable', user: grace.id }],
        filter: {
          field: 'user.nickname',
          operator: Operator.Comparison.Equal,
          value: null,
        },
        role: 'nullable',
      }, {
        expected: [{ role: 'managed', user: linus.id }],
        filter: {
          field: 'user.manager.email',
          operator: Operator.Comparison.Equal,
          value: 'grace@example.com',
        },
        role: 'managed',
      }]
      for (const predicate of cases) {
        const edited = await primary.memberships.edit(predicate.filter, {
          role: predicate.role,
        })
        expect(membershipItems(edited.items)).toEqual(membershipItems(predicate.expected))
      }
      expect(await sql.upsert('CMMembership', {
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

      const [storedPrimary] = await sql.query<{
        readonly memberships: Envelope<MembershipItem>,
      }>('CMProject', {
        fields: ['memberships.role', 'memberships.user'],
        where: { id: primaryId },
      })
      expect(membershipItems(storedPrimary?.memberships.items ?? [])).toEqual([
        { role: 'admin', user: ada.id },
        { role: 'nullable', user: grace.id },
        { role: 'owner', user: linus.id },
      ].sort((left, right) => left.user.localeCompare(right.user)))
      expect(await sql.delete('CMMembership', {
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
      }>('CMProject', {
        fields: ['memberships.role', 'memberships.user'],
        where: { id: primaryId },
      })
      expect(membershipItems(remainingPrimary?.memberships.items ?? []))
        .toEqual([{ role: 'admin', user: ada.id }])
      const [remainingControl] = await sql.query<{
        readonly memberships: Envelope<MembershipItem>,
      }>('CMProject', {
        fields: ['memberships.role', 'memberships.user'],
        where: { id: controlId },
      })
      expect(membershipItems(remainingControl?.memberships.items ?? [])).toEqual([
        { role: 'member', user: ada.id },
        { role: 'member', user: grace.id },
        { role: 'member', user: linus.id },
      ].sort((left, right) => left.user.localeCompare(right.user)))
    })
  })

  e2e('applies relationship constraints and invalid references', async ({ database }) => {
    let projectId = ''
    let adaId = ''
    await database.tx(async sql => {
      const project = await sql.create('CMProject', { name: 'CMProject', title: 'CMProject' })
      projectId = identify(project)
      const ada = await sql.create('CMUser', { email: 'ada@example.com', name: 'Ada' })
      adaId = identify(ada)
    })

    const invalidRole = await failure(() => database.create('CMMembership', {
      project: projectId,
      role: 'forbidden',
      user: adaId,
    }))
    expect(invalidRole.code).toBe('constraint')
    expect(invalidRole.message).toContain('allowedRole')

    const invalidReference = await failure(() => database.create('CMMembership', {
      project: projectId,
      role: 'member',
      user: '00000000-0000-4000-8000-000000000099',
    }))
    expect(invalidReference.code).toBe('constraint')
    expect(await database.query<{ readonly memberships: Envelope<MembershipItem> }>('CMProject', {
      fields: ['memberships.user'],
      where: { id: projectId },
    })).toMatchObject([{ memberships: { $matched: 0, $total: 0 } }])
  })

  const authorizationActor = randomUUID()

  e2e('applies restricted-actor authorization and removes only the authorized population', async ({ database }) => {
    const actor = authorizationActor
    const hidden = randomUUID()
    const hiddenProject = randomUUID()
    const editor = fixtureGraph.role('editor')
    if (!editor) throw new Error('Editor role was not loaded')
    await preparedE2E().database.asOwner(async owner => {
      await owner.sql`
        INSERT INTO "Entity" ("id", "name", "entity")
        VALUES
          (${actor}, 'Editor', 'MemberUser'),
          (${hidden}, 'Hidden', 'CRUser'),
          (${hiddenProject}, 'Hidden project', 'CRProject')
      `
      await owner.sql`
        INSERT INTO "User" ("id", "label", "email")
        VALUES (${actor}, 'Editor', 'editor@example.com')
      `
      await owner.sql`
        INSERT INTO "MemberUser" ("id")
        VALUES (${actor})
      `
      await owner.sql`
        INSERT INTO "CRProject" ("id", "title")
        VALUES (${hiddenProject}, 'Hidden project')
      `
      await owner.sql`
        INSERT INTO "CRUser" ("id", "email", "visible")
        VALUES (${hidden}, 'hidden@example.com', FALSE)
      `
      await owner.sql`
        INSERT INTO "UserRole" ("user.id", "role.id")
        VALUES (${actor}, ${editor.id})
      `
      await owner.sql`
        INSERT INTO "CRMembership" ("project.id", "user.id", "role")
        VALUES (${hiddenProject}, ${hidden}, 'removable')
      `
    })
    await database.tx(async sql => {
      const project = await sql.create('CRProject', {
        name: 'Project',
        title: 'Project',
      }) as NavigableRecord
      const projectId = identify(project)
      const removableA = await sql.create('CRUser', { email: 'a@example.com', name: 'A' })
      const fixed = await sql.create('CRUser', { email: 'fixed@example.com', name: 'Fixed' })
      const removableB = await sql.create('CRUser', { email: 'b@example.com', name: 'B' })
      await project.members.add(
        { role: 'removable', user: identify(removableA) },
        { role: 'fixed', user: identify(fixed) },
        { role: 'removable', user: identify(removableB) },
      )
      expect(await sql.delete('CRMembership', {
        field: 'user.email',
        operator: Operator.Comparison.Equal,
        value: 'hidden@example.com',
      })).toEqual({ deleted: 0 })
      expect(await sql.delete('CRMembership', {
        field: 'user.email',
        operator: Operator.Comparison.Equal,
        value: 'fixed@example.com',
      })).toEqual({ deleted: 0 })
      expect(await sql.query<{ readonly memberships: Envelope<MembershipItem> }>('CRProject', {
        fields: ['memberships.user'],
        where: { id: projectId },
      })).toMatchObject([{ memberships: { $matched: 3, $total: 3 } }])
      expect(await sql.delete('CRMembership', {
        field: 'user.email',
        operator: Operator.Comparison.Equal,
        value: 'a@example.com',
      })).toEqual({ deleted: 1 })

      const cleared = await project.members.clear()
      expect(cleared).toMatchObject({ $matched: 1, $total: 1 })
      expect(cleared.items).toMatchObject([{ role: 'removable' }])
      expect(await sql.query<{ readonly memberships: Envelope<MembershipItem> }>('CRProject', {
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
        FROM "CRMembership"
        WHERE "user.id" = ${hidden}
      `
      expect(remainingHidden?.count).toBe(1)
    })
  }, { actor: authorizationActor })

  e2e('rewrites multi-row composite identities without disturbing unaffected relationships', async ({ database }) => {
    await database.tx(async sql => {
      const source = await sql.create('CMProject', { name: 'Source', title: 'Source' })
      const target = await sql.create('CMProject', { name: 'Target', title: 'Target' })
      const users = [
        await sql.create('CMUser', { email: 'rewrite-a@example.com', name: 'Rewrite A' }),
        await sql.create('CMUser', { email: 'rewrite-b@example.com', name: 'Rewrite B' }),
        await sql.create('CMUser', { email: 'rewrite-c@example.com', name: 'Rewrite C' }),
      ]
      const sourceId = identify(source)
      const targetId = identify(target)
      expect(await sql.create('CMMembership', [
        { project: sourceId, role: 'member', user: users[0] },
        { project: sourceId, role: 'member', user: users[1] },
        { project: targetId, role: 'member', user: users[2] },
      ])).toEqual({ created: 3 })

      expect(await sql.edit(
        'CMMembership',
        { project: sourceId },
        { project: targetId, role: 'moved' },
      )).toMatchObject({ edited: 2 })

      expect(await sql.edit(
        'CMMembership',
        {
          filters: [
            { field: 'project', operator: Operator.Comparison.Equal, value: targetId },
            { field: 'role', operator: Operator.Comparison.Equal, value: 'moved' },
          ],
          operator: Operator.Logical.And,
        },
        { role: 'final' },
      )).toMatchObject({ edited: 2 })

      const persisted = await sql.query<{
        readonly id: string,
        readonly memberships: Envelope<MembershipItem>,
      }>('CMProject', {
        fields: ['id', 'memberships.project', 'memberships.role', 'memberships.user'],
        where: {
          filters: [
            { field: 'id', operator: Operator.Comparison.Equal, value: sourceId },
            { field: 'id', operator: Operator.Comparison.Equal, value: targetId },
          ],
          operator: Operator.Logical.Or,
        },
      })
      const byProject = new Map(persisted.map(row => [row.id, row.memberships]))
      expect(byProject.get(sourceId)).toMatchObject({ $matched: 0, $total: 0 })
      expect(byProject.get(targetId)?.items
        .map(item => ({ role: item.role, user: item.user }))
        .sort((left, right) => left.user.localeCompare(right.user)))
        .toEqual([
          { role: 'final', user: users[0]?.id as string },
          { role: 'final', user: users[1]?.id as string },
          { role: 'member', user: users[2]?.id as string },
        ].sort((left, right) => left.user.localeCompare(right.user)))
    })
  })

  const unauthorizedActor = randomUUID()

  e2e('returns zero when an entire relationship update population is unauthorized', async ({ database }) => {
    const actor = unauthorizedActor
    const projectId = randomUUID()
    const userA = randomUUID()
    const userB = randomUUID()
    await preparedE2E().database.asOwner(async owner => {
      await owner.sql`
        INSERT INTO "Entity" ("id", "name", "entity")
        VALUES
          (${actor}, 'Viewer', 'MemberUser'),
          (${projectId}, 'Unauthorized', 'CRProject'),
          (${userA}, 'A', 'CRUser'),
          (${userB}, 'B', 'CRUser')
      `
      await owner.sql`
        INSERT INTO "User" ("id", "label", "email")
        VALUES (${actor}, 'Viewer', 'viewer@example.com')
      `
      await owner.sql`
        INSERT INTO "MemberUser" ("id")
        VALUES (${actor})
      `
      await owner.sql`
        INSERT INTO "CRUser" ("id", "email")
        VALUES
          (${userA}, 'a@example.com'),
          (${userB}, 'b@example.com')
      `
      await owner.sql`
        INSERT INTO "CRProject" ("id", "title")
        VALUES (${projectId}, 'Unauthorized')
      `
      await owner.sql`
        INSERT INTO "CRMembership" ("project.id", "user.id", "role")
        VALUES
          (${projectId}, ${userA}, 'member'),
          (${projectId}, ${userB}, 'member')
      `
    })
    expect(await database.edit('CRMembership', { project: projectId }, { role: 'viewer' }))
      .toEqual({ edited: 0 })

    await database.tx(async sql => {
      const edited = await sql.edit('CRProject', { id: projectId }, { title: 'Unauthorized' })
      const memberships = (edited.record as NavigableRecord | undefined)?.memberships
      if (memberships === undefined) throw new Error('Project record lost its memberships')
      expect(await memberships.edit({}, { role: 'viewer' })).toMatchObject({
        $matched: 0,
        items: [],
      })
    })
  }, { actor: unauthorizedActor })

  e2e('rolls back the complete operation when an authorized row fails to write', async ({ database }) => {
    await preparedE2E().database.asOwner(async setup => {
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
        BEFORE UPDATE ON "CMMembership"
        FOR EACH ROW EXECUTE FUNCTION "basis_skip_membership_update"()
      `).simple()
    })
    await database.tx(async sql => {
      const project = await sql.create('CMProject', { name: 'Partial', title: 'Partial' })
      const keep = await sql.create('CMUser', { email: 'keep@example.com', name: 'Keep' })
      const skip = await sql.create('CMUser', { email: 'skip@example.com', name: 'Skip' })
      await sql.create('CMMembership', [
        { project: project.id, role: 'keep', user: keep.id },
        { project: project.id, role: 'skip', user: skip.id },
      ])
      const failed = await failure(() => sql.edit(
        'CMMembership',
        { project: project.id },
        { role: 'viewer' },
      ))
      expect(failed.code).toBe('authorization')
      expect(failed.message).toContain('not authorized for update')
      const [row] = await sql.query<{
        readonly memberships: Envelope<MembershipItem>,
      }>('CMProject', {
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
  })

})
