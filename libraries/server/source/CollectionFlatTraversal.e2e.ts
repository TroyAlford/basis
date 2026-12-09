import { describe, expect } from 'bun:test'
import { e2e } from '../../testing'

const a = '00000000-0000-4000-8000-000000000a01'
const b = '00000000-0000-4000-8000-000000000a02'
const c = '00000000-0000-4000-8000-000000000a03'

describe('flat collection traversal direction', () => {
  e2e('does not reuse an outgoing source for the reverse navigation', async ({ database }) => {
    await database.create('TraversalPerson', [
      { id: a, label: 'A', name: 'A' },
      { id: b, label: 'B', name: 'B' },
      { id: c, label: 'C', name: 'C' },
    ])
    await database.sql`
      INSERT INTO "TraversalFollow" ("follower.id", "followed.id")
      VALUES (${a}, ${b}), (${c}, ${a})
    `

    const rows = await database.query<{
      readonly followers: { readonly items: readonly { readonly label: string }[] },
      readonly following: { readonly items: readonly { readonly label: string }[] },
    }>('TraversalPerson', {
      fields: [
        'id',
        'following{$limit:null}',
        'following.label',
        'followers{$limit:null}',
        'followers.label',
      ],
      where: { id: a },
    })

    expect(rows).toHaveLength(1)
    expect(rows[0]?.following.items.map(person => person.label)).toEqual(['B'])
    expect(rows[0]?.followers.items.map(person => person.label)).toEqual(['C'])
  })
})
