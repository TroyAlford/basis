import { Action, DDL, Graph, Security } from 'basis/server'
import { tempDirectory } from 'basis/testing'
import { expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadApplicationModel } from './ApplicationModel'
import { artifactChecksum } from './Schema'

const graphInput = {
  entities: [{
    fields: [{ field: 'label', type: 'String' }],
    name: 'LoaderProbe',
    security: {
      [Action.Create]: Security.Public,
      [Action.Read]: Security.Public,
    },
  }],
  schema: 'loader_probe',
} as const

test('prefers committed migrations without importing a root release module', async () => {
  const root = tempDirectory('application-model-loader')
  const graph = new Graph(graphInput)
  const plan = DDL.plan({
    actual: {
      constraints: [],
      extensions: [],
      functions: [],
      policies: [],
      tables: [],
      triggers: [],
    },
    appRole: 'basis_app',
    desired: graph,
  })
  const artifact = DDL.review(plan, {
    appRole: 'basis_app',
    schema: graph.schema,
    version: '0001-test',
  })
  mkdirSync(join(root, 'migrations'), { recursive: true })
  writeFileSync(join(root, 'migrations', '0001-test.json'), `${JSON.stringify(artifact, null, 2)}\n`)
  writeFileSync(join(root, 'migrations', 'manifest.json'), `${JSON.stringify({
    migrations: ['0001-test.json'],
    version: 'loader-test',
  }, null, 2)}\n`)
  writeFileSync(
    join(root, 'graph.ts'),
    'import { Graph } from \'basis/server\'\n' +
    `export default new Graph(${JSON.stringify(graphInput)})\n`,
  )
  writeFileSync(
    join(root, 'release.ts'),
    'throw new Error(\'release.ts must not be imported when committed migrations exist\')\n',
  )

  const model = await loadApplicationModel(root)
  expect(model.artifact.version).toBe('0001-test')
  expect(model.migrations).toBe(join(root, 'migrations'))

  const delta = { ...artifact, catalogHash: DDL.hash('catalog'), expected: undefined }
  const compact = { ...delta, checksum: artifactChecksum(delta) }
  const filename = join(model.migrations, '0001-test.json')
  const latest = join(model.migrations, 'latest.json')
  writeFileSync(filename, JSON.stringify(compact))
  await expect(loadApplicationModel(root)).rejects.toThrow(/latest.json/u)
  writeFileSync(latest, JSON.stringify({ ...artifact.expected, tables: [] }))
  await expect(loadApplicationModel(root)).rejects.toMatchObject({ code: 'MIGRATION_CHECKSUM' })
  writeFileSync(latest, JSON.stringify(artifact.expected))
  const loaded = await loadApplicationModel(root)
  expect(loaded.artifact).toEqual(JSON.parse(JSON.stringify({ ...compact, expected: artifact.expected })))
  writeFileSync(filename, JSON.stringify({ ...compact, catalogHash: DDL.hash('changed') }))
  await expect(loadApplicationModel(root)).rejects.toMatchObject({ code: 'MIGRATION_CHECKSUM' })
})
