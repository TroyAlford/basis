import type { Identity } from 'basis/oauth'
import { HttpVerb } from 'basis/server'
import { withApplication } from 'basis/testing'
import { beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { runAsActor } from './ActorContext'
import type { OperationalDatabase } from './Database'
import { Action, Graph } from './Graph'
import { Server } from './Server'

setDefaultTimeout(60_000)

const repoRoot = join(import.meta.dir, '..', '..', '..')
const application = join(repoRoot, 'testing', 'server', 'ContextArticles.tsx')

const graph = new Graph({
  entities: [
    { fields: [{ field: 'email', type: 'String' }], name: 'User' },
    {
      fields: [
        { field: 'title', type: 'String' },
        { field: 'owner', target: 'User', type: 'Entity' },
      ],
      name: 'Article',
      security: {
        [Action.Read]: [{ where: 'owner = $me' }],
        [Action.Create]: { role: 'admin' },
      },
    },
  ],
})

interface Context {
  articles: { title: string }[],
}

const loads = { count: 0 }

beforeEach(() => {
  loads.count = 0
})

const factory = (installedGraph: Graph): Server<Context> => {
  const server = new Server<Context>()
    .graph(installedGraph)
    .root(repoRoot)
  server.context(async () => {
    loads.count += 1
    const articles = await server.db.query<{ title: string }>('Article', { fields: ['title'] })
      .catch(() => [])
    return { context: { articles } }
  })
  server.main(application)
    .api([HttpVerb.Get], 'context', (_params, context) => Response.json(context.context))
  server.identity({ get: request => request.headers.get('x-actor') } as unknown as Identity)
  return server
}

/**
 * Seed the two actor articles through the trusted owner boundary.
 * @param database - Scoped fixture database.
 * @param actors - Canonical actor ids.
 * @param actors.alice - Alice id.
 * @param actors.bob - Bob id.
 */
async function seedArticles(
  database: OperationalDatabase,
  actors: { readonly alice: string, readonly bob: string },
): Promise<void> {
  await database.asOwner(async owner => owner.tx(async tx => {
    for (const [ownerId, title] of [[actors.alice, 'Alice article'], [actors.bob, 'Bob article']] as const) {
      const id = randomUUID()
      await tx.sql`
        INSERT INTO "Entity" ("id", "name", "entity")
        VALUES (${id}, ${title}, 'Article')
      `
      await tx.sql`
        INSERT INTO "Article" ("id", "title", "owner.id")
        VALUES (${id}, ${title}, ${ownerId})
      `
    }
  }))
}

describe('request context and RLS', () => {
  test('loads context under the verified actor for SSR and API handlers', async () => {
    await withApplication({ factory, graph }, async ({ db, request, server, visit }) => {
      const authorization = server.auth
      if (!authorization) throw new Error('authorization did not initialize')
      const admin = await authorization.bootstrap({
        displayName: 'Admin',
        email: 'admin@example.com',
        provider: 'test',
        subject: 'admin',
      })
      if (!admin.userId) throw new Error('admin bootstrap failed')
      const alice = await authorization.enrollIdentity('test', 'alice', { email: 'alice@example.com' })
      const bob = await authorization.enrollIdentity('test', 'bob', { email: 'bob@example.com' })
      if (!alice || !bob) throw new Error('identity enrollment failed')
      await seedArticles(db, { alice, bob })

      const aliceHtml = await request('/', { headers: { 'x-actor': alice } }).then(response => response.text())
      expect(aliceHtml).toContain('Alice article')
      expect(aliceHtml).not.toContain('Bob article')
      expect(loads.count).toBe(1)

      const aliceApi = await request('/api/context', { headers: { 'x-actor': alice } })
      expect(await aliceApi.json()).toEqual({ articles: [{ title: 'Alice article' }] })
      expect(loads.count).toBe(2)

      const bobHtml = await visit('/', {
        init: page => page.setExtraHTTPHeaders({ 'x-actor': bob }),
      }, async page => await page.content())
      expect(bobHtml).toContain('Bob article')
      expect(bobHtml).not.toContain('Alice article')

      const anonymous = await request('/').then(response => response.text())
      expect(anonymous).not.toContain('Alice article')
      expect(anonymous).not.toContain('Bob article')
    })
  })

  test('keeps the request actor authoritative over the configured direct actor', async () => {
    const alice = randomUUID()
    const bob = randomUUID()
    await withApplication({ actor: alice, factory, graph }, async ({ db, request }) => {
      await db.asOwner(owner => owner.tx(async tx => {
        for (const [id, name] of [[alice, 'Alice'], [bob, 'Bob']] as const) {
          await tx.sql`
            INSERT INTO "Entity" ("id", "name", "entity")
            VALUES (${id}, ${name}, 'User')
          `
          await tx.sql`
            INSERT INTO "User" ("id", "email")
            VALUES (${id}, ${`${name.toLowerCase()}@example.com`})
          `
          const identity = randomUUID()
          await tx.sql`
            INSERT INTO "Entity" ("id", "name", "entity")
            VALUES (${identity}, ${`test:${name}`}, 'ExternalIdentity')
          `
          await tx.sql`
            INSERT INTO "ExternalIdentity" ("id", "provider", "subject", "revoked", "user.id")
            VALUES (${identity}, 'test', ${name}, FALSE, ${id})
          `
        }
      }))
      await seedArticles(db, { alice, bob })

      expect(await db.query('Article', { fields: ['title'], orderBy: 'title' }))
        .toEqual([{ title: 'Alice article' }])

      const bobHtml = await request('/', { headers: { 'x-actor': bob } })
        .then(response => response.text())
      expect(bobHtml).toContain('Bob article')
      expect(bobHtml).not.toContain('Alice article')

      const anonymous = await request('/').then(response => response.text())
      expect(anonymous).not.toContain('Alice article')
      expect(anonymous).not.toContain('Bob article')
    })
  })

  test('does not leak context between concurrent actors', async () => {
    await withApplication({ factory, graph }, async ({ db, request, server }) => {
      const authorization = server.auth
      if (!authorization) throw new Error('authorization did not initialize')
      await authorization.bootstrap({ email: 'admin@example.com', provider: 'test', subject: 'admin' })
      const alice = await authorization.enrollIdentity('test', 'alice', { email: 'alice@example.com' })
      const bob = await authorization.enrollIdentity('test', 'bob', { email: 'bob@example.com' })
      if (!alice || !bob) throw new Error('identity enrollment failed')
      await seedArticles(db, { alice, bob })

      const [aliceHtml, bobHtml, anonymous] = await Promise.all([
        request('/', { headers: { 'x-actor': alice } }).then(response => response.text()),
        request('/', { headers: { 'x-actor': bob } }).then(response => response.text()),
        request('/').then(response => response.text()),
      ])

      expect(aliceHtml).toContain('Alice article')
      expect(aliceHtml).not.toContain('Bob article')
      expect(bobHtml).toContain('Bob article')
      expect(bobHtml).not.toContain('Alice article')
      expect(anonymous).not.toContain('Alice article')
      expect(anonymous).not.toContain('Bob article')
    })
  })

  test('asOwner elevates intentionally without changing ordinary database access', async () => {
    await withApplication({ factory, graph }, async ({ db, server }) => {
      const authorization = server.auth
      if (!authorization) throw new Error('authorization did not initialize')
      await authorization.bootstrap({ email: 'admin@example.com', provider: 'test', subject: 'admin' })
      const alice = await authorization.enrollIdentity('test', 'alice', { email: 'alice@example.com' })
      const bob = await authorization.enrollIdentity('test', 'bob', { email: 'bob@example.com' })
      if (!alice || !bob) throw new Error('identity enrollment failed')
      await seedArticles(db, { alice, bob })

      const elevated = await db.asOwner(async owner => (
        owner.query<{ title: string }>('Article', { fields: ['title'], orderBy: 'title' })
      ))
      expect(elevated.map(article => article.title)).toEqual(['Alice article', 'Bob article'])

      const count = await db.asOwner(async owner => owner.tx(async tx => {
        const [row] = await tx.sql<{ count: number }[]>`
          SELECT count(*)::INT AS count
          FROM "Article"
        `
        return row?.count ?? 0
      }))
      expect(count).toBe(2)

      expect(await db.query('Article', { fields: ['title'] })).toEqual([])

      const created = `Owner-created ${randomUUID()}`
      await runAsActor({ id: alice }, async () => {
        const actor = await db.asOwner(owner => owner.tx(async tx => {
          const [row] = await tx.sql<{ actor: string }[]>`
            SELECT current_setting('actor.id', TRUE) AS actor
          `
          await tx.create('Article', { name: created, owner: alice, title: created })
          return row?.actor
        }))
        expect(actor).toBe(alice)
        expect(await db.query('Article', {
          fields: ['title'],
          where: { title: created },
        })).toEqual([{ title: created }])
      })

      await db.asOwner(owner => owner.tx(
        tx => tx.delete('Article', { title: created }),
      ))

      const rolledBack = `Owner-rolled-back ${randomUUID()}`
      await expect(db.asOwner(owner => owner.tx(async tx => {
        await tx.create('Article', { name: rolledBack, owner: alice, title: rolledBack })
        throw new Error('rollback proof')
      }))).rejects.toThrow('rollback proof')
      expect(await db.asOwner(owner => owner.query('Article', {
        fields: ['id'],
        where: { title: rolledBack },
      }))).toEqual([])
    })
  })
})
