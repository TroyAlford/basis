import { describe, expect, test } from 'bun:test'
import { collectionSqlRelation } from './CollectionSql'
import { compileEntityQuery } from './Database'
import { collectionIdentity, collectionTarget, EntityDefinitions } from './EntityDefinitions'

const definitions = EntityDefinitions.load(JSON.stringify({
  entities: [
    {
      fields: [
        { field: 'id', format: 'UUID' },
        {
          cardinality: 'Many',
          field: 'cardsByDeck',
          inverse: 'deck',
          target: 'Card',
          type: 'Inverse',
        },
        {
          field: 'entries',
          target: 'DeckCardPrinting',
          type: 'Collection',
          via: 'DeckCardPrinting[deck = @]',
        },
        {
          field: 'largeEntries',
          target: 'DeckCardPrinting',
          type: 'Collection',
          via: 'DeckCardPrinting[deck = @ $and quantity > 3]',
        },
        {
          field: 'cards',
          target: 'Card',
          type: 'Collection',
          via: 'DeckCardPrinting[deck = @ $and quantity > 3].card',
        },
        {
          field: 'printings',
          target: 'Printing',
          type: 'Collection',
          via: 'entries.printing',
        },
        {
          field: 'memberCards',
          target: 'Card',
          type: 'Collection',
          via: 'DeckMember[deck = @].card',
        },
      ],
      name: 'Deck',
    },
    {
      fields: [
        { field: 'id', format: 'UUID' },
        { field: 'deck', inverse: 'cardsByDeck', target: 'Deck', type: 'Entity' },
      ],
      name: 'Card',
    },
    { fields: [{ field: 'id', format: 'UUID' }], name: 'Printing' },
  ],
  relationships: [{
    between: [
      { field: 'deck', target: 'Deck' },
      { field: 'card', target: 'Card' },
      { field: 'printing', target: 'Printing' },
    ],
    fields: [{ field: 'quantity', type: 'Number' }],
    name: 'DeckCardPrinting',
  }, {
    between: [
      { field: 'deck', inverse: 'memberRecords', target: 'Deck' },
      { field: 'card', target: 'Card' },
    ],
    fields: [{ field: 'label', type: 'String' }],
    name: 'DeckMember',
  }],
}))

const deck = definitions.entity('Deck')
if (!deck) throw new Error('missing Deck entity')

/**
 * Resolve one Deck collection into its canonical relation.
 * @param name - Collection navigation name.
 * @returns The resolved relation.
 */
function relation(name: string) {
  const collection = deck?.collections.find(candidate => candidate.name === name)
  if (!collection) throw new Error(`missing collection "${name}"`)
  return collection
}

describe('CollectionRelation', () => {
  test('derives relationship navigations only for named inverse endpoints', () => {
    const names = deck.collections.map(collection => collection.name)
    expect(names).toEqual(expect.arrayContaining([
      'cardsByDeck',
      'memberRecords',
      'entries',
      'largeEntries',
      'cards',
      'printings',
      'memberCards',
    ]))
    expect(names).toHaveLength(7)
  })

  test('uses the complete endpoint tuple for records and entity ids for projected targets', () => {
    const entries = relation('entries')
    expect(collectionIdentity(entries)).toEqual(['deck', 'card', 'printing'])
    expect(collectionTarget(entries, name => definitions.entity(name)).name).toBe('DeckCardPrinting')
    for (const [name, target] of [
      ['cards', 'Card'],
      ['printings', 'Printing'],
      ['cardsByDeck', 'Card'],
      ['memberRecords', 'Card'],
    ] as const) {
      const collection = relation(name)
      expect(collectionIdentity(collection)).toEqual(['id'])
      expect(collectionTarget(collection, value => definitions.entity(value)).name).toBe(target)
    }
  })

  test('lowers a relationship-derived relation through the shared SQL adapter', () => {
    const sql = collectionSqlRelation(definitions, relation('memberRecords'), '"deck"."id"', {
      relationship: 'edge',
      root: 'root',
      target: 'card',
    })
    expect(sql).toEqual({
      condition: '"edge"."deck.id" = "deck"."id"',
      ownerId: '"edge"."deck.id"',
      relation: '"DeckMember" "edge" JOIN "Card" "card" ' +
        'ON "card"."id" = "edge"."card.id" JOIN "Entity" "root" ON "root"."id" = "card"."id"',
      relationshipAlias: 'edge',
      rootAlias: 'root',
      targetAlias: 'card',
    })
  })

  test('lowers an entity-projected collection with authored predicates', () => {
    const sql = collectionSqlRelation(definitions, relation('cards'), '"deck"."id"', {
      relationship: 'edge',
      root: 'root',
      target: 'card',
    })
    expect(sql).toEqual({
      condition: '"edge"."deck.id" = "deck"."id"',
      ownerId: '"edge"."deck.id"',
      predicate: { sql: 'COALESCE("edge"."quantity" > $1, FALSE)', values: [3] },
      relation: '"DeckCardPrinting" "edge" JOIN "Card" "card" ' +
        'ON "card"."id" = "edge"."card.id" JOIN "Entity" "root" ON "root"."id" = "card"."id"',
      relationshipAlias: 'edge',
      rootAlias: 'root',
      targetAlias: 'card',
    })
  })

  test('lowers a record collection with composite identity and authored predicates', () => {
    const sql = collectionSqlRelation(definitions, relation('largeEntries'), '"deck"."id"', {
      relationship: 'edge',
      root: 'root',
      target: 'target',
    })
    expect(sql).toEqual({
      condition: '"edge"."deck.id" = "deck"."id"',
      ownerId: '"edge"."deck.id"',
      predicate: { sql: 'COALESCE("edge"."quantity" > $1, FALSE)', values: [3] },
      relation: '"DeckCardPrinting" "edge"',
      relationshipAlias: 'edge',
    })
  })

  test('lowers a record collection without an entity root', () => {
    const sql = collectionSqlRelation(definitions, relation('entries'), '"deck"."id"', {
      relationship: 'edge',
      root: 'root',
      target: 'target',
    })
    expect(sql).toEqual({
      condition: '"edge"."deck.id" = "deck"."id"',
      ownerId: '"edge"."deck.id"',
      relation: '"DeckCardPrinting" "edge"',
      relationshipAlias: 'edge',
    })
  })

  test('projects unambiguous relationship properties on an Entity collection', () => {
    const compiled = compileEntityQuery(definitions, 'Deck', {
      fields: ['id', 'memberCards.label'],
    })
    expect(compiled.sql).toContain('json_build_object')
    expect(compiled.sql).toContain('"label"')
  })

  test('rejects ambiguous relationship-owned projection on an Entity collection', () => {
    expect(() => compileEntityQuery(definitions, 'Deck', {
      fields: ['id', 'cards.deckCardPrinting.quantity'],
    })).toThrow('cannot project relationship-owned field')
  })

  test('binds authored via predicates only where they are emitted', () => {
    const compiled = compileEntityQuery(definitions, 'Deck', {
      fields: ['id'],
      where: 'largeEntries $contains (quantity < 10)',
    })
    const placeholders = new Set(
      [...compiled.sql.matchAll(/\$(\d+)/gu)].map(match => Number(match[1])),
    )
    expect(placeholders.size).toBe(compiled.values.length)
    expect(compiled.values.filter(value => value === 3)).toHaveLength(1)
    expect(compiled.values.filter(value => value === 10)).toHaveLength(1)
  })

  test('rejects adversarial ordering identifiers', () => {
    expect(() => compileEntityQuery(definitions, 'Deck', {
      fields: ['id', 'entries{$orderBy:quantity; DROP TABLE "Deck"; --}'],
    })).toThrow()
    expect(() => compileEntityQuery(definitions, 'Deck', {
      fields: ['id'],
      orderBy: 'id; DROP TABLE "Deck"; --',
    })).toThrow()
  })
})
