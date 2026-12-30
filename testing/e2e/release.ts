import type { MigrationArtifact } from 'basis/server'
import { DDL, Graph } from 'basis/server'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { OwnerDatabase } from '../../libraries/server/source/Database'
import { referenceGraph } from './graph'

const APP_ROLE = 'basis_app'
const CHAIN_LABEL_ID = '00000000-0000-4000-8000-0000000099a1'
const CHAIN_LABEL_SQL = [
  `INSERT INTO "${referenceGraph.schema}"."Entity" ("id", "name", "entity")`,
  `VALUES ('${CHAIN_LABEL_ID}', 'Chain applied', 'Label') ON CONFLICT ("id") DO NOTHING;`,
  `INSERT INTO "${referenceGraph.schema}"."Label" ("id", "code", "color")`,
  `VALUES ('${CHAIN_LABEL_ID}', 'chain-applied', '#000000') ON CONFLICT ("code") DO NOTHING`,
].join(' ')

/**
 * Build the authored initial version by removing the one release-only field.
 * @returns The initial application Graph.
 */
function initialGraph(): Graph {
  const serialized = JSON.parse(JSON.stringify(referenceGraph)) as {
    [key: string]: unknown,
    entities: { fields: { field: string }[], name: string }[],
  }
  const label = serialized.entities.find(entity => entity.name === 'Label')
  if (label === undefined) throw new Error('Reference Graph is missing the Label entity')
  label.fields = label.fields.filter(field => field.field !== 'sortOrder')
  return new Graph(serialized as never)
}

/**
 * Generate the reference application's reviewed migration chain.
 *
 * Generation uses the same canonical DDL plan/review path as an application,
 * applies the initial artifact in a disposable transaction to derive the next
 * source snapshot, then rolls that transaction back before returning. The E2E
 * environment applies and verifies the returned chain through its normal path.
 * @param directory - Run-scoped directory receiving the serialized artifacts.
 * @param owner - Prepared owner transaction capability.
 */
export async function prepareMigrations(directory: string, owner: OwnerDatabase): Promise<void> {
  let initial: MigrationArtifact | undefined
  let release: MigrationArtifact | undefined
  let latest: MigrationArtifact['expected']
  const rollback = new Error('reference migration generation rollback')

  try {
    await owner.tx(async sql => {
      const initialSource = await DDL.introspect(sql)
      const base = initialGraph()
      initial = DDL.review(DDL.plan({
        actual: initialSource,
        appRole: APP_ROLE,
        desired: base,
        superuser: true,
      }), {
        appRole: APP_ROLE,
        schema: referenceGraph.schema,
        superuser: true,
        version: '0001-initial',
      })
      await DDL.apply(sql, initial)
      const releaseSource = await DDL.introspect(sql)
      const releasePlan = DDL.plan({
        actual: releaseSource,
        appRole: APP_ROLE,
        desired: referenceGraph,
        previous: base,
        previousPhysical: initial.expected,
        superuser: true,
      })
      initial = await DDL.compact(sql, initial)
      const dataOperationId = 'data:seed-chain-applied-label'
      const sortOrderOperation = releasePlan.operations.find(
        operation => operation.id === 'column:Label:sortOrder',
      )
      if (sortOrderOperation === undefined) {
        throw new Error('Reference release is missing the Label.sortOrder column operation')
      }
      release = DDL.review({
        ...releasePlan,
        operations: [
          ...releasePlan.operations,
          {
            dependsOn: [],
            id: dataOperationId,
            kind: 'table',
            preconditions: [
              'Label exists from 0001-initial and Label.sortOrder exists from this release',
            ],
            risk: 'data',
            sql: CHAIN_LABEL_SQL,
            target: 'Label:chain-applied',
          },
        ],
      }, {
        appRole: APP_ROLE,
        resolutions: [{
          approved: true,
          operationId: sortOrderOperation.id,
          reason: 'Add the reviewed Label.sortOrder default.',
          sql: sortOrderOperation.sql,
        }, {
          approved: true,
          operationId: dataOperationId,
          reason: 'Seed the release-only chain-applied Label.',
          sql: CHAIN_LABEL_SQL,
        }],
        schema: referenceGraph.schema,
        superuser: true,
        version: '0002-release',
      })
      await DDL.apply(sql, release)
      latest = release.expected
      release = await DDL.compact(sql, release)
      throw rollback
    })
  } catch (error) {
    if (error !== rollback) throw error
  }
  if (initial === undefined || release === undefined || latest === undefined) {
    throw new Error('Reference migration generation did not produce both artifacts')
  }

  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, '0001-initial.json'), `${JSON.stringify(initial, null, 2)}\n`)
  await writeFile(join(directory, '0002-release.json'), `${JSON.stringify(release, null, 2)}\n`)
  await writeFile(join(directory, 'latest.json'), `${JSON.stringify(latest, null, 2)}\n`)
  await writeFile(join(directory, 'manifest.json'), `${JSON.stringify({
    migrations: ['0001-initial.json', '0002-release.json'],
    version: 'fixture-e2e-runtime-v1',
  }, null, 2)}\n`)
}
