import { describe, expect } from 'bun:test'
import { e2e } from '../../testing'
import { preparedE2E } from '../../testing/e2eEnvironment'

const person = '00000000-0000-4000-8000-000000000d01'
const profile = '00000000-0000-4000-8000-000000000d02'
const itemOne = '00000000-0000-4000-8000-000000000d03'
const itemTwo = '00000000-0000-4000-8000-000000000d04'
const owner = '00000000-0000-4000-8000-000000000d05'
const other = '00000000-0000-4000-8000-000000000d06'

interface Collection {
  readonly $matched: number,
  readonly $total: number,
  readonly items: readonly { readonly id: string, readonly label: string }[],
}

describe('inverse reference identity', () => {
  e2e('uses the resolved inverse target identity for nested collections', async ({ database }) => {
    await preparedE2E().database.asOwner(async ownerDatabase => {
      await ownerDatabase.create('InverseUser', [
        { id: owner, label: 'Owner', name: 'Owner' },
        { id: other, label: 'Other', name: 'Other' },
      ])
      await ownerDatabase.create('InversePerson', { id: person, label: 'Person', name: 'Person' })
      await ownerDatabase.create('InverseProfile', {
        id: profile,
        label: 'Profile',
        name: 'Profile',
        owner,
        person,
      })
      await ownerDatabase.create('InverseItem', [
        { id: itemOne, label: 'Item One', name: 'Item One', owner, profile },
        { id: itemTwo, label: 'Item Two', name: 'Item Two', owner, profile },
        { id: '00000000-0000-4000-8000-000000000d07', label: 'Denied', name: 'Denied', owner: other, profile },
      ])
    })

    const rows = await database.query<{
      readonly id: string,
      readonly profile?: { readonly id: string, readonly items: Collection },
    }>('InversePerson', {
      fields: ['id', 'profile.id', 'profile.items{$limit:1}', 'profile.items.label'],
      where: { id: person },
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.profile?.id).toBe(profile)
    expect(rows[0]?.profile?.items.items.map(item => item.id)).toEqual([itemOne])
    expect(rows[0]?.profile?.items.$matched).toBe(2)
    expect(rows[0]?.profile?.items.$total).toBe(2)
    const offset = await database.query<{
      readonly profile?: { readonly items: Collection },
    }>('InversePerson', {
      fields: ['id', 'profile.items{$limit:1,$offset:1}', 'profile.items.label'],
      where: { id: person },
    })
    expect(offset[0]?.profile?.items.items.map(item => item.id)).toEqual([itemTwo])
    expect(offset[0]?.profile?.items.$matched).toBe(2)
    expect(offset[0]?.profile?.items.$total).toBe(2)
  }, { actor: owner })
})
