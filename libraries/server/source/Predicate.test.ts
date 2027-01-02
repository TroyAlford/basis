import { describe, expect, test } from 'bun:test'
import { FieldType } from '../../utilities/query/FieldType'
import { Operator } from '../../utilities/query/Operator'
import type { CollectionFilter, ComparisonFilter, Filter, LogicalFilter } from '../../utilities/query/ScalarPredicate'
import { EntityDefinitions } from './EntityDefinitions'
import type { CollectionResolver } from './Predicate'
import { Predicate } from './Predicate'
import { QueryNormalizer } from './QueryNormalizer'

const definitions = EntityDefinitions.load(JSON.stringify({
  entities: [{
    fields: [
      { field: 'id', format: 'UUID' },
      { field: 'active', type: 'Boolean' },
      { field: 'publishedAt', type: 'Timestamp' },
      { field: 'dueOn', type: 'Date' },
      { field: 'kind', type: 'String' },
      { enum: 'Kind', field: 'label', type: 'Enum' },
      { field: 'operator', type: 'String' },
      { field: 'score', type: 'Number' },
      { field: 'title', type: 'String' },
    ],
    name: 'Note',
  }],
  enums: {
    Kind: {
      beta: 'Beta.',
      gamma: 'Gamma.',
    },
  },
}))

const entity = definitions.entity('Note')
if (!entity) throw new Error('missing Note entity')

const collectionDefinitions = EntityDefinitions.load(JSON.stringify({
  entities: [
    {
      fields: [
        { field: 'id', format: 'UUID' },
        {
          cardinality: 'Many',
          field: 'pets',
          inverse: 'owner',
          target: 'Pet',
          type: 'Inverse',
        },
      ],
      name: 'User',
    },
    {
      fields: [
        { field: 'id', format: 'UUID' },
        { field: 'title', type: 'String' },
        { field: 'tags', items: { type: 'String' }, type: 'Array' },
        { field: 'payload', type: 'JSON' },
        { field: 'owner', inverse: 'pets', target: 'User', type: 'Entity' },
      ],
      name: 'Pet',
    },
  ],
}))
const collectionUser = collectionDefinitions.entity('User')
const valuePet = collectionDefinitions.entity('Pet')
if (!collectionUser) throw new Error('missing User entity')
if (!valuePet) throw new Error('missing Pet entity')

/**
 * Resolve one collection navigation for predicate tests.
 * @param name - Collection navigation name.
 * @returns Related-item field resolver, or undefined.
 */
const collection: CollectionResolver = name => {
  const navigation = collectionUser.collections.find(candidate => candidate.name === name)
  if (!navigation) return undefined
  const target = collectionDefinitions.entity(navigation.target)
  if (!target) throw new Error(`missing ${navigation.target} entity`)
  return {
    definition: target,
    field: fieldName => {
      const field = target.effectiveFields.find(candidate => candidate.name === fieldName)
      if (
        !field
        || field.type === FieldType.Entity
        || field.type === FieldType.Array
        || field.type === FieldType.JSON
      ) {
        throw new Error(`unknown scalar field ${fieldName}`)
      }
      return field
    },
  }
}

/**
 * Normalize a collection where input with the test resolver.
 * @param input - Filter input.
 * @returns The normalized filter.
 */
function normalizeCollection(input: Readonly<Record<string, unknown>>): Filter | null {
  return Predicate.normalize(collectionUser, input, name => Predicate.field(collectionUser, name), collection)
}

/**
 * Require a collection filter.
 * @param filter - Filter candidate.
 * @returns The collection filter.
 */
function collectionFilter(filter: Filter | null): CollectionFilter {
  if (!filter || !('filters' in filter) || !('field' in filter)) {
    throw new Error('expected collection filter')
  }
  return filter
}

/**
 * Normalize where input for the test entity.
 * @param input - Filter input.
 * @returns The normalized filter.
 */
function normalize(input: Readonly<Record<string, unknown>>): Filter | null {
  return Predicate.normalize(entity, input)
}

/**
 * Require a logical filter.
 * @param filter - Filter candidate.
 * @returns The logical filter.
 */
function logical(filter: Filter | null): LogicalFilter {
  if (!filter || !('filters' in filter) || 'field' in filter) {
    throw new Error('expected logical filter')
  }
  return filter
}

/**
 * Require a comparison filter.
 * @param filter - Filter candidate.
 * @returns The comparison filter.
 */
function comparison(filter: Filter): ComparisonFilter {
  if ('filters' in filter) throw new Error('expected comparison filter')
  return filter
}

describe('Predicate.normalize', () => {
  test('turns single-field shorthand into an Equal comparison', () => {
    expect(normalize({ score: 5 })).toEqual({
      field: 'score',
      operator: Operator.Comparison.Equal,
      value: 5,
    })
  })

  test('normalizes an explicit comparison node', () => {
    expect(normalize({
      field: 'score',
      operator: Operator.Comparison.GreaterThanOrEqual,
      value: 5,
    })).toEqual({
      field: 'score',
      operator: Operator.Comparison.GreaterThanOrEqual,
      value: 5,
    })
  })

  test('preserves explicit And filters and their order', () => {
    const filter = logical(normalize({
      filters: [
        { field: 'score', operator: Operator.Comparison.GreaterThanOrEqual, value: 5 },
        { field: 'score', operator: Operator.Comparison.LessThan, value: 10 },
      ],
      operator: Operator.Logical.And,
    }))

    expect(filter.operator).toBe(Operator.Logical.And)
    expect(filter.filters.map(child => comparison(child).operator)).toEqual([
      Operator.Comparison.GreaterThanOrEqual,
      Operator.Comparison.LessThan,
    ])
  })

  test('preserves nested And groups', () => {
    const filter = logical(normalize({
      filters: [
        {
          filters: [{ score: 1 }, { title: 'nested' }],
          operator: Operator.Logical.And,
        },
        { active: true },
      ],
      operator: Operator.Logical.And,
    }))

    expect(filter.filters[0] && 'filters' in filter.filters[0]).toBe(true)
    expect(logical(filter.filters[0] ?? null).filters).toHaveLength(2)
  })

  test('allows shorthand leaves inside explicit And filters', () => {
    expect(normalize({
      filters: [{ score: 5 }, { title: 'Hello' }],
      operator: Operator.Logical.And,
    })).toEqual({
      filters: [
        { field: 'score', operator: Operator.Comparison.Equal, value: 5 },
        { field: 'title', operator: Operator.Comparison.Equal, value: 'Hello' },
      ],
      operator: Operator.Logical.And,
    })
  })

  test('uses null equality without inspecting the value', () => {
    expect(normalize({ score: null })).toEqual({
      field: 'score',
      operator: Operator.Comparison.Equal,
      value: null,
    })
  })

  test('treats Date values as scalar equality operands', () => {
    const publishedAt = new Date('2026-01-02T03:04:05.000Z')
    expect(normalize({ publishedAt })).toEqual({
      field: 'publishedAt',
      operator: Operator.Comparison.Equal,
      value: publishedAt,
    })
  })

  test('does not reinterpret an operator-looking object as comparison syntax', () => {
    const value = { [Operator.Comparison.GreaterThanOrEqual]: 5 }
    expect(normalize({ score: value })).toEqual({
      field: 'score',
      operator: Operator.Comparison.Equal,
      value,
    })
  })

  test('supports a field named operator through the explicit form', () => {
    expect(normalize({
      field: 'operator',
      operator: Operator.Comparison.Equal,
      value: 'and',
    })).toEqual({
      field: 'operator',
      operator: Operator.Comparison.Equal,
      value: 'and',
    })
  })

  test('returns null for an empty where expression', () => {
    expect(normalize({})).toBeNull()
  })

  test('rejects multiple shorthand fields instead of implying And', () => {
    expect(() => normalize({ score: 1, title: 'Hello' })).toThrow(
      'Query shorthand must contain exactly one field; use Operator.Logical.And with filters for multiple conditions',
    )
  })

  test('normalizes NotEqual into Not(Equal)', () => {
    expect(normalize({ field: 'score', operator: Operator.Comparison.NotEqual, value: 5 })).toEqual({
      filters: [{ field: 'score', operator: Operator.Comparison.Equal, value: 5 }],
      operator: Operator.Logical.Not,
    })
    expect(normalize({ field: 'score', operator: Operator.Comparison.NotEqual, value: null })).toEqual({
      filters: [{ field: 'score', operator: Operator.Comparison.Equal, value: null }],
      operator: Operator.Logical.Not,
    })
  })

  test('normalizes Between into an inclusive And range', () => {
    expect(normalize({
      field: 'score',
      operator: Operator.Comparison.Between,
      values: [3, 6],
    })).toEqual({
      filters: [
        { field: 'score', operator: Operator.Comparison.GreaterThanOrEqual, value: 3 },
        { field: 'score', operator: Operator.Comparison.LessThanOrEqual, value: 6 },
      ],
      operator: Operator.Logical.And,
    })
    expect(normalize({
      field: 'score',
      operator: Operator.Comparison.Between,
      values: [3, null],
    })).toEqual({
      field: 'score',
      operator: Operator.Comparison.GreaterThanOrEqual,
      value: 3,
    })
    expect(normalize({
      field: 'score',
      operator: Operator.Comparison.Between,
      values: [null, 6],
    })).toEqual({
      field: 'score',
      operator: Operator.Comparison.LessThanOrEqual,
      value: 6,
    })
    expect(() => normalize({
      field: 'score',
      operator: Operator.Comparison.Between,
      values: [null, null],
    })).toThrow('Between requires at least one non-null bound')
    expect(() => normalize({
      field: 'score',
      operator: Operator.Comparison.Between,
      values: [1],
    })).toThrow('exactly two values')
  })

  test('normalizes Empty for string fields', () => {
    expect(normalize({ field: 'title', operator: Operator.Comparison.Empty })).toEqual({
      filters: [
        { field: 'title', operator: Operator.Comparison.Equal, value: null },
        { field: 'title', operator: Operator.Comparison.Equal, value: '' },
      ],
      operator: Operator.Logical.Or,
    })
    expect(() => normalize({ field: 'score', operator: Operator.Comparison.Empty }))
      .toThrow('Query operator "$empty" is not valid for field "Note.score"')
  })

  test('normalizes Or and unary Not', () => {
    expect(normalize({
      filters: [
        { field: 'score', operator: Operator.Comparison.NotEqual, value: 5 },
        { field: 'title', operator: Operator.Comparison.Empty },
      ],
      operator: Operator.Logical.Or,
    })).toEqual({
      filters: [
        {
          filters: [{ field: 'score', operator: Operator.Comparison.Equal, value: 5 }],
          operator: Operator.Logical.Not,
        },
        {
          filters: [
            { field: 'title', operator: Operator.Comparison.Equal, value: null },
            { field: 'title', operator: Operator.Comparison.Equal, value: '' },
          ],
          operator: Operator.Logical.Or,
        },
      ],
      operator: Operator.Logical.Or,
    })
    expect(normalize({
      filters: [{ field: 'score', operator: Operator.Comparison.Equal, value: 5 }],
      operator: Operator.Logical.Not,
    })).toEqual({
      filters: [{ field: 'score', operator: Operator.Comparison.Equal, value: 5 }],
      operator: Operator.Logical.Not,
    })
    expect(() => normalize({ filters: [], operator: Operator.Logical.Not }))
      .toThrow('requires exactly one filter')
    expect(() => normalize({
      filters: [{ score: 1 }, { score: 2 }],
      operator: Operator.Logical.Not,
    })).toThrow('requires exactly one filter')
  })

  test('rejects unknown fields and operators', () => {
    expect(() => normalize({ missing: 1 })).toThrow('Unknown field "Note.missing"')
    expect(() => normalize({ field: 'score', operator: '$xor', value: 1 }))
      .toThrow('Query operator "$xor" is not supported')
  })

  test('rejects malformed explicit nodes', () => {
    expect(() => normalize({ field: 'score', operator: Operator.Comparison.Equal }))
      .toThrow('requires exactly operator, field, value')
    expect(() => normalize({ extra: true, field: 'score', operator: Operator.Comparison.Equal, value: 1 }))
      .toThrow('requires exactly operator, field, value')
    expect(() => normalize({ filters: [], operator: Operator.Logical.And }))
      .toThrow('requires a non-empty filters array')
    expect(() => normalize({ filters: [], operator: Operator.Logical.Or }))
      .toThrow('requires a non-empty filters array')
    expect(() => normalize({ filters: [{}], operator: Operator.Logical.And }))
      .toThrow('filters must be non-empty objects')
    expect(() => normalize({
      field: 'title',
      operator: Operator.Comparison.Empty,
      value: 'ignored',
    })).toThrow('requires exactly operator, field')
  })

  test('normalizes shared JSON children and rejects cyclic operands', () => {
    const shared = Object.fromEntries([['z', 1], ['a', 2]])
    const normalized = Predicate.normalize(valuePet, {
      field: 'payload',
      operator: Operator.Comparison.Contains,
      value: [shared, shared],
    })
    expect(normalized).toEqual({
      field: 'payload',
      operator: Operator.Comparison.Contains,
      value: [{ a: 2, z: 1 }, { a: 2, z: 1 }],
    })
    const cyclic: unknown[] = []
    cyclic.push(cyclic)
    expect(() => Predicate.normalize(valuePet, {
      field: 'payload',
      operator: Operator.Comparison.Contains,
      value: cyclic,
    })).toThrow('JSON operands cannot be cyclic')
  })

  test('normalizes native Array and JSON operands by field type', () => {
    expect(Predicate.normalize(valuePet, {
      field: 'tags',
      operator: Operator.Comparison.Contains,
      value: 'urgent',
    })).toEqual({
      field: 'tags',
      operator: Operator.Comparison.Contains,
      value: ['urgent'],
    })
    expect(Predicate.normalize(valuePet, {
      field: 'tags',
      operator: Operator.Comparison.Overlaps,
      value: ['urgent', 'important'],
    })).toEqual({
      field: 'tags',
      operator: Operator.Comparison.Overlaps,
      value: ['urgent', 'important'],
    })
    expect(Predicate.normalize(valuePet, {
      field: 'tags',
      operator: Operator.Comparison.Empty,
    })).toEqual({ field: 'tags', operator: Operator.Comparison.Empty, value: null })
    expect(Predicate.normalize(valuePet, {
      field: 'tags',
      operator: Operator.Comparison.Equal,
      value: ['b', 'a'],
    })).toEqual({ field: 'tags', operator: Operator.Comparison.Equal, value: ['b', 'a'] })
    expect(Predicate.normalize(valuePet, {
      field: 'tags',
      operator: Operator.Comparison.SequenceEqual,
      value: ['b', 'a'],
    })).toEqual({ field: 'tags', operator: Operator.Comparison.SequenceEqual, value: ['b', 'a'] })
    expect(Predicate.normalize(valuePet, {
      field: 'payload',
      operator: Operator.Comparison.Contains,
      value: { kind: 'note' },
    })).toEqual({
      field: 'payload',
      operator: Operator.Comparison.Contains,
      value: { kind: 'note' },
    })
    expect(() => Predicate.normalize(valuePet, {
      field: 'tags',
      operator: Operator.Comparison.Contains,
      value: [null],
    })).toThrow('cannot contain null')
    expect(() => Predicate.normalize(valuePet, {
      field: 'payload',
      operator: Operator.Comparison.Equal,
      value: {},
    })).toThrow('not valid for field')
  })

  test('normalizes collection contains, independent requirements, universal, and empty', () => {
    const title = { field: 'title', operator: Operator.Comparison.Equal, value: 'Ada' }
    expect(collectionFilter(normalizeCollection({
      field: 'pets',
      filters: [title],
      operator: Operator.Comparison.Contains,
    }))).toEqual({
      field: 'pets',
      filters: [title],
      operator: Operator.Comparison.Contains,
    })
    expect(collectionFilter(normalizeCollection({
      field: 'pets',
      filters: [title, { field: 'title', operator: Operator.Comparison.Equal, value: 'Grace' }],
      operator: Operator.Comparison.Contains,
    }))).toEqual({
      field: 'pets',
      filters: [title, { field: 'title', operator: Operator.Comparison.Equal, value: 'Grace' }],
      operator: Operator.Comparison.Contains,
    })
    expect(collectionFilter(normalizeCollection({
      field: 'pets',
      filters: [{ filters: [title], operator: Operator.Logical.And }],
      operator: Operator.Comparison.Contains,
    }))).toEqual({
      field: 'pets',
      filters: [{ filters: [title], operator: Operator.Logical.And }],
      operator: Operator.Comparison.Contains,
    })
    expect(normalizeCollection({ field: 'pets', operator: Operator.Comparison.Empty })).toEqual({
      field: 'pets',
      filters: [],
      operator: Operator.Comparison.Empty,
    })
    expect(normalizeCollection({ field: 'pets', filters: [title], operator: Operator.Collection.All }))
      .toEqual(Predicate.universal('pets', [title]))
    expect(() => normalizeCollection({ field: 'pets', filters: [], operator: Operator.Collection.All }))
      .toThrow('non-empty filters')
    expect(() => normalizeCollection({
      field: 'pets',
      filters: [title, title],
      operator: Operator.Collection.All,
    })).toThrow('exactly one member predicate')
    expect(() => normalizeCollection({
      field: 'pets',
      operator: Operator.Comparison.Equal,
      value: null,
    })).toThrow('not valid for collection navigation')
  })

  test('normalizes actor-presence predicates through the canonical engine', () => {
    expect(Predicate.normalize(entity, {
      field: '$me',
      operator: Operator.Comparison.Equal,
      value: null,
    })).toEqual({ field: '$me', operator: Operator.Comparison.Equal, value: null })
    expect(Predicate.normalize(entity, {
      field: '$me',
      operator: Operator.Comparison.NotEqual,
      value: null,
    })).toEqual({
      filters: [{ field: '$me', operator: Operator.Comparison.Equal, value: null }],
      operator: Operator.Logical.Not,
    })
    expect(() => Predicate.normalize(entity, {
      field: '$me',
      operator: Operator.Comparison.Equal,
      value: 'literal',
    })).toThrow('must compare actor presence with null')
  })

  test('normalizes scalar $in arrays for every equality-comparable scalar field', () => {
    expect(normalize({
      field: 'kind',
      operator: Operator.Comparison.In,
      value: ['B', 'C'],
    })).toEqual({
      field: 'kind',
      operator: Operator.Comparison.In,
      value: ['B', 'C'],
    })
    expect(normalize({
      field: 'label',
      operator: Operator.Comparison.In,
      value: ['beta', 'gamma'],
    })).toEqual({
      field: 'label',
      operator: Operator.Comparison.In,
      value: ['beta', 'gamma'],
    })
    const identity = '00000000-0000-4000-8000-000000000001'
    expect(normalize({
      field: 'id',
      operator: Operator.Comparison.In,
      value: [identity],
    })).toEqual({
      field: 'id',
      operator: Operator.Comparison.In,
      value: [identity],
    })
    expect(normalize({
      field: 'score',
      operator: Operator.Comparison.In,
      value: [10, 20, 30],
    })).toEqual({
      field: 'score',
      operator: Operator.Comparison.In,
      value: [10, 20, 30],
    })
    expect(normalize({
      field: 'active',
      operator: Operator.Comparison.In,
      value: [true, false],
    })).toEqual({
      field: 'active',
      operator: Operator.Comparison.In,
      value: [true, false],
    })
    expect(normalize({
      field: 'dueOn',
      operator: Operator.Comparison.In,
      value: ['2026-01-02', '2026-01-03'],
    })).toEqual({
      field: 'dueOn',
      operator: Operator.Comparison.In,
      value: ['2026-01-02', '2026-01-03'],
    })
    expect(normalize({
      field: 'publishedAt',
      operator: Operator.Comparison.In,
      value: ['2026-01-02T03:04:05.000Z'],
    })).toEqual({
      field: 'publishedAt',
      operator: Operator.Comparison.In,
      value: ['2026-01-02T03:04:05.000Z'],
    })
  })

  test('rejects malformed scalar $in operands', () => {
    for (const value of [undefined, null, 'B', {}, { $field: 'title' }, [], [null], [['B']], ['B', undefined]]) {
      expect(() => normalize({
        field: 'kind',
        operator: Operator.Comparison.In,
        value,
      })).toThrow()
    }
    expect(() => normalize({
      field: 'kind',
      operator: Operator.Comparison.In,
      value: ['B', 7],
    })).toThrow('not a valid string value')
    expect(() => normalize({
      field: 'label',
      operator: Operator.Comparison.In,
      value: ['beta', 7],
    })).toThrow('not a valid enum value')
    expect(() => normalize({
      field: 'id',
      operator: Operator.Comparison.In,
      value: ['not-an-id'],
    })).toThrow('not a valid id value')
    expect(() => normalize({
      field: 'score',
      operator: Operator.Comparison.In,
      value: [1, '2'],
    })).toThrow('not a valid number value')
  })

  test('preserves actor-presence semantics and the membership list bound', () => {
    expect(() => normalize({
      field: '$me',
      operator: Operator.Comparison.In,
      value: ['00000000-0000-4000-8000-000000000001'],
    })).toThrow('must compare actor presence with null')
    expect(() => normalize({
      field: '$me',
      operator: Operator.Comparison.In,
      value: [],
    })).toThrow('must compare actor presence with null')
    expect(() => normalize({
      field: 'kind',
      operator: Operator.Comparison.In,
      value: Array.from({ length: 129 }, (_, index) => `value-${index}`),
    })).toThrow('maximum of 128 elements')
    expect(normalize({
      field: 'kind',
      operator: Operator.Comparison.In,
      value: Array.from({ length: 128 }, (_, index) => `value-${index}`),
    })).toEqual({
      field: 'kind',
      operator: Operator.Comparison.In,
      value: Array.from({ length: 128 }, (_, index) => `value-${index}`),
    })
  })

  test('normalizes canonical field-reference operands', () => {
    const reference = EntityDefinitions.load(JSON.stringify({
      entities: [{
        fields: [
          { field: 'owner', type: 'String' },
          { field: 'revision', target: 'Revision', type: 'Entity' },
        ],
        name: 'Document',
      }, {
        fields: [{ field: 'owner', type: 'String' }],
        name: 'Revision',
      }],
    })).entity('Document')
    if (!reference) throw new Error('missing Document entity')
    expect(Predicate.normalize(reference, {
      field: 'owner',
      operator: Operator.Comparison.Equal,
      value: { $field: 'revision.owner' },
    })).toEqual({
      field: 'owner',
      operator: Operator.Comparison.Equal,
      value: { $field: 'revision.owner' },
    })
    expect(() => Predicate.normalize(reference, {
      field: 'owner',
      operator: Operator.Comparison.Contains,
      value: { $field: 'revision.owner' },
    })).toThrow('does not accept a field reference operand')
    expect(() => Predicate.normalize(reference, {
      field: 'owner',
      operator: Operator.Comparison.Equal,
      value: { $field: '' },
    })).toThrow('is not a valid path')
  })
})

test('normalizes enum null equality consistently in structured and source predicates', () => {
  for (const [operator, source] of [
    [Operator.Comparison.Equal, 'label = null'],
    [Operator.Comparison.NotEqual, 'label != null'],
  ] as const) {
    const equal = { field: 'label', operator: Operator.Comparison.Equal, value: null }
    const expected = operator === Operator.Comparison.Equal
      ? equal
      : { filters: [equal], operator: Operator.Logical.Not }
    expect(Predicate.normalize(entity, { field: 'label', operator, value: null })).toEqual(expected)
    expect(QueryNormalizer.normalize(entity, source)).toEqual(expected)
  }
})
