import { expect } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { e2e } from '../../testing'

const deck = randomUUID()
const p1 = randomUUID()
const p2 = randomUUID()
const p3 = randomUUID()

e2e('evaluates independently filtered uses of one collection navigation', async ({ database }) => {
  await database.create('FilterDeck', { id: deck, name: 'Filter Deck' })
  await database.create('FilterPrinting', [
    { enabled: false, id: p1, name: 'P1', title: 'A' },
    { enabled: true, id: p2, name: 'P2', title: 'B' },
    { enabled: true, id: p3, name: 'P3', title: 'A' },
  ])
  await database.sql`
    INSERT INTO "FilterDeckPrinting" ("deck.id", "printing.id", "quantity")
    VALUES
      (${deck}, ${p1}, 1),
      (${deck}, ${p2}, 1),
      (${deck}, ${p3}, 1)
  `

  const [row] = await database.query<{
    printings: {
      $matched: number,
      $total: number,
      items: { id: string, title: string }[],
    },
  }>('FilterDeck', {
    fields: ['id', "printings[title = 'A']{$limit:null}", 'printings.title'],
    where: 'printings $contains (enabled = true)',
  })
  expect(row?.printings.$matched).toBe(2)
  expect(row?.printings.$total).toBe(3)
  expect(row?.printings.items.map(item => item.id).sort()).toEqual([p1, p3].sort())
})
