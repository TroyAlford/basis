import { expect, test } from 'bun:test'
import { PostgresDatabase } from '../server/source/Database'
import { withBrowser } from './browser'
import { preparedE2E } from './e2eEnvironment'

test('prepares the shared in-process application', async () => {
  const { artifact, database, server, service, url } = preparedE2E()

  expect(server.port).toBeGreaterThan(0)
  expect((await withBrowser()).isConnected()).toBe(true)
  const response = await fetch(url)
  expect(response.status).toBe(200)
  expect(await response.text()).toContain('Application')
  expect(await database.query<{ code: string }>('MigrationProbe', { fields: ['code'] }))
    .toEqual([{ code: 'chain-applied' }])

  const appRole = artifact.appRole ?? 'basis_app'
  const ownerUrl = await service.ownerUrl()
  const port = await service.publishedPort()
  const publicUrl = await service.provisionApplicationRole(ownerUrl, appRole, port, 'public')
  const publicDatabase = new PostgresDatabase(publicUrl)
  try {
    await publicDatabase.connect()
    const [publicPath] = await publicDatabase.sql<{ search_path: string }[]>`SHOW search_path`
    expect(publicPath?.search_path).toBe('public, basis, pg_temp')
  } finally {
    await publicDatabase.close()
  }

  const customUrl = await service.provisionApplicationRole(ownerUrl, appRole, port, artifact.schema)
  const customDatabase = new PostgresDatabase(customUrl)
  try {
    await customDatabase.connect()
    const [customPath] = await customDatabase.sql<{ search_path: string }[]>`SHOW search_path`
    expect(customPath?.search_path).toBe(`${artifact.schema}, public, basis, pg_temp`)
  } finally {
    await customDatabase.close()
  }
})
