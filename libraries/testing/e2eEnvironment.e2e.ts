import { expect, test } from 'bun:test'
import { withBrowser } from './browser'
import { preparedE2E } from './e2eEnvironment'

test('prepares the shared in-process application', async () => {
  const { database, server, url } = preparedE2E()

  expect(server.port).toBeGreaterThan(0)
  expect((await withBrowser()).isConnected()).toBe(true)
  const response = await fetch(url)
  expect(response.status).toBe(200)
  expect(await response.text()).toContain('Application')
  expect(await database.query<{ code: string }>('MigrationProbe', { fields: ['code'] }))
    .toEqual([{ code: 'chain-applied' }])
})
