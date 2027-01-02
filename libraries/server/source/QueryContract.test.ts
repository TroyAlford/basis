import { describe, expect, test } from 'bun:test'
import { Operator } from '../../utilities/query/Operator'
import { QueryParser } from '../../utilities/query/QueryParser'
import type { Filter } from '../../utilities/query/ScalarPredicate'
import { compileEntityQuery } from './Database'
import { EntityDefinitions } from './EntityDefinitions'
import { Predicate } from './Predicate'
import { QueryNormalizer } from './QueryNormalizer'
import { SQL } from './SQL'

const definitions = EntityDefinitions.load(JSON.stringify({
  entities: [
    {
      fields: [
        { field: 'active', type: 'Boolean' },
        { field: 'favoriteIds', items: { format: 'UUID', type: 'ID' }, type: 'Array' },
        { field: 'tags', items: { type: 'String' }, type: 'Array' },
        { field: 'scores', items: { type: 'Number' }, type: 'Array' },
        { field: 'payload', type: 'JSON' },
        { field: 'publishedAt', type: 'Timestamp' },
        { field: 'dueOn', type: 'Date' },
        { field: 'id', format: 'UUID' },
        { field: 'score', type: 'Number' },
        { field: 'title', type: 'String' },
      ],
      name: 'Note',
    },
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
      extends: 'User',
      fields: [
        { field: 'manager', target: 'User', type: 'Entity' },
        { field: 'permissions', type: 'String' },
      ],
      name: 'SystemUser',
    },
    {
      fields: [
        { field: 'id', format: 'UUID' },
        { field: 'age', type: 'Number' },
        { field: 'favorite', target: 'User', type: 'Entity' },
        { field: 'labels', items: { type: 'String' }, type: 'Array' },
        { field: 'owner', inverse: 'pets', target: 'User', type: 'Entity' },
        { field: 'payload', type: 'JSON' },
        { field: 'scores', items: { type: 'Number' }, type: 'Array' },
        { field: 'tags', items: { type: 'String' }, type: 'Array' },
        { field: 'vaccinated', type: 'Boolean' },
      ],
      name: 'Pet',
    },
  ],
}))

const eligibilityEntities = [
  {
    fields: [
      { field: 'id', format: 'UUID' },
      { field: 'label', type: 'String' },
    ],
    name: 'A',
  },
  {
    extends: 'A',
    fields: [
      { field: 'foo', nullable: true, type: 'Number' },
      { field: 'scores', items: { type: 'Number' }, type: 'Array' },
      { cardinality: 'Many', field: 'items', inverse: 'ownerB', target: 'Item', type: 'Inverse' },
    ],
    name: 'B',
  },
  {
    extends: 'A',
    fields: [
      { field: 'foo', nullable: true, type: 'Number' },
      { cardinality: 'Many', field: 'items', inverse: 'ownerC', target: 'Item', type: 'Inverse' },
    ],
    name: 'C',
  },
  { extends: 'A', fields: [], name: 'D' },
  {
    fields: [
      { field: 'id', format: 'UUID' },
      { field: 'title', type: 'String' },
      { field: 'ownerB', inverse: 'items', target: 'B', type: 'Entity' },
      { field: 'ownerC', inverse: 'items', target: 'C', type: 'Entity' },
    ],
    name: 'Item',
  },
]
const eligibilityDefinitions = EntityDefinitions.load(JSON.stringify({ entities: eligibilityEntities }))
const eligibilityDefinitionsReversed = EntityDefinitions.load(JSON.stringify({
  entities: [
    eligibilityEntities[0],
    eligibilityEntities[2],
    eligibilityEntities[1],
    ...eligibilityEntities.slice(3),
  ],
}))

const identity = '00000000-0000-4000-8000-000000000001'
const excessive = Array.from({ length: 129 }, (_, index) => `tag-${index}`)

/**
 * @param entity - Query target.
 * @param where - Structured or source filter.
 * @param extra - Additional query options.
 * @returns Compiled query for the shared projection and pagination.
 */
function compile(
  entity: string,
  where: string | Readonly<Record<string, unknown>>,
  extra: Record<string, unknown> = {},
) {
  return compileEntityQuery(definitions, entity, { fields: ['id'], ...extra, where })
}

const note = definitions.entity('Note')
if (!note) throw new Error('missing Note entity')
const pet = definitions.entity('Pet')
if (!pet) throw new Error('missing Pet entity')

const nestedDefinitions = EntityDefinitions.load(JSON.stringify({
  entities: [
    {
      fields: [
        { field: 'id', format: 'UUID' },
        { field: 'label', type: 'String' },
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
        { field: 'label', type: 'String' },
        { field: 'owner', inverse: 'pets', target: 'User', type: 'Entity' },
        {
          cardinality: 'Many',
          field: 'toys',
          inverse: 'pet',
          target: 'Toy',
          type: 'Inverse',
        },
      ],
      name: 'Pet',
    },
    {
      fields: [
        { field: 'id', format: 'UUID' },
        { field: 'label', type: 'String' },
        { field: 'pet', inverse: 'toys', target: 'Pet', type: 'Entity' },
      ],
      name: 'Toy',
    },
  ],
}))

const nestedPet = nestedDefinitions.entity('Pet')
if (!nestedPet) throw new Error('missing nested Pet entity')

const relationshipDefinitions = EntityDefinitions.load(JSON.stringify({
  entities: [
    {
      fields: [
        { field: 'id', format: 'UUID' },
        { field: 'title', type: 'String' },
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
        { field: 'owner', inverse: 'pets', target: 'User', type: 'Entity' },
        { field: 'tags', items: { type: 'String' }, type: 'Array' },
      ],
      name: 'Pet',
    },
    { fields: [], name: 'Campaign' },
  ],
  relationships: [{
    between: [
      { field: 'user', inverse: 'campaigns', target: 'User' },
      { field: 'campaign', inverse: 'members', target: 'Campaign' },
    ],
    fields: [
      { field: 'role', type: 'String' },
      { field: 'tags', items: { type: 'String' }, type: 'Array' },
    ],
    name: 'Membership',
  }],
}))

/** One implemented structured/string parity case. */
interface ParityCase {
  /** Source predicate input. */
  readonly source: string,
  /** Structured predicate input. */
  readonly structured: Filter | Readonly<Record<string, unknown>>,
}

const parityCases: readonly ParityCase[] = [
  {
    source: "title = 'Hello'",
    structured: { field: 'title', operator: Operator.Comparison.Equal, value: 'Hello' },
  },
  {
    source: "title != 'Hello'",
    structured: { field: 'title', operator: Operator.Comparison.NotEqual, value: 'Hello' },
  },
  {
    source: "title <> 'Hello'",
    structured: { field: 'title', operator: Operator.Comparison.NotEqual, value: 'Hello' },
  },
  {
    source: 'score < 10',
    structured: { field: 'score', operator: Operator.Comparison.LessThan, value: 10 },
  },
  {
    source: 'score <= 10',
    structured: { field: 'score', operator: Operator.Comparison.LessThanOrEqual, value: 10 },
  },
  {
    source: 'score > 5',
    structured: { field: 'score', operator: Operator.Comparison.GreaterThan, value: 5 },
  },
  {
    source: 'score >= 5',
    structured: { field: 'score', operator: Operator.Comparison.GreaterThanOrEqual, value: 5 },
  },
  {
    source: 'score $between [5, 10]',
    structured: { field: 'score', operator: Operator.Comparison.Between, values: [5, 10] },
  },
  {
    source: 'score $between [null, 10]',
    structured: { field: 'score', operator: Operator.Comparison.Between, values: [null, 10] },
  },
  {
    source: "title $contains 'Ada'",
    structured: { field: 'title', operator: Operator.Comparison.Contains, value: 'Ada' },
  },
  {
    source: 'title $empty',
    structured: { field: 'title', operator: Operator.Comparison.Empty },
  },
  {
    source: 'score = null',
    structured: { field: 'score', operator: Operator.Comparison.Equal, value: null },
  },
  {
    source: 'score != null',
    structured: { field: 'score', operator: Operator.Comparison.NotEqual, value: null },
  },
  {
    source: 'active = true',
    structured: { field: 'active', operator: Operator.Comparison.Equal, value: true },
  },
  {
    source: "dueOn >= '2026-01-01'",
    structured: { field: 'dueOn', operator: Operator.Comparison.GreaterThanOrEqual, value: '2026-01-01' },
  },
  {
    source: "publishedAt < '2026-01-01T00:00:00.000Z'",
    structured: {
      field: 'publishedAt',
      operator: Operator.Comparison.LessThan,
      value: '2026-01-01T00:00:00.000Z',
    },
  },
  {
    source: "id = '00000000-0000-4000-8000-000000000001'",
    structured: {
      field: 'id',
      operator: Operator.Comparison.Equal,
      value: '00000000-0000-4000-8000-000000000001',
    },
  },
  {
    source: "score >= 5 $and score < 10 $and title != 'Draft'",
    structured: {
      filters: [
        { field: 'score', operator: Operator.Comparison.GreaterThanOrEqual, value: 5 },
        { field: 'score', operator: Operator.Comparison.LessThan, value: 10 },
        { field: 'title', operator: Operator.Comparison.NotEqual, value: 'Draft' },
      ],
      operator: Operator.Logical.And,
    },
  },
  {
    source: "title = 'Hello' $or title = 'World'",
    structured: {
      filters: [
        { field: 'title', operator: Operator.Comparison.Equal, value: 'Hello' },
        { field: 'title', operator: Operator.Comparison.Equal, value: 'World' },
      ],
      operator: Operator.Logical.Or,
    },
  },
  {
    source: "!(title = 'Draft')",
    structured: {
      filters: [{ field: 'title', operator: Operator.Comparison.Equal, value: 'Draft' }],
      operator: Operator.Logical.Not,
    },
  },
]

describe('Query contract', () => {
  test('normalizes every implemented structured/string case to the same filter and SQL', () => {
    for (const queryCase of parityCases) {
      const structured = Predicate.normalize(note, queryCase.structured)
      const normalized = QueryNormalizer.normalize(note, queryCase.source)
      expect(normalized).toEqual(structured)
      expect(SQL.where(definitions, 'Note', normalized ?? undefined))
        .toEqual(SQL.where(definitions, 'Note', structured ?? undefined))
    }
  })

  test('matches source and structured scalar $in predicates', () => {
    const sourceQuery = compile('Note', "title $in ['A', 'B']")
    const structuredQuery = compile('Note', {
      field: 'title',
      operator: Operator.Comparison.In,
      value: ['A', 'B'],
    })
    expect(sourceQuery).toEqual(structuredQuery)
    expect(sourceQuery.values).toEqual(['A', 'B', 25, 0])
    expect(compile('Note', 'score $in [10, 20, 30]')).toEqual(
      compile('Note', {
        field: 'score',
        operator: Operator.Comparison.In,
        value: [10, 20, 30],
      }),
    )
  })

  test('lowers field-backed $in membership into native-array containment', () => {
    expect(QueryNormalizer.normalize(note, 'id $in favoriteIds')).toEqual(
      Predicate.normalize(note, {
        field: 'favoriteIds',
        operator: Operator.Comparison.Contains,
        value: { $field: 'id' },
      }),
    )
    expect(QueryNormalizer.normalize(note, '$me $in favoriteIds')).toEqual(
      Predicate.normalize(note, {
        field: 'favoriteIds',
        operator: Operator.Comparison.Contains,
        value: '$me',
      }),
    )
    expect(QueryNormalizer.normalize(note, '$me $in favoriteIds')).toEqual({
      field: 'favoriteIds',
      operator: Operator.Comparison.Contains,
      value: ['$me'],
    })
    expect(QueryNormalizer.normalize(note, 'title $in tags')).toEqual(
      Predicate.normalize(note, {
        field: 'tags',
        operator: Operator.Comparison.Contains,
        value: { $field: 'title' },
      }),
    )
    expect(QueryNormalizer.normalize(note, 'tags $contains title')).toEqual(
      QueryNormalizer.normalize(note, 'title $in tags'),
    )
    expect(QueryNormalizer.normalize(note, 'favoriteIds $contains id')).toEqual(
      QueryNormalizer.normalize(note, 'id $in favoriteIds'),
    )
    expect(QueryNormalizer.normalize(note, 'favoriteIds $contains $me')).toEqual(
      QueryNormalizer.normalize(note, '$me $in favoriteIds'),
    )
    expect(compile('Note', 'id $in favoriteIds')).toEqual(compile('Note', {
      field: 'id',
      operator: Operator.Comparison.In,
      value: { $field: 'favoriteIds' },
    }))
    expect(compile('Note', '$me $in favoriteIds')).toEqual(compile('Note', {
      field: '$me',
      operator: Operator.Comparison.In,
      value: { $field: 'favoriteIds' },
    }))
    expect(compile('Note', 'title $in tags')).toEqual(compile('Note', {
      field: 'title',
      operator: Operator.Comparison.In,
      value: { $field: 'tags' },
    }))
  })

  test('rejects incompatible or non-array field-backed membership', () => {
    const invalid = [
      {
        message: 'not comparable with native array',
        source: 'id $in tags',
        structured: { field: 'id', operator: Operator.Comparison.In, value: { $field: 'tags' } },
      },
      {
        message: 'not comparable with native array',
        source: 'title $in favoriteIds',
        structured: {
          field: 'title',
          operator: Operator.Comparison.In,
          value: { $field: 'favoriteIds' },
        },
      },
      {
        message: 'not a native array',
        source: 'id $in title',
        structured: { field: 'id', operator: Operator.Comparison.In, value: { $field: 'title' } },
      },
      {
        message: 'not a native array',
        source: 'id $in missing',
        structured: { field: 'id', operator: Operator.Comparison.In, value: { $field: 'missing' } },
      },
      {
        message: 'must compare actor presence with null',
        source: `$me $in ['${identity}']`,
        structured: {
          field: '$me',
          operator: Operator.Comparison.In,
          value: [identity],
        },
      },
    ] as const
    for (const queryCase of invalid) {
      expect(() => compile('Note', queryCase.source)).toThrow(queryCase.message)
      expect(() => compile('Note', queryCase.structured)).toThrow(queryCase.message)
    }
  })

  test('rejects the actor sentinel outside native-array containment', () => {
    const invalid = [
      {
        source: "favoriteIds == ['$me']",
        structured: { field: 'favoriteIds', operator: Operator.Comparison.Equal, value: ['$me'] },
      },
      {
        source: "favoriteIds $overlaps ['$me']",
        structured: {
          field: 'favoriteIds',
          operator: Operator.Comparison.Overlaps,
          value: ['$me'],
        },
      },
      {
        source: "favoriteIds $sequenceEqual ['$me']",
        structured: {
          field: 'favoriteIds',
          operator: Operator.Comparison.SequenceEqual,
          value: ['$me'],
        },
      },
    ] as const
    for (const queryCase of invalid) {
      expect(() => compile('Note', queryCase.source)).toThrow('native-array containment')
      expect(() => compile('Note', queryCase.structured)).toThrow('native-array containment')
    }
  })

  test('rejects malformed scalar $in predicates in both forms', () => {
    const invalid = [
      {
        message: 'non-empty',
        source: 'title $in []',
        structured: { field: 'title', operator: Operator.Comparison.In, value: [] },
      },
      {
        message: 'cannot contain null',
        source: 'title $in [null]',
        structured: { field: 'title', operator: Operator.Comparison.In, value: [null] },
      },
      {
        message: 'scalar',
        source: "title $in [['A']]",
        structured: { field: 'title', operator: Operator.Comparison.In, value: [['A']] },
      },
      {
        message: 'not a valid string value',
        source: "title $in ['A', 7]",
        structured: { field: 'title', operator: Operator.Comparison.In, value: ['A', 7] },
      },
      {
        message: 'not valid for field',
        source: "tags $in ['a']",
        structured: { field: 'tags', operator: Operator.Comparison.In, value: ['a'] },
      },
      {
        message: 'not valid for field',
        source: "payload $in ['a']",
        structured: { field: 'payload', operator: Operator.Comparison.In, value: ['a'] },
      },
      {
        message: 'maximum of 128 elements',
        source: `title $in [${excessive.map(value => `'${value}'`).join(', ')}]`,
        structured: {
          field: 'title',
          operator: Operator.Comparison.In,
          value: excessive,
        },
      },
    ] as const
    for (const queryCase of invalid) {
      expect(() => compile('Note', queryCase.source)).toThrow(queryCase.message)
      expect(() => compile('Note', queryCase.structured)).toThrow(queryCase.message)
    }
    expect(() => compile('User', 'id $in pets')).toThrow('not a native array')
    expect(() => compile('User', {
      field: 'id',
      operator: Operator.Comparison.In,
      value: { $field: 'pets' },
    })).toThrow('not a native array')
  })

  test('preserves source diagnostics with exact offsets', () => {
    expect(() => QueryNormalizer.normalize(note, "title = 'unterminated")).toThrow('at 8')
    const result = QueryParser.parse("title = 'unterminated")
    expect(result.expression).toBeNull()
    expect(result.diagnostics).toEqual([
      { end: 21, message: 'Unterminated string literal', start: 8 },
    ])
  })

  test('preserves order, pagination, and binding parity', () => {
    const options = {
      limit: 2,
      offset: 1,
      orderBy: [
        { direction: 'desc', field: 'title' },
        { direction: 'asc', field: 'score' },
      ],
    }
    const sourceQuery = compile('Note', "title $contains 'a' $or score >= 5", options)
    const structuredQuery = compile('Note', {
      filters: [
        { field: 'title', operator: Operator.Comparison.Contains, value: 'a' },
        { field: 'score', operator: Operator.Comparison.GreaterThanOrEqual, value: 5 },
      ],
      operator: Operator.Logical.Or,
    }, options)
    expect(sourceQuery).toEqual(structuredQuery)
    expect(sourceQuery.values.slice(-2)).toEqual([2, 1])
  })

  test('supports count paths in predicates, projections, and ordering', () => {
    expect(compile('Note', 'scores.$total >= 2')).toEqual(
      compile('Note', {
        field: 'scores.$total',
        operator: Operator.Comparison.GreaterThanOrEqual,
        value: 2,
      }),
    )
    expect(compile('User', 'pets.$total > 0')).toMatchObject({
      sql: expect.stringContaining('EXISTS (SELECT 1 FROM ('),
    })
    expect(compile('User', 'pets.$total = 0')).toMatchObject({
      sql: expect.stringContaining('NOT EXISTS (SELECT 1 FROM ('),
    })
    expect(compile('Note', 'scores.$total = 0').sql).toContain('COALESCE(cardinality')
    expect(compile('Note', 'scores.$total = 0', { fields: ['id', 'scores.$total'] }).sql)
      .toContain('AS "scores.$total"')
    expect(compile('User', 'pets.$total >= 1', { orderBy: 'pets.$total' }).sql)
      .toContain('ORDER BY (SELECT count')
    expect(() => compile('Note', 'title.$total > 0')).toThrow('requires a collection or native array field')
    expect(() => compile('Pet', 'owner.$total > 0')).toThrow('requires a collection or native array field')
    expect(() => compile('Note', 'tags.$total.foo > 0')).toThrow('traverses non-reference field')
  })

  test('supports filtered matched counts in predicates', () => {
    const normalize = (query: ReturnType<typeof compile>) => ({
      sql: query.sql.replace(/\bcm\d+\b/gu, 'cm'),
      values: query.values,
    })
    const sourceQuery = compile('User', 'pets[age > 1].$matched >= 2')
    const structuredQuery = compile('User', {
      field: 'pets[age > 1].$matched',
      operator: Operator.Comparison.GreaterThanOrEqual,
      value: 2,
    })
    expect(normalize(sourceQuery)).toEqual(normalize(structuredQuery))
    expect(sourceQuery.sql).toContain('count(*)::int')
    expect(sourceQuery.values).toEqual([1, 2, 25, 0])
    expect(normalize(compile('User', 'pets[age > 1].$total >= 2'))).toEqual(
      normalize(compile('User', {
        field: 'pets[age > 1].$total',
        operator: Operator.Comparison.GreaterThanOrEqual,
        value: 2,
      })),
    )
    expect(normalize(compile('User', 'pets.$matched >= 2'))).toEqual(normalize(compile('User', 'pets.$total >= 2')))
    expect(compile('User', 'pets[owner.id = $me].$matched >= 2').sql).toContain('actor.id')
    expect(compile('User', "pets[owner.name = 'Ada'].$matched >= 2").sql).toContain('owner')
    expect(() => compile('Note', 'title.$matched > 0'))
      .toThrow('requires a collection or native array field')
    expect(() => compile('User', {
      field: 'pets{$limit:2}.$matched',
      operator: Operator.Comparison.GreaterThan,
      value: 0,
    })).toThrow('does not accept limit, offset, or orderBy directives')
    expect(() => compile('User', 'pets{$limit:2}.$matched > 0'))
      .toThrow('does not accept limit, offset, or orderBy directives')
    expect(() => compile('User', 'pets{$offset:1}.$total > 0'))
      .toThrow('does not accept limit, offset, or orderBy directives')
  })

  test('compiles descendant eligibility guards for ordinary predicates', () => {
    const compileDescendant = (
      where: string,
      model = eligibilityDefinitions,
    ) => compileEntityQuery(model, 'A', { fields: ['id'], limit: null, where })

    const equality = compileDescendant('foo = 7')
    expect(equality.values).toEqual(['B', 'C', 7])
    expect(equality.sql).toContain('"entity" IN ($1, $2)')
    expect(compileDescendant('foo = null').values).toEqual(['B', 'C'])
    expect(compileDescendant('NOT(foo = 7)').values).toEqual(['B', 'C', 7])
    expect(compileDescendant("foo = 7 OR label = 'd'").values).toEqual(['B', 'C', 7, 'd'])
    expect(() => compileDescendant('missing = 1')).toThrow('Unknown field')

    const contains = compileDescendant("items $contains (title = 'match')")
    expect(contains.values).toEqual(['B', 'C', 'match', 'match'])
    expect(contains.sql).toContain('"ownerB.id"')
    expect(contains.sql).toContain('"ownerC.id"')
    expect(compileDescendant('items.$total = 0').values).toEqual(['B', 'C'])
    expect(compileDescendant("items[title = 'match'].$matched >= 1").values)
      .toEqual(['B', 'C', 'match', 'match', 1])

    const scores = compileDescendant('scores.$total = 0')
    expect(scores.values).toEqual(['B'])
    expect(scores.sql).toContain('cardinality')
    expect(compileDescendant('NOT(scores.$total > 0)').values).toEqual(['B'])
    expect(compileDescendant('scores.$total = 0')).toEqual(compileEntityQuery(
      eligibilityDefinitions,
      'A',
      {
        fields: ['id'],
        limit: null,
        where: { field: 'scores.$total', operator: Operator.Comparison.Equal, value: 0 },
      },
    ))

    const reversed = compileDescendant('foo = 7', eligibilityDefinitionsReversed)
    expect([...reversed.values.slice(0, 2)].sort()).toEqual(['B', 'C'])
    expect(reversed.sql).toContain('"entity" IN')
  })
  test('keeps distinct timestamp operands through eligibility lowering', () => {
    const first = new Date('2026-01-01T00:00:00.000Z')
    const second = new Date('2026-02-01T00:00:00.000Z')
    const query = compileEntityQuery(definitions, 'Note', {
      fields: ['id'],
      where: {
        filters: [
          { field: 'publishedAt', operator: Operator.Comparison.Equal, value: first },
          { field: 'publishedAt', operator: Operator.Comparison.Equal, value: second },
        ],
        operator: Operator.Logical.Or,
      },
    })
    expect(query.sql).toContain(' OR ')
    expect(query.values.slice(0, 2)).toEqual([first, second])
  })

  test('keeps shorthand and explicit equality equivalent', () => {
    expect(Predicate.normalize(note, { title: 'Hello' })).toEqual(
      Predicate.normalize(note, {
        field: 'title',
        operator: Operator.Comparison.Equal,
        value: 'Hello',
      }),
    )
    expect(QueryNormalizer.normalize(note, "title = 'Hello'")).toEqual(
      Predicate.normalize(note, { title: 'Hello' }),
    )
  })

  test('keeps empty input as no predicate', () => {
    expect(Predicate.normalize(note, {})).toBeNull()
    expect(QueryNormalizer.normalize(note, '   ')).toBeNull()
  })

  test('supports model-validated singular reference paths and descendant predicates', () => {
    const structured = compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      where: { 'owner.name': 'Ada' },
    })
    const source = compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      where: "owner.name = 'Ada'",
    })
    expect(source).toEqual(structured)
    expect(structured.sql).toContain('JOIN "authorized_User"')
    expect(structured.sql).toContain('WHERE')

    expect(compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      where: { 'owner.permissions': 'admin' },
    })).toEqual(compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      where: "owner.permissions = 'admin'",
    }))

    expect(compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      where: { 'owner.manager.name': 'Manager' },
    })).toEqual(compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      where: "owner.manager.name = 'Manager'",
    }))

    expect(compileEntityQuery(definitions, 'User', {
      fields: ['id'],
      where: { permissions: 'admin' },
    })).toEqual(compileEntityQuery(definitions, 'User', {
      fields: ['id'],
      where: "permissions = 'admin'",
    }))

    const abstract = compileEntityQuery(definitions, 'User', { fields: ['id'] })
    expect(abstract.sql).toContain('"entity" IN (\'SystemUser\')')
    expect(abstract.sql).not.toContain('"entity" IN (\'User\'')

    expect(compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      where: { owner: identity },
    })).toEqual(compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      where: `owner = '${identity}'`,
    }))
    expect(compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      where: { owner: null },
    })).toEqual(compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      where: 'owner = null',
    }))

    expect(() => compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      where: { field: 'owner', operator: '$gt', value: identity },
    })).toThrow('reference identity')
    expect(() => compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      where: { field: 'owner', operator: Operator.Comparison.Contains, value: 'Ada' },
    })).toThrow('not valid for field')
  })

  test('keys terminal reference identities independently', () => {
    const second = '00000000-0000-4000-8000-000000000002'
    const two = compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      where: {
        filters: [
          { field: 'owner', operator: Operator.Comparison.Equal, value: identity },
          { field: 'favorite', operator: Operator.Comparison.Equal, value: second },
        ],
        operator: Operator.Logical.And,
      },
    })
    expect(two.sql.match(/LEFT JOIN "User"/g)).toBeNull()
    expect(two.sql).toContain('"owner.id"')
    expect(two.sql).toContain('"favorite.id"')
    expect(two.values).toEqual([identity, second, 25, 0])

    const nestedQueryDefinitions = EntityDefinitions.load(JSON.stringify({
      entities: [
        {
          fields: [
            { field: 'id', format: 'UUID' },
            { field: 'manager', target: 'Person', type: 'Entity' },
          ],
          name: 'Person',
        },
        {
          fields: [
            { field: 'id', format: 'UUID' },
            { field: 'owner', target: 'Person', type: 'Entity' },
          ],
          name: 'Pet',
        },
      ],
    }))
    const nested = compileEntityQuery(nestedQueryDefinitions, 'Pet', {
      fields: ['id'],
      where: { 'owner.manager': identity },
    })
    expect(nested.sql.match(/LEFT JOIN "authorized_Person"/g)).toHaveLength(1)
    expect(nested.values).toEqual([identity, 25, 0])
  })

  test('shares filter joins without projecting filter-only identities', () => {
    const filterOnly = compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      where: {
        filters: [
          { field: 'owner.name', operator: Operator.Comparison.Equal, value: 'Ada' },
          { field: 'owner.permissions', operator: Operator.Comparison.Equal, value: 'admin' },
        ],
        operator: Operator.Logical.And,
      },
    })
    expect(filterOnly.sql).not.toContain('owner__id')
    expect(filterOnly.sql.match(/LEFT JOIN "authorized_User"/g)).toHaveLength(1)
    expect(filterOnly.sql).toContain('"SystemUser"')

    const combined = compileEntityQuery(definitions, 'Pet', {
      fields: ['id', 'owner'],
      where: { 'owner.name': 'Ada' },
    })
    expect(combined.sql.match(/LEFT JOIN "authorized_User"/g)).toHaveLength(1)
    expect(combined.sql).toContain('"authorized_User" AS NOT MATERIALIZED')
    expect(combined.sql).toContain('owner__id')
  })

  test('retains a shared filter join when flat root materialization changes scope', () => {
    const aliasDefinitions = EntityDefinitions.load(JSON.stringify({
      entities: [
        {
          fields: [
            { field: 'id', format: 'UUID' },
            { field: 'title', type: 'String' },
            { field: 'manager', target: 'Person', type: 'Entity' },
            {
              cardinality: 'Many',
              field: 'pets',
              inverse: 'owner',
              target: 'Pet',
              type: 'Inverse',
            },
          ],
          name: 'Person',
        },
        {
          extends: 'Person',
          fields: [{ field: 'permissions', type: 'String' }],
          name: 'SystemUser',
        },
        {
          fields: [
            { field: 'id', format: 'UUID' },
            { field: 'age', type: 'Number' },
            { field: 'owner', inverse: 'pets', target: 'Person', type: 'Entity' },
          ],
          name: 'Pet',
        },
      ],
    }))
    const structured = compileEntityQuery(aliasDefinitions, 'Person', {
      fields: ['id', 'manager', 'pets{$limit:null}'],
      where: { 'manager.title': 'Ada' },
    })
    const source = compileEntityQuery(aliasDefinitions, 'Person', {
      fields: ['id', 'manager', 'pets{$limit:null}'],
      where: "manager.title = 'Ada'",
    })
    expect(source.sql).toBe(structured.sql)
    expect(source.values).toEqual(structured.values)
    expect(source.sql).toContain('batch_selected_rows')
    expect(source.sql.match(/LEFT JOIN "authorized_Person"/g)).toHaveLength(2)
  })

  test('enforces reference depth and target identity format in filters', () => {
    const treeDefinitions = EntityDefinitions.load(JSON.stringify({
      entities: [{
        fields: [
          { field: 'id', format: 'UUID' },
          { field: 'label', type: 'String' },
          { field: 'parent', target: 'TreeNode', type: 'Entity' },
        ],
        name: 'TreeNode',
      }],
    }))
    const eight = `${Array.from({ length: 8 }, () => 'parent').join('.')}.label`
    const nine = `${Array.from({ length: 9 }, () => 'parent').join('.')}.label`
    expect(() => compileEntityQuery(treeDefinitions, 'TreeNode', {
      fields: ['id'],
      where: `${eight} = 'x'`,
    })).not.toThrow()
    expect(() => compileEntityQuery(treeDefinitions, 'TreeNode', {
      fields: ['id'],
      where: { [eight]: 'x' },
    })).not.toThrow()
    expect(() => compileEntityQuery(treeDefinitions, 'TreeNode', {
      fields: ['id'],
      where: `${nine} = 'x'`,
    })).toThrow('maximum depth')
    expect(() => compileEntityQuery(treeDefinitions, 'TreeNode', {
      fields: ['id'],
      where: { [nine]: 'x' },
    })).toThrow('maximum depth')

    const collectionDepthDefinitions = EntityDefinitions.load(JSON.stringify({
      entities: Array.from({ length: 10 }, (_, index) => ({
        fields: [
          { field: 'id', format: 'UUID' },
          ...(index === 0 ? [] : [{
            field: 'previous',
            inverse: 'next',
            target: `Node${index - 1}`,
            type: 'Entity',
          }]),
          ...(index === 9 ? [] : [{
            cardinality: 'Many',
            field: 'next',
            inverse: 'previous',
            target: `Node${index + 1}`,
            type: 'Inverse',
          }]),
        ],
        name: `Node${index}`,
      })),
    }))
    const eightCollections = Array.from({ length: 8 }, () => 'next').join('.')
    const nineCollections = Array.from({ length: 9 }, () => 'next').join('.')
    expect(() => compileEntityQuery(collectionDepthDefinitions, 'Node0', {
      fields: [eightCollections],
    })).not.toThrow()
    expect(() => compileEntityQuery(collectionDepthDefinitions, 'Node0', {
      fields: [nineCollections],
    })).toThrow('maximum depth')
    expect(() => compileEntityQuery(collectionDepthDefinitions, 'Node0', {
      fields: [`${eightCollections}.next.$total`],
    })).toThrow('maximum depth')

    expect(() => compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      where: { owner: '9223372036854775807' },
    })).toThrow('not a valid id value')
    expect(() => compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      where: 'owner = \'9223372036854775807\'',
    })).toThrow('not a valid id value')
  })

  test('compiles native Array and opaque JSON predicates through one path', () => {
    const cases = [
      {
        source: "tags $contains 'urgent'",
        structured: { field: 'tags', operator: Operator.Comparison.Contains, value: 'urgent' },
      },
      {
        source: "tags $contains ['urgent', 'important']",
        structured: {
          field: 'tags',
          operator: Operator.Comparison.Contains,
          value: ['urgent', 'important'],
        },
      },
      {
        source: "tags ~= ['urgent']",
        structured: { field: 'tags', operator: Operator.Comparison.Contains, value: ['urgent'] },
      },
      {
        source: "tags $overlaps ['urgent', 'important']",
        structured: {
          field: 'tags',
          operator: Operator.Comparison.Overlaps,
          value: ['urgent', 'important'],
        },
      },
      {
        source: "tags $overlaps 'urgent'",
        structured: { field: 'tags', operator: Operator.Comparison.Overlaps, value: 'urgent' },
      },
      {
        source: 'tags $empty',
        structured: { field: 'tags', operator: Operator.Comparison.Empty },
      },
      {
        source: 'tags !$empty',
        structured: {
          filters: [{ field: 'tags', operator: Operator.Comparison.Empty }],
          operator: Operator.Logical.Not,
        },
      },
      {
        source: "tags == ['b', 'a']",
        structured: { field: 'tags', operator: Operator.Comparison.Equal, value: ['b', 'a'] },
      },
      {
        source: "tags === ['b', 'a']",
        structured: {
          field: 'tags',
          operator: Operator.Comparison.SequenceEqual,
          value: ['b', 'a'],
        },
      },
      {
        source: 'payload $contains {kind: "note"}',
        structured: {
          field: 'payload',
          operator: Operator.Comparison.Contains,
          value: { kind: 'note' },
        },
      },
      {
        source: 'payload $contains {meta: {active: true}}',
        structured: {
          field: 'payload',
          operator: Operator.Comparison.Contains,
          value: { meta: { active: true } },
        },
      },
      {
        source: "payload $contains ['a', 'b']",
        structured: { field: 'payload', operator: Operator.Comparison.Contains, value: ['a', 'b'] },
      },
      {
        source: 'payload $contains {kind: null}',
        structured: {
          field: 'payload',
          operator: Operator.Comparison.Contains,
          value: { kind: null },
        },
      },
    ]
    for (const queryCase of cases) {
      const fromSource = compileEntityQuery(definitions, 'Pet', {
        fields: ['id'],
        where: queryCase.source,
      })
      const fromStructure = compileEntityQuery(definitions, 'Pet', {
        fields: ['id'],
        where: queryCase.structured,
      })
      expect(fromSource.sql).toBe(fromStructure.sql)
      expect(fromSource.values).toEqual(fromStructure.values)
    }

    const array = compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      where: "tags $contains ['urgent', 'important']",
    })
    expect(array.sql).toContain('"tags" @> ARRAY[$1::text, $2::text]')
    expect(array.values).toEqual(['urgent', 'important', 25, 0])

    const setEqual = compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      where: "tags == ['b', 'a']",
    })
    expect(setEqual.sql).toContain('"tags" @>')
    expect(setEqual.sql).toContain('"tags" <@')
    expect(setEqual.sql).not.toContain('unnest')
    expect(setEqual.values).toEqual(['b', 'a', 'b', 'a', 25, 0])

    const json = compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      where: 'payload $contains {kind: "note"}',
    })
    expect(json.sql).toContain('"payload" @> $1::text::jsonb')
    expect(json.values).toEqual([JSON.stringify({ kind: 'note' }), 25, 0])

    const ordered = compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      where: 'payload $contains {kind: "note", meta: {active: true}}',
    })
    const reordered = compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      where: {
        field: 'payload',
        operator: Operator.Comparison.Contains,
        value: { kind: 'note', meta: { active: true } },
      },
    })
    expect(ordered.sql).toBe(reordered.sql)
    expect(ordered.values).toEqual(reordered.values)

    expect(() => compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      where: 'tags $contains [null]',
    })).toThrow('cannot contain null')
    expect(() => compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      where: "tags $eq 'urgent'",
    })).toThrow('requires an array operand')
    expect(() => compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      where: "tags === 'urgent'",
    })).toThrow('requires an array operand')
    expect(() => compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      where: { field: 'tags', operator: Operator.Comparison.Between, values: ['a', 'z'] },
    })).toThrow('not valid')
    expect(() => compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      where: { field: 'payload', operator: Operator.Comparison.Equal, value: {} },
    })).toThrow('not valid for field')
    expect(() => compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      where: { field: 'payload', operator: Operator.Comparison.Empty },
    })).toThrow('not valid for field')

    const moderate = Array.from({ length: 16 }, (_, index) => `tag-${index}`)
    expect(() => compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      where: { field: 'tags', operator: Operator.Comparison.Contains, value: moderate },
    })).not.toThrow()
    expect(() => compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      where: { field: 'tags', operator: Operator.Comparison.Contains, value: excessive },
    })).toThrow('maximum of 128 elements')
    expect(() => compile('Pet', `tags $contains [${excessive.map(value => `'${value}'`).join(', ')}]`))
      .toThrow('maximum of 128 elements')
    expect(() => compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      where: 'payload $contains {account: 9007199254740993}',
    })).toThrow('safe integer range')
    expect(() => compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      where: 'payload $contains {amount: 1.0000000000000001}',
    })).toThrow('cannot be represented exactly')
    expect(() => compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      where: 'payload $contains {amount: 9007199254740991.1}',
    })).toThrow('cannot be represented exactly')
    expect(() => compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      where: 'payload $contains {amount: 1.0}',
    })).not.toThrow()
    expect(() => compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      where: 'payload $contains {amount: 1e2}',
    })).not.toThrow()

    expect(() => compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      orderBy: 'owner.name',
    })).toThrow()
    expect(() => compileEntityQuery(definitions, 'User', {
      fields: ['id'],
      orderBy: 'pets',
    })).toThrow()
  })

  test('compiles explicit scoped member predicates for arrays and collections', () => {
    const cases = [
      {
        entity: 'Pet',
        source: 'scores $contains (@ >= 10)',
        structured: {
          field: 'scores',
          filters: [{ field: '@', operator: Operator.Comparison.GreaterThanOrEqual, value: 10 }],
          operator: Operator.Comparison.Contains,
        },
      },
      {
        entity: 'Pet',
        source: 'scores $all (@ > 0)',
        structured: {
          field: 'scores',
          filters: [{ field: '@', operator: Operator.Comparison.GreaterThan, value: 0 }],
          operator: Operator.Collection.All,
        },
      },
      {
        entity: 'Pet',
        source: 'labels $all (@ != ' + "'deprecated'" + ')',
        structured: {
          field: 'labels',
          filters: [{ field: '@', operator: Operator.Comparison.NotEqual, value: 'deprecated' }],
          operator: Operator.Collection.All,
        },
      },
      {
        entity: 'Pet',
        source: 'scores $contains (@ > 5 $and @ < 20)',
        structured: {
          field: 'scores',
          filters: [{
            filters: [
              { field: '@', operator: Operator.Comparison.GreaterThan, value: 5 },
              { field: '@', operator: Operator.Comparison.LessThan, value: 20 },
            ],
            operator: Operator.Logical.And,
          }],
          operator: Operator.Comparison.Contains,
        },
      },
      {
        entity: 'Pet',
        source: 'scores $contains [(@ = 1), (@ = 2)]',
        structured: {
          field: 'scores',
          filters: [
            { field: '@', operator: Operator.Comparison.Equal, value: 1 },
            { field: '@', operator: Operator.Comparison.Equal, value: 2 },
          ],
          operator: Operator.Comparison.Contains,
        },
      },
      {
        entity: 'User',
        source: 'pets $contains (@.age > 10)',
        structured: {
          field: 'pets',
          filters: [{ field: 'age', operator: Operator.Comparison.GreaterThan, value: 10 }],
          operator: Operator.Comparison.Contains,
        },
      },
      {
        entity: 'User',
        source: "pets $contains (@ = '00000000-0000-4000-8000-000000000001')",
        structured: {
          field: 'pets',
          filters: [{
            field: 'id',
            operator: Operator.Comparison.Equal,
            value: '00000000-0000-4000-8000-000000000001',
          }],
          operator: Operator.Comparison.Contains,
        },
      },
      {
        entity: 'User',
        source: 'pets $all (@.vaccinated = true)',
        structured: {
          field: 'pets',
          filters: [{ field: 'vaccinated', operator: Operator.Comparison.Equal, value: true }],
          operator: Operator.Collection.All,
        },
      },
    ]
    for (const queryCase of cases) {
      const source = compileEntityQuery(definitions, queryCase.entity, {
        fields: ['id'],
        where: queryCase.source,
      })
      const structured = compileEntityQuery(definitions, queryCase.entity, {
        fields: ['id'],
        where: queryCase.structured,
      })
      expect(source.sql).toBe(structured.sql)
      expect(source.values).toEqual(structured.values)
    }

    const relative = compileEntityQuery(definitions, 'User', {
      fields: ['id'],
      where: 'pets $contains (age > 10)',
    })
    const scoped = compileEntityQuery(definitions, 'User', {
      fields: ['id'],
      where: 'pets $contains (@.age > 10)',
    })
    expect(scoped.sql).toBe(relative.sql)
    expect(scoped.values).toEqual(relative.values)
    expect(() => compileEntityQuery(definitions, 'Pet', {
      fields: ['id'],
      where: 'scores $contains (@.unknown > 1)',
    })).toThrow('Unknown scoped member field')
    expect(() => compileEntityQuery(definitions, 'User', {
      fields: ['id'],
      where: 'pets $contains (@.unknown > 1)',
    })).toThrow('Unknown field')
  })

  test('compiles collection contains, universal, empty, and bracketed requirements', () => {
    const cases = [
      {
        entity: 'User',
        source: "pets $contains (owner.title = 'Ada')",
        structured: {
          field: 'pets',
          filters: [{ field: 'owner.title', operator: Operator.Comparison.Equal, value: 'Ada' }],
          operator: Operator.Comparison.Contains,
        },
      },
      {
        entity: 'User',
        source: "pets ~= (owner = '00000000-0000-4000-8000-000000000001')",
        structured: {
          field: 'pets',
          filters: [{
            field: 'owner',
            operator: Operator.Comparison.Equal,
            value: '00000000-0000-4000-8000-000000000001',
          }],
          operator: Operator.Comparison.Contains,
        },
      },
      {
        entity: 'User',
        source: "pets !$contains (title = 'Ada')",
        structured: {
          filters: [{
            field: 'pets',
            filters: [{ field: 'title', operator: Operator.Comparison.Equal, value: 'Ada' }],
            operator: Operator.Comparison.Contains,
          }],
          operator: Operator.Logical.Not,
        },
      },
      {
        entity: 'User',
        source: "pets $all (title = 'Ada' $and owner.title = 'Grace')",
        structured: {
          field: 'pets',
          filters: [{
            filters: [
              { field: 'title', operator: Operator.Comparison.Equal, value: 'Ada' },
              { field: 'owner.title', operator: Operator.Comparison.Equal, value: 'Grace' },
            ],
            operator: Operator.Logical.And,
          }],
          operator: Operator.Collection.All,
        },
      },
      {
        entity: 'Campaign',
        source: "members $contains (membership.role = 'GM')",
        structured: {
          field: 'members',
          filters: [{ field: 'membership.role', operator: Operator.Comparison.Equal, value: 'GM' }],
          operator: Operator.Comparison.Contains,
        },
      },
      {
        entity: 'User',
        source: 'pets $empty',
        structured: { field: 'pets', operator: Operator.Comparison.Empty },
      },
      {
        entity: 'User',
        source: 'pets !$empty',
        structured: {
          filters: [{ field: 'pets', operator: Operator.Comparison.Empty }],
          operator: Operator.Logical.Not,
        },
      },
    ]
    for (const queryCase of cases) {
      const fromSource = compileEntityQuery(relationshipDefinitions, queryCase.entity, {
        fields: ['id'],
        where: queryCase.source,
      })
      const fromStructure = compileEntityQuery(relationshipDefinitions, queryCase.entity, {
        fields: ['id'],
        where: queryCase.structured,
      })
      expect(fromSource.sql).toBe(fromStructure.sql)
      expect(fromSource.values).toEqual(fromStructure.values)
    }

    const bracketed = compileEntityQuery(relationshipDefinitions, 'User', {
      fields: ['id'],
      where: "pets $contains [(title = 'Ada'), (owner.title = 'Grace')]",
    })
    const grouped = compileEntityQuery(relationshipDefinitions, 'User', {
      fields: ['id'],
      where: "pets $contains (title = 'Ada' $and owner.title = 'Grace')",
    })
    expect(bracketed.sql.match(/IN \( SELECT DISTINCT/gu)).toHaveLength(2)
    expect(grouped.sql.match(/IN \( SELECT DISTINCT/gu)).toHaveLength(1)
    expect(bracketed.values).toEqual(['Ada', 'Grace', 25, 0])

    const all = compileEntityQuery(relationshipDefinitions, 'User', {
      fields: ['id'],
      where: "pets $all (title = 'Ada')",
    })
    const explicitNegation = compileEntityQuery(relationshipDefinitions, 'User', {
      fields: ['id'],
      where: "pets !$contains ($not (title = 'Ada'))",
    })
    expect(all.sql).toContain('NOT EXISTS (SELECT 1 FROM "authorized_Pet"')
    expect(explicitNegation.sql).toContain('IN ( SELECT DISTINCT "ct1"."owner.id" FROM "authorized_Pet"')
    expect(all.sql).not.toBe(explicitNegation.sql)
    expect(all.values).toEqual(explicitNegation.values)

    expect(compileEntityQuery(relationshipDefinitions, 'User', {
      fields: ['id'],
      where: "pets $contains (owner.title = 'Ada')",
    }).sql).toContain('LEFT JOIN "authorized_User"')
    expect(compileEntityQuery(relationshipDefinitions, 'Campaign', {
      fields: ['id'],
      where: "members $contains (membership.role = 'GM')",
    }).sql).toContain('"cj')
    expect(compileEntityQuery(relationshipDefinitions, 'User', {
      fields: ['id'],
      where: 'pets $empty',
    }).sql).toContain('NOT EXISTS (SELECT 1 FROM "authorized_Pet"')
  })

  test('rejects invalid collection predicates without changing the SQL path', () => {
    const invalidMember = [
      { entity: 'Pet', field: 'scores', message: 'Unknown scoped member field', path: '@.bad' },
      { entity: 'User', field: 'pets', message: 'Unknown field', path: 'missing' },
    ]
    for (const { entity, field, message, path } of invalidMember) {
      expect(() => compile(entity, `${field} $contains (${path} > 1)`)).toThrow(message)
      expect(() => compile(entity, {
        field,
        filters: [{ field: path, operator: Operator.Comparison.GreaterThan, value: 1 }],
        operator: Operator.Comparison.Contains,
      })).toThrow(message)
    }
    expect(() => compileEntityQuery(relationshipDefinitions, 'User', {
      fields: ['id'],
      where: { field: 'pets', filters: [], operator: Operator.Comparison.Contains },
    })).toThrow('non-empty filters')
    expect(() => compileEntityQuery(relationshipDefinitions, 'User', {
      fields: ['id'],
      where: "friends $contains (title = 'Ada')",
    })).toThrow('Unknown collection or array navigation')
    expect(() => compileEntityQuery(relationshipDefinitions, 'User', {
      fields: ['id'],
      where: "pets $contains (missing $contains (title = 'Ada'))",
    })).toThrow('Unknown collection or array navigation')
    expect(() => compileEntityQuery(relationshipDefinitions, 'Campaign', {
      fields: ['id'],
      where: "members $contains (membership.tags = 'urgent')",
    })).toThrow('not a scalar property')
    expect(() => compileEntityQuery(relationshipDefinitions, 'Campaign', {
      fields: ['id'],
      where: "members $contains (membership.unknown = 'x')",
    })).toThrow('Unknown relationship field')
    expect(() => compileEntityQuery(relationshipDefinitions, 'User', {
      fields: ['id'],
      where: "pets $contains (tags = 'urgent')",
    })).toThrow('requires an array operand')
    expect(() => compileEntityQuery(relationshipDefinitions, 'User', {
      fields: ['id'],
      where: "pets $contains (owner.unknown = 'x')",
    })).toThrow('Unknown field')
    expect(() => compileEntityQuery(relationshipDefinitions, 'User', {
      fields: ['id'],
      where: "pets $contains (owner > '00000000-0000-4000-8000-000000000001')",
    })).toThrow('not valid for reference identity')
    expect(() => compileEntityQuery(relationshipDefinitions, 'User', {
      fields: ['id'],
      where: { field: 'pets', operator: Operator.Comparison.Equal, value: null },
    })).toThrow('not valid for collection navigation')
    expect(() => compileEntityQuery(relationshipDefinitions, 'User', {
      fields: ['id'],
      where: {
        field: 'pets',
        filters: [{ field: 'title', operator: Operator.Comparison.Equal, value: 'Ada' }],
        operator: Operator.Collection.All,
      },
    })).not.toThrow()
    expect(() => compileEntityQuery(relationshipDefinitions, 'User', {
      fields: ['id'],
      where: { field: 'pets', filters: [], operator: Operator.Collection.All },
    })).toThrow('non-empty filters')
    expect(() => compileEntityQuery(relationshipDefinitions, 'User', {
      fields: ['id'],
      where: 'pets $contains []',
    })).toThrow('at least one requirement')
    expect(() => compileEntityQuery(relationshipDefinitions, 'User', {
      fields: ['id'],
      where: 'pets $all [(title = \'Ada\')]',
    })).toThrow('Expected "(" after $all')
    const deep = EntityDefinitions.load(JSON.stringify({
      entities: [
        {
          fields: [
            { field: 'id', format: 'UUID' },
            { field: 'manager', target: 'User', type: 'Entity' },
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
            { field: 'owner', inverse: 'pets', target: 'User', type: 'Entity' },
          ],
          name: 'Pet',
        },
      ],
    }))
    const deepPath = ['owner', ...Array.from({ length: 7 }, () => 'manager'), 'name'].join('.')
    const deepRequirement = (): Readonly<Record<string, unknown>> => ({
      field: deepPath,
      operator: Operator.Comparison.Equal,
      value: 'Ada',
    })
    expect(() => compileEntityQuery(deep, 'User', {
      fields: ['id'],
      where: {
        field: 'pets',
        filters: Array.from({ length: 4 }, deepRequirement),
        operator: Operator.Comparison.Contains,
      },
    })).not.toThrow()
  })

  test('rejects malformed or incompatible scalar operators before execution', () => {
    expect(() => Predicate.normalize(note, {
      field: 'title',
      operator: Operator.Comparison.Between,
      values: [1],
    })).toThrow()
    expect(() => SQL.where(definitions, 'Note', {
      field: 'active',
      operator: Operator.Comparison.GreaterThan,
      value: true,
    })).toThrow()
    expect(() => Predicate.normalize(note, {
      field: 'title',
      operator: Operator.Comparison.Empty,
      value: 'unexpected',
    })).toThrow()
    expect(() => QueryNormalizer.normalize(note, 'score $between [1]')).toThrow()
  })

  test('compiles nested collections and composed reference plus collection paths', () => {
    const nested = compileEntityQuery(nestedDefinitions, 'Pet', {
      fields: ['id'],
      limit: null,
      where: "toys $contains (label = 'ball')",
    })
    expect(nested.sql).toContain('IN ( SELECT DISTINCT "ct1"."pet.id" FROM "authorized_Toy"')
    expect(nested.sql).toContain('"pet.id"')

    const composed = compileEntityQuery(nestedDefinitions, 'Pet', {
      fields: ['id'],
      limit: null,
      where: "owner.pets $contains (label = 'Rex')",
    })
    expect(composed.sql).toContain('"b1"."id" IN ( SELECT DISTINCT "ct2"."owner.id" FROM "authorized_Pet"')
    expect(composed.sql).toContain('IN ( SELECT DISTINCT "ct2"."owner.id" FROM "authorized_Pet"')

    const memberNested = compileEntityQuery(nestedDefinitions, 'User', {
      fields: ['id'],
      limit: null,
      where: "pets $contains (toys $contains (label = 'ball'))",
    })
    expect(memberNested.sql.match(/IN \( SELECT DISTINCT/gu)).toHaveLength(2)
    expect(memberNested.sql).toContain('"pet.id"')

    const sameMember = compileEntityQuery(nestedDefinitions, 'User', {
      fields: ['id'],
      limit: null,
      where: "pets $contains (label = 'Rex' AND toys $contains (label = 'ball'))",
    })
    expect(sameMember.sql.match(/IN \( SELECT DISTINCT/gu)).toHaveLength(2)
    expect(sameMember.sql.match(/IN \( SELECT DISTINCT/gu)).toHaveLength(2)
  })
})
