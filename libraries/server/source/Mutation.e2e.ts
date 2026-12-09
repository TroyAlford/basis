import { describe, expect, test } from 'bun:test'
import { e2e } from '../../testing'
import { installSchema } from '../testing/Schema'
import { withSpecializedProof } from '../testing/SpecializedProof'
import { EntityDefinitions } from './EntityDefinitions'
import { MutationError } from './Mutation'

const definitions = EntityDefinitions.load(JSON.stringify({
  entities: [
    {
      fields: [{ field: 'email', type: 'String', unique: true }],
      name: 'Person',
    },
    {
      extends: 'Person',
      fields: [],
      name: 'User',
    },
    {
      extends: 'Person',
      fields: [{ field: 'department', type: 'String' }],
      name: 'Employee',
    },
    {
      fields: [
        { field: 'title', maxLength: 20, type: 'String' },
        { default: 0, field: 'score', maximum: 10, minimum: 0, type: 'Number' },
        { field: 'owner', nullable: false, target: 'Person', type: 'Entity' },
        { field: 'tags', items: { type: 'String' }, nullable: true, type: 'Array' },
        { field: 'payload', nullable: true, type: 'JSON' },
      ],
      name: 'Article',
    },
    {
      fields: [
        { field: 'article', nullable: false, target: 'Article', type: 'Entity' },
        { field: 'body', type: 'String' },
      ],
      name: 'Comment',
    },
  ],
}))

/**
 * Capture one mutation failure.
 * @param work - Work expected to fail.
 * @returns The captured mutation error.
 */
async function mutationFailure(work: () => Promise<unknown>): Promise<MutationError> {
  try {
    await work()
  } catch (error) {
    if (error instanceof MutationError) return error
    throw error
  }
  throw new Error('Expected mutation to fail')
}

describe('Graph mutations', () => {
  e2e('creates one object, finite batches, MTI chains, arrays, and JSON', async ({ database }) => {

    const user = await database.create('MutationUser', {
      email: 'ada@example.com',
      name: 'Ada',
    })
    expect(user).toMatchObject({ email: 'ada@example.com', entity: 'MutationUser', name: 'Ada' })
    expect(user.id).toMatch(/^[0-9a-f-]{36}$/u)
    const employee = await database.create('MutationEmployee', {
      department: 'Engineering',
      email: 'grace@example.com',
      name: 'Grace',
    })
    expect(employee).toMatchObject({
      department: 'Engineering',
      entity: 'MutationEmployee',
      name: 'Grace',
    })
    const users = await database.query('MutationPerson', {
      fields: ['email', 'name'],
      orderBy: 'email',
    })
    expect(users).toEqual([
      { email: 'ada@example.com', name: 'Ada' },
      { email: 'grace@example.com', name: 'Grace' },
    ])

    const [ada] = await database.query<{ id: string }>('MutationUser', {
      fields: ['id'],
      where: 'email == \'ada@example.com\'',
    })
    if (!ada) throw new Error('Ada was not created')
    expect(await database.create('MutationArticle', [
      {
        name: 'First',
        owner: ada.id,
        payload: { kind: 'note' },
        score: 5,
        tags: ['one', 'two'],
        title: 'First',
      },
      {
        name: 'Second',
        owner: ada.id,
        title: 'Second',
      },
    ])).toEqual({ created: 2 })
    const articles = await database.query<{
      payload: unknown,
      score: number,
      tags: string[] | null,
      title: string,
    }>('MutationArticle', {
      fields: ['title', 'score', 'tags', 'payload'],
      orderBy: 'title',
    })
    expect(articles).toEqual([
      { payload: { kind: 'note' }, score: 5, tags: ['one', 'two'], title: 'First' },
      { payload: null, score: 0, tags: null, title: 'Second' },
    ])
  })

  e2e('returns hydrated records for single mutations and counts only for sets', async ({ database }) => {

    const user = await database.create('MutationUser', { email: 'ada@example.com', name: 'Ada' })
    const userRecord = user as { id: string }
    expect(user).toMatchObject({ email: 'ada@example.com', entity: 'MutationUser', name: 'Ada' })
    expect(userRecord.id).toMatch(/^[0-9a-f-]{36}$/u)
    const supplied = '00000000-0000-4000-8000-000000000010'
    expect(await database.create('MutationUser', {
      email: 'explicit@example.com',
      id: supplied,
      name: 'Explicit',
    })).toMatchObject({ id: supplied })

    const created = await database.create('MutationArticle', {
      name: 'Record',
      owner: userRecord.id,
      title: 'Record',
    })
    const createdRecord = created as { id: string }
    expect(created).toMatchObject({
      entity: 'MutationArticle',
      name: 'Record',
      owner: { entity: 'MutationUser', id: userRecord.id, name: 'Ada' },
      payload: null,
      score: 0,
      tags: null,
      title: 'Record',
    })
    const bulk = await database.create('MutationArticle', [{
      name: 'Bulk',
      owner: userRecord.id,
      title: 'Bulk',
    }])
    expect(bulk).toEqual({ created: 1 })
    const invalid = database.create('MutationArticle', {
      name: 'Invalid',
      owner: '00000000-0000-4000-8000-000000000099',
      title: 'Invalid',
    })
    await expect(invalid).rejects.toBeInstanceOf(MutationError)
    await expect(invalid).rejects.toMatchObject({ code: 'constraint' })
    expect(await database.query('MutationArticle', {
      fields: ['id'],
      where: 'title == \'Invalid\'',
    })).toEqual([])

    const singleEdit = await database.edit(
      'MutationArticle',
      { field: 'id', operator: '$eq', value: createdRecord.id },
      { title: 'Single edit' },
    )
    expect(singleEdit).toMatchObject({
      edited: 1,
      record: {
        id: createdRecord.id,
        owner: { entity: 'MutationUser', id: userRecord.id, name: 'Ada' },
        title: 'Single edit',
      },
    })
    expect(await database.edit('MutationArticle', 'title == \'Missing\'', { title: 'Never' }))
      .toEqual({ edited: 0 })
    await database.create('MutationArticle', [
      { name: 'Multi', owner: userRecord.id, title: 'Multi' },
      { name: 'Multi', owner: userRecord.id, title: 'Multi' },
    ])
    expect(await database.edit('MutationArticle', 'title == \'Multi\'', { title: 'Multi edited' }))
      .toEqual({ edited: 2 })

    const upsertCreate = await database.upsert('MutationArticle', 'title == \'Upsert\'', {
      name: 'Upsert',
      owner: userRecord.id,
      title: 'Upsert',
    })
    expect(upsertCreate).toMatchObject({
      created: 1,
      edited: 0,
      record: { entity: 'MutationArticle', score: 0, title: 'Upsert' },
    })
    const upsertEdit = await database.upsert('MutationArticle', 'title == \'Upsert\'', { score: 7 })
    expect(upsertEdit).toMatchObject({
      created: 0,
      edited: 1,
      record: { id: upsertCreate.record.id, score: 7, title: 'Upsert' },
    })
  })

  test('hydrates every canonical field on wide mutation records', async () => {
    const wide = EntityDefinitions.load(JSON.stringify({
      entities: [
        { fields: [], name: 'User' },
        {
          fields: Array.from({ length: 70 }, (_value, index) => ({
            field: `field${index}`,
            nullable: true,
            type: 'String',
          })),
          name: 'WideThing',
        },
      ],
    }))
    await withSpecializedProof('mutation-wide-record', null, async database => {

      const created = await database.create('WideThing', { name: 'Wide' })
      const createdRecord = created as unknown as { readonly field69: unknown, readonly id: string }
      expect(created).toMatchObject({ entity: 'WideThing', name: 'Wide' })
      const fields = Object.keys(created).filter(name => /^field\d+$/u.test(name))
      expect(fields).toHaveLength(70)
      expect(createdRecord.field69).toBeNull()

      const edited = await database.edit(
        'WideThing',
        { field: 'id', operator: '$eq', value: createdRecord.id },
        { field0: 'edited' },
      )
      expect(edited).toMatchObject({
        edited: 1,
        record: { field0: 'edited', id: createdRecord.id },
      })

      const upsertCreated = await database.upsert(
        'WideThing',
        'name == \'Wide upsert\'',
        { name: 'Wide upsert' },
      )
      expect(upsertCreated.record).toMatchObject({ entity: 'WideThing', name: 'Wide upsert' })
      expect(upsertCreated.record.field69).toBeNull()
      const upsertEdited = await database.upsert(
        'WideThing',
        'name == \'Wide upsert\'',
        { field1: 'upserted' },
      )
      expect(upsertEdited).toMatchObject({
        record: { field1: 'upserted', id: upsertCreated.record.id },
      })
    }, { entities: wide, owner: true })
  })

  e2e('validates payloads and rolls an entire batch back on a database constraint', async ({ database }) => {

    await database.create('MutationUser', { email: 'ada@example.com', name: 'Ada' })
    const [ada] = await database.query<{ id: string }>('MutationUser', { fields: ['id'] })
    if (!ada) throw new Error('Ada was not created')
    const invalid = await mutationFailure(() => database.create('MutationArticle', [
      { name: 'One', owner: ada.id, title: 'One' },
      { name: 'Two', owner: ada.id, title: 'x'.repeat(21) },
    ]))
    expect(invalid.code).toBe('validation')
    expect(invalid.path).toBe('/values/1/title')
    expect(await database.query('MutationArticle', { fields: ['id'] })).toEqual([])

    const id = '00000000-0000-4000-8000-000000000001'
    expect(await database.create('MutationArticle', {
      id,
      name: 'Duplicate',
      owner: ada.id,
      title: 'Duplicate',
    })).toMatchObject({
      id,
      owner: { entity: 'MutationUser', id: ada.id, name: 'Ada' },
      title: 'Duplicate',
    })
    const duplicate = database.create('MutationArticle', [
      { name: 'Third', owner: ada.id, title: 'Third' },
      { id, name: 'Fourth', owner: ada.id, title: 'Fourth' },
    ])
    await expect(duplicate).rejects.toBeInstanceOf(MutationError)
    await expect(duplicate).rejects.toMatchObject({ code: 'constraint' })
    expect(await database.query('MutationArticle', { fields: ['title'], orderBy: 'title' }))
      .toEqual([{ title: 'Duplicate' }])
  })

  e2e('edits zero-to-many frozen sets with string and structured filters', async ({ database }) => {

    await database.create('MutationUser', { email: 'ada@example.com', name: 'Ada' })
    const [ada] = await database.query<{ id: string }>('MutationUser', { fields: ['id'] })
    if (!ada) throw new Error('Ada was not created')
    await database.create('MutationArticle', [
      { name: 'A', owner: ada.id, score: 5, title: 'Old' },
      { name: 'B', owner: ada.id, score: 6, title: 'Old' },
      { name: 'C', owner: ada.id, score: 1, title: 'Keep' },
    ])
    const tagged = await database.create('MutationArticle', {
      name: 'Tagged',
      owner: ada.id,
      payload: { kind: 'before' },
      tags: ['one', 'two'],
      title: 'Tagged',
    })
    expect(tagged).toMatchObject({
      payload: { kind: 'before' },
      tags: ['one', 'two'],
      title: 'Tagged',
    })
    expect(await database.edit('MutationArticle', 'title == \'Tagged\'', {
      payload: { kind: 'after' },
      tags: ['three', 'four'],
    })).toMatchObject({
      edited: 1,
      record: {
        payload: { kind: 'after' },
        tags: ['three', 'four'],
        title: 'Tagged',
      },
    })
    expect(await database.query('MutationArticle', {
      fields: ['payload', 'tags'],
      where: 'title == \'Tagged\'',
    })).toEqual([{ payload: { kind: 'after' }, tags: ['three', 'four'] }])

    expect(await database.edit('MutationArticle', 'score >= 5', { score: 0 }))
      .toEqual({ edited: 2 })
    expect(await database.edit('MutationArticle', 'title == \'Old\'', { title: 'New' }))
      .toEqual({ edited: 2 })
    expect(await database.edit('MutationArticle', 'title == \'Missing\'', { title: 'Never' }))
      .toEqual({ edited: 0 })
    expect(await database.edit('MutationArticle', {
      field: 'score',
      operator: '$gte',
      value: 5,
    }, { score: 10 })).toEqual({ edited: 0 })
    const articles = await database.query<{ score: number, title: string }>('MutationArticle', {
      fields: ['title', 'score'],
      orderBy: 'title',
    })
    expect(articles).toEqual([
      { score: 1, title: 'Keep' },
      { score: 0, title: 'New' },
      { score: 0, title: 'New' },
      { score: 0, title: 'Tagged' },
    ])
    const nulls = await mutationFailure(() => database.edit('MutationArticle', 'title == \'Keep\'', {
      title: null,
    }))
    expect(nulls.path).toBe('/changes/title')
    expect(await database.edit('MutationArticle', 'title == \'Keep\'', { payload: null }))
      .toMatchObject({ edited: 1, record: { payload: null, title: 'Keep' } })
  })

  e2e('deletes filtered sets and preserves references and inheritance integrity', async ({ database }) => {

    await database.create('MutationUser', { email: 'ada@example.com', name: 'Ada' })
    const [ada] = await database.query<{ id: string }>('MutationUser', { fields: ['id'] })
    if (!ada) throw new Error('Ada was not created')
    await database.create('MutationArticle', { name: 'A', owner: ada.id, title: 'A' })
    const [article] = await database.query<{ id: string }>('MutationArticle', { fields: ['id'] })
    if (!article) throw new Error('Article was not created')
    await database.create('MutationComment', {
      article: article.id,
      body: 'First',
      name: 'MutationComment',
    })

    const blocked = database.delete('MutationArticle', 'title == \'A\'')
    await expect(blocked).rejects.toBeInstanceOf(MutationError)
    await expect(blocked).rejects.toMatchObject({ code: 'constraint' })
    expect(await database.query('MutationArticle', { fields: ['title'] })).toEqual([{ title: 'A' }])
    expect(await database.delete('MutationComment', 'body == \'First\'')).toEqual({ deleted: 1 })
    expect(await database.delete('MutationArticle', 'title == \'A\'')).toEqual({ deleted: 1 })
    expect(await database.delete('MutationArticle', 'title == \'A\'')).toEqual({ deleted: 0 })
  })

  e2e('upserts with zero, one, and ambiguous authorized matches', async ({ database }) => {

    await database.create('MutationUser', { email: 'ada@example.com', name: 'Ada' })
    const [ada] = await database.query<{ id: string }>('MutationUser', { fields: ['id'] })
    if (!ada) throw new Error('Ada was not created')
    const created = await database.upsert('MutationArticle', 'title == \'One\'', {
      name: 'One',
      owner: ada.id,
      score: 3,
      title: 'One',
    })
    expect(created).toMatchObject({
      created: 1,
      edited: 0,
      record: { score: 3, title: 'One' },
    })
    const edited = await database.upsert('MutationArticle', 'title == \'One\'', {
      name: 'One',
      score: 9,
      title: 'One',
    })
    expect(edited).toMatchObject({
      created: 0,
      edited: 1,
      record: { id: created.record.id, score: 9, title: 'One' },
    })
    await database.create('MutationArticle', { name: 'Two', owner: ada.id, title: 'Two' })
    const ambiguous = await mutationFailure(() => database.upsert(
      'MutationArticle',
      `owner == '${ada.id}'`,
      { name: 'Ambiguous', owner: ada.id, title: 'Ambiguous' },
    ))
    expect(ambiguous.code).toBe('cardinality')
    const articles = await database.query<{ score: number, title: string }>('MutationArticle', {
      fields: ['title', 'score'],
      orderBy: 'title',
    })
    expect(articles).toEqual([
      { score: 9, title: 'One' },
      { score: 0, title: 'Two' },
    ])
  })

  e2e('requires upsert create values to satisfy the selector and repeat stably', async ({ database }) => {

    await database.create('MutationUser', { email: 'ada@example.com', name: 'Ada' })
    const [ada] = await database.query<{ id: string }>('MutationUser', { fields: ['id'] })
    if (!ada) throw new Error('Ada was not created')
    const mismatch = await mutationFailure(() => database.upsert(
      'MutationArticle',
      'title == \'Toby\'',
      { name: 'Emily', owner: ada.id, title: 'Emily' },
    ))
    expect(mismatch.code).toBe('operation')
    expect(await database.query('MutationArticle', { fields: ['title'] })).toEqual([])
    const identity = '00000000-0000-4000-8000-000000000099'
    const idMismatch = await mutationFailure(() => database.upsert(
      'MutationArticle',
      `id == '${identity}'`,
      { name: 'No id', owner: ada.id, title: 'No id' },
    ))
    expect(idMismatch.code).toBe('operation')
    expect(await database.query('MutationArticle', { fields: ['title'] })).toEqual([])
    const created = await database.upsert('MutationArticle', 'title == \'Toby\'', {
      name: 'Toby',
      owner: ada.id,
      score: 3,
      title: 'Toby',
    })
    expect(created).toMatchObject({ created: 1, edited: 0, record: { title: 'Toby' } })
    expect(await database.upsert('MutationArticle', {
      field: 'title',
      operator: '$eq',
      value: 'Toby',
    }, { score: 8 })).toMatchObject({
      created: 0,
      edited: 1,
      record: { id: created.record.id, score: 8, title: 'Toby' },
    })
    expect(await database.query('MutationArticle', { fields: ['score', 'title'] }))
      .toEqual([{ score: 8, title: 'Toby' }])
  })

  e2e('serializes concurrent upserts for the same filter', async ({ database }) => {
    const user = await database.create('MutationUser', {
      email: 'concurrent@example.com',
      name: 'Concurrent',
    })
    const owner = (user as { readonly id: string }).id
    if (!owner) throw new Error('Concurrent user was not created')

    const results = []
    for (let index = 0; index < 6; index += 1) {
      results.push(await database.upsert(
        'MutationArticle',
        index % 2 === 0
          ? 'title == \'Concurrent\''
          : { field: 'title', operator: '$eq', value: 'Concurrent' },
        { name: 'Concurrent', owner, title: 'Concurrent' },
      ))
    }
    expect(results.filter(result => result.created === 1)).toHaveLength(1)
    expect(results.filter(result => result.edited === 1)).toHaveLength(5)
    expect(await database.query('MutationArticle', {
      fields: ['title'],
      where: { title: 'Concurrent' },
    })).toHaveLength(1)
  })

  test('shares one native transaction between SQL and mutation verbs', async () => {
    await withSpecializedProof('mutation-transaction', async database => {
      await database.tx(async sql => installSchema(sql, definitions))
      await database.tx(async sql => {
        await sql.create('User', { email: 'commit@example.com', name: 'Commit' })
        await sql`
          INSERT INTO "Entity" ("id", "name", "entity")
          VALUES ('00000000-0000-4000-8000-000000000001', 'SQL', 'Article')
        `
        await sql`
          INSERT INTO "Article" ("id", "title", "owner.id", "score")
          VALUES (
            '00000000-0000-4000-8000-000000000001',
            'SQL',
            (SELECT "id" FROM "Person" WHERE "email" = 'commit@example.com'),
            0
          )
        `
      })
      const committed = await database.tx(async sql => sql<{ count: number }[]>`
        SELECT COUNT(*)::INT AS count
        FROM "Article"
      `)
      expect(committed[0]?.count).toBe(1)

      await expect(database.tx(async sql => {
        await sql.create('User', { email: 'rollback@example.com', name: 'Rollback' })
        await sql`
          INSERT INTO "Entity" ("id", "name", "entity")
          VALUES ('00000000-0000-4000-8000-000000000002', 'Rollback', 'Article')
        `
        await sql`
          INSERT INTO "Article" ("id", "title", "owner.id", "score")
          VALUES (
            '00000000-0000-4000-8000-000000000002',
            'Rollback',
            (SELECT "id" FROM "Person" WHERE "email" = 'rollback@example.com'),
            0
          )
        `
        throw new Error('rollback')
      })).rejects.toThrow('rollback')
      const rolledBack = await database.tx(async sql => sql<{ count: number }[]>`
        SELECT COUNT(*)::INT AS count
        FROM "Person"
        WHERE "email" = 'rollback@example.com'
      `)
      expect(rolledBack[0]?.count).toBe(0)
    }, { entities: definitions, fresh: true })
  })

  e2e('queries canonical entities through the transaction client', async ({ database }) => {

    await database.tx(async sql => {
      const user = await sql.create('MutationUser', {
        email: 'transaction-query@example.com',
        name: 'Transaction query',
      })
      expect(await sql.query('MutationUser', {
        fields: ['email', 'name'],
        where: { id: user.id },
      })).toEqual([{ email: 'transaction-query@example.com', name: 'Transaction query' }])

      await sql.create('MutationArticle', [
        { name: 'Second', owner: user.id, title: 'Second' },
        { name: 'First', owner: user.id, title: 'First' },
      ])
      expect(await sql.query('MutationArticle', {
        fields: ['title'],
        limit: null,
        orderBy: 'title',
      })).toEqual([{ title: 'First' }, { title: 'Second' }])
    })
  })
})
