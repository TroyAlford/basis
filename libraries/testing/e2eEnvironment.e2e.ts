import { expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { fixtureRows } from '../../testing/e2e/graph'
import { withExecutionTransaction } from '../server/source/Database'
import { PostgresDatabase } from '../server/source/Database'
import { EXECUTION_HEADER } from '../server/source/ExecutionAssociation'
import { e2e } from './e2e'
import { preparedE2E } from './e2eEnvironment'

const directActor = randomUUID()
const directCode = `direct-${randomUUID()}`
const httpCode = `http-${randomUUID()}`
const browserCode = `browser-${randomUUID()}`
const concurrentA = `concurrent-a-${randomUUID()}`
const concurrentB = `concurrent-b-${randomUUID()}`
const failedCode = `failed-${randomUUID()}`
const recoveryCode = `recovery-${randomUUID()}`
const stubCode = `stub-${randomUUID()}`
const seededActor = fixtureRows.users.alice
const seededWorkspace = 'ATLAS'

e2e.serial('binds direct, HTTP, and browser work to one rollback transaction', async ({
  browser,
  database,
  server,
}) => {
  await database.create('Label', { code: directCode, name: directCode })

  const directRead = await server.request('/api/e2e/labels')
  expect(directRead.status).toBe(200)
  expect(await directRead.json()).toEqual(expect.arrayContaining([{ code: directCode }]))

  const httpWrite = await server.request('/api/e2e/labels', {
    body: JSON.stringify({ code: httpCode }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  })
  expect(httpWrite.status).toBe(200)
  expect(await database.query<{ code: string }>('Label', {
    fields: ['code'],
    where: { code: httpCode },
  })).toEqual([{ code: httpCode }])

  await browser.visit('/', async page => {
    const text = await page.textContent('[data-testid="labels"]')
    expect(text).toContain(directCode)
    expect(text).toContain(httpCode)
    await page.evaluate(async code => {
      const response = await fetch('/api/e2e/labels', {
        body: JSON.stringify({ code }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      })
      if (!response.ok) throw new Error(`browser mutation failed: ${response.status}`)
    }, browserCode)
  })
  expect(await database.query<{ code: string }>('Label', {
    fields: ['code'],
    where: { code: browserCode },
  })).toEqual([{ code: browserCode }])

  const allowed = await server.request('/api/e2e/workspaces', {
    headers: { 'x-actor': seededActor },
  })
  expect(await allowed.json()).toEqual(expect.arrayContaining([
    expect.objectContaining({ code: seededWorkspace }),
  ]))

  const denied = await server.request('/api/e2e/workspaces')
  expect(await denied.json()).toEqual([])
}, { actor: directActor })

e2e.serial('rolls back direct, HTTP, and browser writes', async () => {
  const environment = preparedE2E()
  await environment.database.asOwner(async owner => {
    expect(await owner.query<{ code: string }>('Label', {
      fields: ['code'],
      where: { code: directCode },
    })).toEqual([])
    expect(await owner.query<{ code: string }>('Label', {
      fields: ['code'],
      where: { code: httpCode },
    })).toEqual([])
    expect(await owner.query<{ code: string }>('Label', {
      fields: ['code'],
      where: { code: browserCode },
    })).toEqual([])
  })
})

e2e.serial('restores the direct actor after a failed request', async ({ database, server }) => {
  const [before] = await database.sql<{ actor: string | null }[]>`
    SELECT current_setting('actor.id', TRUE) AS actor
  `
  expect(before?.actor).toBe(directActor)
  const failed = await server.request('/api/e2e/fail')
  expect(failed.status).toBe(500)
  const [after] = await database.sql<{ actor: string | null }[]>`
    SELECT current_setting('actor.id', TRUE) AS actor
  `
  expect(after?.actor).toBe(directActor)
}, { actor: directActor })

e2e.serial('binds the configured actor to direct database work', async ({ database }) => {
  const [row] = await database.sql<{ actor: string | null }[]>`
    SELECT current_setting('actor.id', TRUE) AS actor
  `
  expect(row?.actor).toBe(directActor)
}, { actor: directActor })

e2e.serial('keeps concurrent execution scopes isolated', async () => {
  const environment = preparedE2E()
  const appRole = environment.artifact.appRole ?? 'basis_app'
  const options = {
    actor: null,
    appRole,
    entities: environment.graph.definitions,
    owner: environment.database,
    schema: environment.graph.schema,
  }

  await Promise.all([
    withExecutionTransaction(environment.ownerDatabase, options, async association => {
      await association.database.create('Label', {
        code: concurrentA,
        name: concurrentA,
      })
      expect(await association.database.query<{ code: string }>('Label', {
        fields: ['code'],
        where: { code: concurrentA },
      })).toEqual([{ code: concurrentA }])
      expect(await association.database.query<{ code: string }>('Label', {
        fields: ['code'],
        where: { code: concurrentB },
      })).toEqual([])
    }),
    withExecutionTransaction(environment.ownerDatabase, options, async association => {
      await association.database.create('Label', {
        code: concurrentB,
        name: concurrentB,
      })
      expect(await association.database.query<{ code: string }>('Label', {
        fields: ['code'],
        where: { code: concurrentB },
      })).toEqual([{ code: concurrentB }])
      expect(await association.database.query<{ code: string }>('Label', {
        fields: ['code'],
        where: { code: concurrentA },
      })).toEqual([])
    }),
  ])

  expect(await environment.database.query<{ code: string }>('Label', {
    fields: ['code'],
    where: { code: concurrentA },
  })).toEqual([])
})

e2e.serial('rolls back a failed execution transaction and rejects its token', async () => {
  const environment = preparedE2E()
  const appRole = environment.artifact.appRole ?? 'basis_app'
  let failedToken = ''

  await expect(withExecutionTransaction(environment.ownerDatabase, {
    actor: null,
    appRole,
    entities: environment.graph.definitions,
    owner: environment.database,
    schema: environment.graph.schema,
  }, async association => {
    failedToken = association.token
    await association.database.create('Label', {
      code: failedCode,
      name: failedCode,
    })
    throw new Error('expected E2E failure')
  })).rejects.toThrow('expected E2E failure')

  const stale = await fetch(new URL('/api/e2e/labels', environment.url), {
    headers: { [EXECUTION_HEADER]: failedToken },
  })
  expect(stale.status).toBe(409)
  expect(await environment.database.query<{ code: string }>('Label', {
    fields: ['code'],
    where: { code: failedCode },
  })).toEqual([])
})

e2e.serial('rejects overlapping direct work while a request owns the transaction', async ({
  database,
  server,
}) => {
  let startedResolve!: () => void
  const started = new Promise<void>(resolve => {
    startedResolve = resolve
  })
  let releaseResolve!: () => void
  const wait = new Promise<void>(resolve => {
    releaseResolve = resolve
  })
  const scope = globalThis as {
    __basisE2EBarrier?: { started: () => void, wait: Promise<void> },
  }
  scope.__basisE2EBarrier = { started: startedResolve, wait }
  let released = false
  try {
    const pending = server.request('/api/e2e/barrier', {
      headers: { 'x-actor': seededActor },
    })
    await started
    expect(() => database.query('Label', { fields: ['code'] }))
      .toThrow('cannot overlap an active request')
    expect(() => preparedE2E().database.query('Label', { fields: ['code'] }))
      .toThrow('captured server database access')
    releaseResolve()
    released = true
    expect((await pending).status).toBe(200)
    const [row] = await database.sql<{ actor: string | null }[]>`
      SELECT current_setting('actor.id', TRUE) AS actor
    `
    expect(row?.actor).toBe(directActor)
  } finally {
    if (!released) releaseResolve()
    delete scope.__basisE2EBarrier
  }
}, { actor: directActor })

e2e.serial('recovers from failed owner SQL and restores restricted access', async ({
  database,
  server,
}) => {
  const environment = preparedE2E()
  const expired = await environment.database.asOwner(async owner => {
    for (const capability of [database, owner]) {
      for (const key of ['asOwner', 'close', 'closed', 'connect']) expect(key in capability).toBe(false)
    }
    await owner.create('Label', {
      code: recoveryCode,
      name: 'Recovery label',
    })
    return owner
  })
  expect(() => expired.sql).toThrow('no longer active')
  expect(() => expired.query('Label', { fields: ['id'] })).toThrow('no longer active')

  await expect(environment.database.asOwner(async owner => {
    await owner.sql.unsafe('select * from "MissingOwnerTable"')
  })).rejects.toThrow('MissingOwnerTable')

  const [role] = await database.sql<{ role: string }[]>`
    SELECT CURRENT_USER AS role
  `
  expect(role?.role).toBe('basis_app')
  const [actor] = await database.sql<{ actor: string | null }[]>`
    SELECT current_setting('actor.id', TRUE) AS actor
  `
  expect(actor?.actor).toBe(directActor)
  expect(await database.query<{ code: string }>('Label', {
    fields: ['code'],
    where: { code: recoveryCode },
  })).toEqual([{ code: recoveryCode }])
  const denied = await server.request('/api/e2e/workspaces')
  expect(await denied.json()).toEqual([])
  const allowed = await server.request('/api/e2e/workspaces', {
    headers: { 'x-actor': seededActor },
  })
  expect(await allowed.json()).toEqual(expect.arrayContaining([
    expect.objectContaining({ code: seededWorkspace }),
  ]))
}, { actor: directActor })

e2e.serial('rejects nested server and browser work inside database.tx', async ({
  browser,
  database,
  server,
}) => {
  await database.tx(async sql => {
    const [inside] = await sql<{ value: number }[]>`
      SELECT 1 AS value
    `
    expect(inside?.value).toBe(1)
    await expect(server.request('/api/e2e/labels')).rejects
      .toThrow('outside an active database savepoint')
    await expect(browser.visit('/', async () => undefined)).rejects
      .toThrow('outside an active database savepoint')
    expect(await database.query<{ code: string }>('Label', {
      fields: ['code'],
      where: { code: 'chain-applied' },
    })).toEqual([{ code: 'chain-applied' }])
  })

  const response = await server.request('/api/e2e/labels')
  expect(response.status).toBe(200)
  await browser.visit('/', async page => {
    expect(await page.textContent('body')).toContain('Application')
  })
}, { actor: directActor })

e2e.serial('preserves canonical raw SQL and identifier interpolation', async ({ database }) => {
  const [row] = await database.sql.unsafe<{ value: number }[]>('select 1 as value').simple()
  expect(row?.value).toBe(1)
  const table = database.sql('Label')
  const [count] = await database.sql<{ count: number }[]>`
    SELECT count(*)::INT AS count
    FROM ${table}
  `
  expect(count?.count).toBeGreaterThan(0)
})

e2e.serial('preserves stubs and confines execution redirects to the application origin', async ({
  browser,
  database,
  server,
}) => {
  const environment = preparedE2E()
  const stubUrl = `${environment.url}/api/e2e/stub-mutation/${stubCode}`
  await browser.visit(`/api/e2e/stub-mutation/${stubCode}`, {
    stubs: { [stubUrl]: 'stubbed' },
  }, async page => {
    expect(await page.textContent('body')).toContain('stubbed')
  })
  expect(await database.query<{ code: string }>('Label', {
    fields: ['code'],
    where: { code: stubCode },
  })).toEqual([])

  await browser.visit('/api/e2e/redirect', async page => {
    expect(page.url()).toBe(`${environment.url}/api/e2e/redirect`)
    expect(await page.textContent('body')).toContain('unsupported redirect')
  })

  const redirected = await server.request('/api/e2e/redirect')
  expect(redirected.status).toBe(302)
  expect(new URL(redirected.headers.get('location') ?? '', environment.url).pathname)
    .toBe('/api/e2e/labels')

  await browser.visit('/api/e2e/redirect-cross', async page => {
    expect(page.url()).toBe(`${environment.url}/api/e2e/redirect-cross`)
    expect(await page.textContent('body')).toContain('unsupported redirect')
  })

  const crossRedirect = await server.request('/api/e2e/redirect-cross')
  expect(crossRedirect.status).toBe(302)
  expect(crossRedirect.headers.get('location')).toContain('http://localhost:')
  await expect(server.request('http://localhost:1/api/e2e/labels')).rejects
    .toThrow('shared application origin')

  await browser.visit('/api/e2e/redirect-capture', async page => {
    expect(page.url()).toBe(`${environment.url}/api/e2e/redirect-capture`)
    expect(await page.textContent('body')).toContain('unsupported redirect')
  })
  expect(await (await server.request('/api/e2e/captured')).json()).toEqual({ captured: [] })

  await browser.visit('/api/e2e/redirect-loop', async page => {
    expect(page.url()).toBe(`${environment.url}/api/e2e/redirect-loop`)
    expect(await page.textContent('body')).toContain('unsupported redirect')
  })
}, { actor: directActor })

e2e.serial('hydrates through versioned assets inside the browser transaction', async ({
  browser,
  database,
  server,
}) => {
  const environment = preparedE2E()

  for (const path of ['/assets/vendor/vendor.js', '/assets/e2e-image.svg', '/assets/e2e-font.woff2']) {
    const redirect = await server.request(path)
    expect(redirect.status).toBe(307)
    const target = new URL(redirect.headers.get('location') ?? '', environment.url)
    expect(target.origin).toBe(environment.url)
    expect(target.pathname).toBe(path)
    expect(target.searchParams.has('v')).toBe(true)
    const versioned = await server.request(`${target.pathname}${target.search}`)
    expect(versioned.status).toBe(200)
    if (path.endsWith('vendor.js')) {
      expect(await versioned.text()).toContain('__basisVendor')
    }
  }

  const code = `asset-browser-${randomUUID()}`
  await browser.visit('/', async page => {
    expect(await page.evaluate(() => typeof (
      globalThis as { __basisVendor?: unknown }
    ).__basisVendor)).toBe('object')
    await page.waitForFunction(() => (
      globalThis as { __basisHydrated?: boolean }
    ).__basisHydrated === true)

    await page.click('[data-testid="counter"]')
    await page.waitForFunction(() => (
      document.querySelector('[data-testid="counter"]')?.textContent === 'Clicked 1'
    ))
    expect(await page.textContent('[data-testid="counter"]')).toBe('Clicked 1')

    await page.waitForFunction(() => {
      const image = document.querySelector('[data-testid="asset-image"]') as HTMLImageElement | null
      return image?.complete === true && image.naturalWidth > 0
    })
    expect(await page.evaluate(async () => {
      await document.fonts.load('16px "Basis E2E"')
      return [...document.fonts].some(face => (
        face.family.includes('Basis E2E') && face.status === 'loaded'
      ))
    })).toBe(true)

    const status = await page.evaluate(async written => await fetch('/api/e2e/labels', {
      body: JSON.stringify({ code: written }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    }).then(result => result.status), code)
    expect(status).toBe(200)
  })

  expect(await database.query<{ code: string }>('Label', {
    fields: ['code'],
    where: { code },
  })).toEqual([{ code }])
}, { actor: directActor })

e2e.serial('reconciles the application role search path', async () => {
  const { artifact, service } = preparedE2E()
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
e2e.serial('exposes the migration-exclusive chain-applied Label', async ({ database }) => {
  expect(await database.query<{ code: string, sortOrder: number }>('Label', {
    fields: ['code', 'sortOrder'],
    where: { code: 'chain-applied' },
  })).toEqual([{ code: 'chain-applied', sortOrder: 0 }])
})

test('commits and rolls back through independent owner transactions', async () => {
  const environment = preparedE2E()
  const schema = environment.graph.schema
  const probe = `tx_probe_${randomUUID().replaceAll('-', '')}`
  const table = `"${schema}"."${probe}"`
  try {
    await environment.ownerDatabase.tx(async sql => {
      await sql.unsafe(`CREATE TABLE ${table} (value TEXT)`).simple()
    })

    expect(await environment.ownerDatabase.tx(async sql => {
      await sql`
        INSERT INTO ${sql(schema)}.${sql(probe)}
        VALUES (${'committed'})
      `
      return 'callback-result'
    })).toBe('callback-result')

    expect(await environment.ownerDatabase.tx(async sql => (
      await sql<{ value: string }[]>`
        SELECT value
        FROM ${sql(schema)}.${sql(probe)}
      `
    ))).toEqual([{ value: 'committed' }])

    expect(await environment.ownerDatabase.tx(sql => sql.test(async nested => {
      await nested`
        INSERT INTO ${nested(schema)}.${nested(probe)}
        VALUES (${'tested'})
      `
      return ['tested']
    }))).toEqual(['tested'])
    expect(await environment.ownerDatabase.tx(async sql => {
      await sql`
        INSERT INTO ${sql(schema)}.${sql(probe)}
        VALUES (${'aborted'})
      `
      sql.rollback()
    })).toBeUndefined()

    await expect(environment.ownerDatabase.tx(async sql => {
      await sql`
        INSERT INTO ${sql(schema)}.${sql(probe)}
        VALUES (${'thrown'})
      `
      throw new Error('rollback')
    })).rejects.toThrow('rollback')
    await expect(environment.ownerDatabase.tx(async sql => {
      await sql`
        INSERT INTO ${sql(schema)}.${sql(probe)}
        VALUES (${'failed'})
      `
      await sql`
        SELECT *
        FROM basis_missing_tx_relation
      `
    })).rejects.toMatchObject({ errno: '42P01' })

    expect(await environment.ownerDatabase.tx(async sql => (
      await sql<{ value: string }[]>`
        SELECT value
        FROM ${sql(schema)}.${sql(probe)}
      `
    ))).toEqual([{ value: 'committed' }])
  } finally {
    await environment.ownerDatabase.tx(async sql => {
      await sql.unsafe(`DROP TABLE IF EXISTS ${table}`).simple()
    })
  }
})
