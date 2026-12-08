import { expect } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { SEED_DIRECTORY, SEED_SCHEMA } from '../../../testing/database/seed/seed'
import { e2e } from '../../testing'
import { preparedE2E } from '../../testing/e2eEnvironment'
import { compileEntityQuery, queryEntity } from './Database'
import { EntityDefinitions } from './EntityDefinitions'
import { Operator } from './Operator'

/*
 * The deterministic query-plan dataset is loaded into the canonical run-owned
 * service during E2E preparation. This proof selects the seeded schema
 * transaction-locally on that same service; it never starts a second container.
 */

e2e('queries prebuilt polymorphic descendants with indexed names', async () => {
  const entities = EntityDefinitions.load(JSON.stringify({
    entities: [
      {
        fields: [
          { field: 'id', format: 'Snowflake' },
          { field: 'nickname', type: 'String' },
        ],
        name: 'Pet',
      },
      {
        extends: 'Pet',
        fields: [{ field: 'breed', type: 'String' }],
        name: 'Dog',
      },
      {
        extends: 'Pet',
        fields: [{ field: 'indoor', type: 'Boolean' }],
        name: 'Cat',
      },
    ],
  }))

  const environment = preparedE2E()
  await environment.database.asOwner(async owner => {
    await owner.tx(async sql => {
      const seedSql = readFileSync(join(SEED_DIRECTORY, 'seed.sql'), 'utf8')
        .replace(/^begin;\s*/i, '')
        .replace(/\s*commit;\s*$/i, '')
      await sql.unsafe(seedSql).simple()
      await sql.unsafe(`SET LOCAL search_path TO "${SEED_SCHEMA}"`).simple()

      const options = {
        fields: ['id', 'name', 'entity', 'nickname'],
        limit: 10,
        orderBy: 'name',
        where: { field: 'name', operator: Operator.Comparison.Contains, value: 'pet-012345' },
      } as const
      const rows = await queryEntity<{
        entity: string,
        id: string,
        name: string,
        nickname: string,
      }>(sql, entities, 'Pet', options)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        entity: 'Cat',
        id: '12345',
        name: 'pet-012345',
        nickname: 'pet-12345',
      })

      const pageOne = await queryEntity<{ name: string }>(sql, entities, 'Pet', {
        fields: ['name'],
        limit: 3,
        orderBy: 'name',
      })
      const pageTwo = await queryEntity<{ name: string }>(sql, entities, 'Pet', {
        fields: ['name'],
        limit: 3,
        offset: 3,
        orderBy: 'name',
      })
      expect(pageOne.map(row => row.name)).toEqual(['pet-000001', 'pet-000002', 'pet-000003'])
      expect(pageTwo.map(row => row.name)).toEqual(['pet-000004', 'pet-000005', 'pet-000006'])

      expect(await queryEntity<{ name: string }>(sql, entities, 'Pet', {
        fields: ['name'],
        limit: 1,
        orderBy: [],
      })).toEqual([{ name: 'pet-000001' }])

      const compiled = compileEntityQuery(entities, 'Pet', options)
      const plan = await sql.unsafe<Record<string, string>[]>(
        `EXPLAIN (FORMAT TEXT) ${compiled.sql}`,
        [...compiled.values],
      )
      expect(plan.map(row => Object.values(row).join('\n')).join('\n'))
        .toContain('Entity_name_trgm_idx')
    })
  })
})
