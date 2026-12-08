import { expect } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { PostgresDatabase } from '../server/source/Database'
import { e2e } from './e2e'
import { preparedE2E } from './e2eEnvironment'

const rollbackCode = `rollback-${randomUUID()}`
const actor = randomUUID()

e2e('prepares the shared in-process application', async ({ artifact, database, request, visit }) => {
  const response = await request('/')
  expect(response.status).toBe(200)
  expect(await response.text()).toContain('Application')
  await visit('/', async page => {
    expect(await page.textContent('body')).toContain('Application')
  })
  expect(await database.query<{ code: string }>('MigrationProbe', { fields: ['code'] }))
    .toEqual([{ code: 'chain-applied' }])

  const { service } = preparedE2E()
  const appRole = artifact.appRole ?? 'basis_app'
  const ownerUrl = await service.ownerUrl()
  const port = await service.publishedPort()

  const observe = async (schema: string): Promise<string> => {
    const appUrl = await service.provisionApplicationRole(ownerUrl, appRole, port, schema)
    const connection = new PostgresDatabase(appUrl)
    let failure: Error | null = null
    let observed: string | undefined
    try {
      await connection.connect()
      observed = (await connection.sql<{ search_path: string }[]>`SHOW search_path`)[0]?.search_path
    } catch (error) {
      failure = error instanceof Error ? error : new Error(String(error))
    }
    let cleanupFailure: Error | null = null
    try {
      await connection.close()
    } catch (error) {
      cleanupFailure = error instanceof Error ? error : new Error(String(error))
    }
    if (failure !== null && cleanupFailure !== null) {
      throw new AggregateError(
        [failure, cleanupFailure],
        `Basis: ${schema} search-path proof and cleanup failed`,
      )
    }
    if (failure !== null) throw failure
    if (cleanupFailure !== null) throw cleanupFailure
    if (observed === undefined) {
      throw new Error(`Basis: ${schema} search-path proof returned no row`)
    }
    return observed
  }

  let publicPath: string | undefined
  let customPath: string | undefined
  let proofFailure: Error | null = null
  let restoreFailure: Error | null = null
  try {
    publicPath = await observe('public')
    customPath = await observe(artifact.schema)
  } catch (error) {
    proofFailure = error instanceof Error ? error : new Error(String(error))
  } finally {
    try {
      await service.provisionApplicationRole(ownerUrl, appRole, port, artifact.schema)
    } catch (error) {
      restoreFailure = error instanceof Error ? error : new Error(String(error))
    }
  }
  if (proofFailure !== null && restoreFailure !== null) {
    throw new AggregateError(
      [proofFailure, restoreFailure],
      'Basis: role reconciliation proof and restoration failed',
    )
  }
  if (proofFailure !== null) throw proofFailure
  if (restoreFailure !== null) throw restoreFailure
  expect(publicPath).toBe('public, basis, pg_temp')
  expect(customPath).toBe(`${artifact.schema}, public, basis, pg_temp`)
})

e2e('binds the configured actor to the test transaction', async ({ database }) => {
  const [row] = await database.sql<{ actor: string | null }[]>`
    SELECT current_setting('actor.id', TRUE) AS actor
  `
  expect(row?.actor).toBe(actor)
}, { actor })

e2e.serial('makes writes visible inside the test transaction', async ({ database }) => {
  await database.create('MigrationProbe', { code: rollbackCode, name: rollbackCode })
  expect(await database.query<{ code: string }>('MigrationProbe', {
    fields: ['code'],
    where: { code: rollbackCode },
  })).toEqual([{ code: rollbackCode }])
})

e2e.serial('rolls back test transaction writes', async ({ database }) => {
  expect(await database.query<{ code: string }>('MigrationProbe', {
    fields: ['code'],
    where: { code: rollbackCode },
  })).toEqual([])
})
