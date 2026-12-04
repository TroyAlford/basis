import { Logger } from 'basis/logger'
import { Identity } from 'basis/oauth'
import { HttpVerb } from 'basis/server'
import { tempDirectory } from 'basis/testing'
import { describe, expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { fixtureRows, removeService, withDatabase } from '../testing/DatabaseFixture'
import { installSchema } from '../testing/Schema'
import { runAsActor } from './ActorContext'
import { createDatabase, openAdmin } from './Database'
import { Constraint } from './EntityDefinitions'
import { Action, ADMIN_ROLE_ID, Security } from './Graph'
import { Graph } from './Graph'
import { Operator } from './Operator'
import type { MigrationArtifact } from './Schema'
import { installBasis } from './Schema'
import { Server } from './Server'

const silent = new Logger({ silent: true })

const graph = new Graph({
  entities: [
    { fields: [{ field: 'email', type: 'String' }], name: 'User' },
    {
      extends: 'User',
      fields: [],
      name: 'ApplicationUser',
      security: {
        [Action.Read]: [
          { role: 'admin' },
          { where: "email = 'application@example.com'" },
        ],
        [Action.Create]: { role: 'admin' },
      },
    },
    {
      fields: [
        { field: 'title', type: 'String' },
        { field: 'owner', target: 'User', type: 'Entity' },
      ],
      name: 'Article',
      security: {
        [Action.Read]: [
          { role: 'admin' },
          { role: 'editor' },
          { role: 'limited' },
          { where: 'owner = $me' },
        ],
        [Action.Create]: [
          { role: 'admin' },
          { where: "title = 'Allowed'" },
        ],
        [Action.Update]: [
          { role: 'admin' },
          { role: 'editor' },
          { role: 'limited', where: "title = 'Updated'" },
        ],
      },
    },
    {
      fields: [
        { field: 'title', type: 'String' },
        { field: 'owner', target: 'User', type: 'Entity' },
      ],
      name: 'Post',
      security: {
        [Action.Read]: Security.Public,
        [Action.Create]: { role: 'admin' },
      },
    },
    {
      fields: [{ field: 'email', type: 'String' }],
      name: 'Profile',
      security: {
        [Action.Read]: [
          { role: 'admin' },
          { where: "email = 'employee@example.com'" },
        ],
        [Action.Create]: { role: 'admin' },
      },
    },
    { extends: 'Profile', fields: [], name: 'Employee' },
  ],
  roles: {
    editor: { name: 'Editor' },
    limited: { name: 'Limited' },
  },
  security: {
    ExternalIdentity: { [Action.Manage]: { role: 'admin' } },
    Role: { [Action.Manage]: { role: 'admin' } },
    UserRole: { [Action.Manage]: { role: 'admin' } },
  },
})

/**
 * Capture response cookies while a server response is built.
 * @returns The captured cookies and a restore function.
 */
function captureSetCookie(): { readonly cookies: string[], restore: () => void } {
  const cookies: string[] = []
  const append = Headers.prototype.append
  Headers.prototype.append = function (this: Headers, name: string, value: string): void {
    if (name.toLowerCase() === 'set-cookie') cookies.push(value)
    append.call(this, name, value)
  }
  return { cookies, restore: (): void => { Headers.prototype.append = append } }
}

/**
 * Start one isolated authorization server.
 * @param install - Temporary installation root.
 * @param applicationGraph - Graph to install for the server.
 * @returns The started server.
 */
async function start(install: string, applicationGraph: Graph = graph): Promise<Server> {
  const previous = process.cwd()
  process.chdir(install)
  const database = createDatabase({ authorization: true, entities: applicationGraph.definitions })
  let artifact: MigrationArtifact
  try {
    await database.connect()
    const admin = await openAdmin(database)
    try {
      await installBasis(admin.sql)
      artifact = await installSchema(admin.sql, applicationGraph, {
        appRole: 'basis_app',
        schema: 'public',
        superuser: true,
        version: `authorization-${randomUUID()}`,
      })
    } finally {
      await admin.close()
    }
  } finally {
    await database.close()
  }
  const server = new Server()
    .graph(applicationGraph)
    .database()
    .root(install)
    .migration(artifact)
  server.start({ hostname: '127.0.0.1', logger: silent, port: 0 })
  try {
    await server.ready()
  } finally {
    process.chdir(previous)
  }
  return server
}

/**
 * Build one OAuth callback request from its login state cookie.
 * @param stateCookie - Raw state cookie pair.
 * @returns The callback request carrying that state.
 */
function oauthCallbackRequest(stateCookie: string): Request {
  const state = stateCookie.slice(stateCookie.indexOf('=') + 1)
  const request = new Request(`http://localhost/api/oauth/callback?code=code&state=${state}`)
  request.headers.set('cookie', stateCookie)
  return request
}

/**
 * Complete one OAuth login round trip through the mounted server routes.
 * @param server - Started authorization server.
 * @param stateCookie - Optional pre-captured state cookie.
 * @returns The callback response and its captured cookies.
 */
async function oauthCallback(
  server: Server,
  stateCookie?: string,
): Promise<{ readonly cookies: string[], readonly response: Response | null }> {
  let cookie = stateCookie
  if (cookie === undefined) {
    const capture = captureSetCookie()
    try {
      const login = await server.handle(new Request('http://localhost/api/oauth/login'))
      if (login?.status !== 302) throw new Error('OAuth login did not redirect')
      cookie = capture.cookies.find(value => value.startsWith('basis_oauth_state='))
        ?.split(';')[0]
    } finally {
      capture.restore()
    }
  }
  if (cookie === undefined) throw new Error('OAuth login did not set a state cookie')
  const request = oauthCallbackRequest(cookie)
  const capture = captureSetCookie()
  try {
    const response = await server.handle(request)
    return { cookies: [...capture.cookies], response }
  } finally {
    capture.restore()
  }
}

const oauthUserGraph = new Graph({
  entities: [{
    fields: [
      { field: 'email', type: 'String' },
      { field: 'handle', nullable: true, type: 'String' },
      { field: 'avatarUrl', nullable: true, type: 'String' },
    ],
    name: 'User',
    security: {
      [Action.Read]: Security.Public,
      [Action.Update]: { where: 'id = $me' },
    },
  }],
})

describe('Authorization RLS', () => {
  test('compiles graph permissions into PostgreSQL policies', async () => {
    const install = tempDirectory('basis-authorization-')
    const server = await start(install)
    try {
      const authorization = server.auth
      if (!authorization) throw new Error('authorization did not initialize')
      const asActor = <T>(actor: string | null, work: () => T): T => runAsActor({ id: actor }, work)
      const admin = await authorization.bootstrap({
        displayName: 'Admin',
        email: 'admin@example.com',
        provider: 'test',
        subject: 'admin',
      })
      if (!admin.userId) throw new Error('bootstrap did not create an administrator')
      const [role] = await server.db.sql<{
        bypass: boolean,
        current: string,
        superuser: boolean,
      }[]>`
        SELECT CURRENT_USER AS "current", r.rolsuper AS superuser, r.rolbypassrls AS bypass
        FROM pg_roles r
        WHERE r.rolname = CURRENT_USER
      `
      expect(role?.current).toBe('basis_app')
      expect(role?.superuser).toBe(false)
      expect(role?.bypass).toBe(false)

      const user = await authorization.enrollIdentity('test', 'user', { email: 'user@example.com' })
      const other = await authorization.enrollIdentity('test', 'other', { email: 'other@example.com' })
      const same = await authorization.enrollIdentity('test', 'user', { email: 'user@example.com' })
      const collision = await authorization.enrollIdentity('other', 'user', { email: 'collision@example.com' })
      if (!user || !other || !same || !collision) throw new Error('identity mapping failed')
      expect(same).toBe(user)
      expect(collision).not.toBe(user)
      expect(await authorization.enrollIdentity('test', 'admin', { email: 'admin@example.com' }))
        .toBe(admin.userId)
      const concurrent = await Promise.all(Array.from({ length: 8 }, () => (
        authorization.enrollIdentity('test', 'concurrent', { email: 'concurrent@example.com' })
      )))
      expect(new Set(concurrent).size).toBe(1)
      expect(concurrent[0]).not.toBeNull()

      expect(await asActor(admin.userId, () => authorization.can('manage', 'UserRole'))).toBe(true)
      expect(await asActor(user, () => authorization.can('manage', 'UserRole'))).toBe(false)

      const article = randomUUID()
      const otherArticle = randomUUID()
      const ownPost = randomUUID()
      const otherPost = randomUUID()
      await asActor(admin.userId, () => server.db.tx(async sql => {
        for (const [id, title, owner] of [
          [article, 'Private', user],
          [otherArticle, 'Other', other],
        ] as const) {
          await sql`
            INSERT INTO "Entity" ("id", "name", "entity")
            VALUES (${id}, ${title}, 'Article')
          `
          await sql`
            INSERT INTO "Article" ("id", "title", "owner.id")
            VALUES (${id}, ${title}, ${owner})
          `
        }
        for (const [id, title, owner] of [
          [ownPost, 'Own post', user],
          [otherPost, 'Other post', other],
        ] as const) {
          await sql`
            INSERT INTO "Entity" ("id", "name", "entity")
            VALUES (${id}, ${title}, 'Post')
          `
          await sql`
            INSERT INTO "Post" ("id", "title", "owner.id")
            VALUES (${id}, ${title}, ${owner})
          `
        }
      }))

      const own = await asActor(user, () => server.db.query('Article', { fields: ['id', 'title'] }))
      expect(own).toEqual([{ id: article, title: 'Private' }])
      const stranger = await asActor(other, () => server.db.query('Article', { fields: ['id', 'title'] }))
      expect(stranger).toEqual([{ id: otherArticle, title: 'Other' }])
      const anonymous = await asActor(null, () => server.db.query('Article', { fields: ['id', 'title'] }))
      expect(anonymous).toEqual([])

      const direct = await asActor(user, () => server.db.tx(async sql => (
        sql<{ id: string }[]>`
          SELECT "id"
          FROM "Article"
          ORDER BY "id"
        `
      )))
      expect(direct).toEqual([{ id: article }])

      const allPosts = await asActor(user, () => server.db.query('Post', {
        fields: ['id', 'title'],
        orderBy: 'title',
      }))
      expect(allPosts).toEqual([
        { id: otherPost, title: 'Other post' },
        { id: ownPost, title: 'Own post' },
      ])
      const searched = await asActor(user, () => server.db.query('Post', {
        fields: ['id', 'title'],
        where: 'owner = $me',
      }))
      expect(searched).toEqual([{ id: ownPost, title: 'Own post' }])
      const structured = await asActor(user, () => server.db.query('Post', {
        fields: ['id', 'title'],
        where: { field: 'owner', operator: '$eq', value: '$me' },
      }))
      expect(structured).toEqual([{ id: ownPost, title: 'Own post' }])
      const literal = await asActor(other, () => server.db.query('Post', {
        fields: ['id', 'title'],
        where: { field: 'owner', operator: '$eq', value: user },
      }))
      expect(literal).toEqual([{ id: ownPost, title: 'Own post' }])

      const actorSetting = await asActor(user, () => server.db.tx(async sql => (
        sql<{ actor: string | null }[]>`
          SELECT CURRENT_SETTING('actor.id', TRUE) AS actor
        `
      )))
      expect(actorSetting[0]?.actor).toBe(user)
      const anonymousSetting = await asActor(null, () => server.db.tx(async sql => (
        sql<{ actor: string | null }[]>`
          SELECT CURRENT_SETTING('actor.id', TRUE) AS actor
        `
      )))
      expect(anonymousSetting[0]?.actor ?? '').toBe('')

      const changed = await asActor(other, () => server.db.tx(async sql => sql`
        UPDATE "Article"
        SET "title" = 'Leaked'
        WHERE "id" = ${article}
        RETURNING "id"
      `))
      expect(changed).toHaveLength(0)

      await expect(asActor(other, () => server.db.tx(async sql => sql`
        ALTER TABLE "Article" DISABLE ROW LEVEL SECURITY
      `))).rejects.toThrow()
      await expect(asActor(other, () => server.db.tx(async sql => sql`
        INSERT INTO "UserRole" ("user.id", "role.id")
        VALUES (${other}, ${ADMIN_ROLE_ID})
      `))).rejects.toThrow()

      expect(await asActor(user, () => authorization.can('create', 'Article', {
        owner: user,
        title: 'Allowed',
      }))).toBe(true)
      expect(await asActor(user, () => authorization.can('create', 'Article', {
        title: 'Denied',
      }))).toBe(false)
      expect(await asActor(admin.userId, () => authorization.can('create', 'Article', {
        title: 'Denied',
      }))).toBe(true)

      const allowed = randomUUID()
      await asActor(user, () => server.db.tx(async sql => {
        await sql`
          INSERT INTO "Entity" ("id", "name", "entity")
          VALUES (${allowed}, 'Allowed', 'Article')
        `
        await sql`
          INSERT INTO "Article" ("id", "title", "owner.id")
          VALUES (${allowed}, 'Allowed', ${user})
        `
      }))
      await expect(asActor(user, () => server.db.tx(async sql => {
        const denied = randomUUID()
        await sql`
          INSERT INTO "Entity" ("id", "name", "entity")
          VALUES (${denied}, 'Denied', 'Article')
        `
        await sql`
          INSERT INTO "Article" ("id", "title", "owner.id")
          VALUES (${denied}, 'Denied', ${user})
        `
      }))).rejects.toThrow()

      const editor = graph.role('editor')
      const limited = graph.role('limited')
      if (!editor || !limited) throw new Error('graph roles were not loaded')
      await asActor(admin.userId, () => authorization.assignRole(other, editor.id))
      expect(await asActor(other, () => authorization.can('update', 'Article', { id: otherArticle }))).toBe(true)
      const updated = await asActor(other, () => server.db.tx(async sql => sql`
        UPDATE "Article"
        SET "title" = 'Updated'
        WHERE "id" = ${otherArticle}
        RETURNING "id"
      `))
      expect(updated).toHaveLength(1)
      await asActor(admin.userId, () => authorization.removeRole(other, editor.id))
      await asActor(admin.userId, () => authorization.assignRole(other, limited.id))
      await expect(asActor(other, () => server.db.tx(async sql => sql`
        UPDATE "Article"
        SET "title" = 'Changed'
        WHERE "id" = ${otherArticle}
        RETURNING "id"
      `))).rejects.toThrow()
      const sameTitle = await asActor(other, () => server.db.tx(async sql => sql`
        UPDATE "Article"
        SET "title" = 'Updated'
        WHERE "id" = ${otherArticle}
        RETURNING "id"
      `))
      expect(sameTitle).toHaveLength(1)

      const employeeId = randomUUID()
      const applicationUserId = randomUUID()
      await asActor(admin.userId, () => server.db.tx(async sql => {
        await sql`
          INSERT INTO "Entity" ("id", "name", "entity")
          VALUES (${employeeId}, 'employee@example.com', 'Employee')
        `
        await sql`
          INSERT INTO "Profile" ("id", "email")
          VALUES (${employeeId}, 'employee@example.com')
        `
        await sql`
          INSERT INTO "Employee" ("id")
          VALUES (${employeeId})
        `
        await sql`
          INSERT INTO "Entity" ("id", "name", "entity")
          VALUES (${applicationUserId}, 'application@example.com', 'ApplicationUser')
        `
        await sql`
          INSERT INTO "User" ("id", "email")
          VALUES (${applicationUserId}, 'application@example.com')
        `
        await sql`
          INSERT INTO "ApplicationUser" ("id")
          VALUES (${applicationUserId})
        `
      }))
      expect(await asActor(other, () => server.db.query('Employee', { fields: ['id', 'email'] })))
        .toEqual([{ email: 'employee@example.com', id: employeeId }])
      expect(await asActor(other, () => server.db.query('ApplicationUser', { fields: ['id', 'email'] })))
        .toEqual([{ email: 'application@example.com', id: applicationUserId }])

      const grants = await asActor(admin.userId, () => authorization.effective(null))
      expect(grants.some(grant => grant.target === 'Article' && grant.action === 'read')).toBe(true)

      server.identity({ get: () => user } as unknown as Identity)
      server.api([HttpVerb.Get], 'secure-articles', async (_params, context) => {
        if (!context.db) throw new Error('request database is missing')
        return Response.json(await context.db.query('Article', { fields: ['id', 'title'] }))
      })
      const response = await server.handle(new Request('http://localhost/api/secure-articles'))
      const requested = await response?.json() as { id: string, title: string }[]
      expect(requested).toHaveLength(2)
      expect(requested).toEqual(expect.arrayContaining([
        { id: article, title: 'Private' },
        { id: allowed, title: 'Allowed' },
      ]))

      server.api([HttpVerb.Get], 'bootstrap-attempt', async () => {
        try {
          await authorization.bootstrap({ provider: 'evil', subject: 'evil' })
          return new Response('ok')
        } catch {
          return new Response('blocked', { status: 403 })
        }
      })
      const bootstrapAttempt = await server.handle(new Request('http://localhost/api/bootstrap-attempt'))
      expect(bootstrapAttempt?.status).toBe(403)

      await asActor(admin.userId, () => authorization.revokeIdentity('test', 'other'))
      expect(await authorization.resolve(other)).toBeNull()
      expect(await authorization.enrollIdentity('test', 'other', { email: 'other@example.com' }))
        .toBeNull()
    } finally {
      await server.shutdown()
      removeService(install)
    }
  }, 30_000)

  test('declines ambiguous targets and missing required User fields', async () => {
    const ambiguousInstall = tempDirectory('basis-authorization-ambiguous-')
    const ambiguousGraph = new Graph({
      entities: [
        { fields: [{ field: 'email', type: 'String' }], name: 'User' },
        { extends: 'User', fields: [], name: 'AdminUser' },
        { extends: 'User', fields: [], name: 'CustomerUser' },
      ],
    })
    const ambiguousServer = await start(ambiguousInstall, ambiguousGraph)
    try {
      const authorization = ambiguousServer.auth
      if (!authorization) throw new Error('authorization did not initialize')
      await authorization.bootstrap()
      const existingUserId = randomUUID()
      const admin = await openAdmin(ambiguousServer.db)
      try {
        await admin.sql.begin(async tx => {
          await tx`
            INSERT INTO "Entity" ("id", "name", "entity")
            VALUES (${existingUserId}, 'existing@example.com', 'AdminUser')
          `
          await tx`
            INSERT INTO "User" ("id", "email")
            VALUES (${existingUserId}, 'existing@example.com')
          `
          await tx`
            INSERT INTO "AdminUser" ("id") VALUES (${existingUserId})
          `
          const identityId = randomUUID()
          await tx`
            INSERT INTO "Entity" ("id", "name", "entity")
            VALUES (${identityId}, 'test:existing', 'ExternalIdentity')
          `
          await tx`
            INSERT INTO "ExternalIdentity" ("id", "provider", "subject", "revoked", "user.id")
            VALUES (${identityId}, 'test', 'existing', false, ${existingUserId})
          `
        })
        expect(await authorization.enrollIdentity('test', 'existing', { email: 'existing@example.com' }))
          .toBe(existingUserId)
        await admin.sql`
          UPDATE "ExternalIdentity"
          SET "revoked" = true
          WHERE "provider" = 'test' AND "subject" = 'existing'
        `
        expect(await authorization.enrollIdentity('test', 'existing', { email: 'existing@example.com' }))
          .toBeNull()
      } finally {
        await admin.close()
      }
      await expect(authorization.enrollIdentity('test', 'ambiguous', { email: 'ambiguous@example.com' }))
        .rejects.toThrow('multiple concrete User descendants: AdminUser, CustomerUser')
    } finally {
      await ambiguousServer.shutdown()
      removeService(ambiguousInstall)
    }

    const requiredInstall = tempDirectory('basis-authorization-required-')
    const requiredGraph = new Graph({
      entities: [{
        fields: [
          { field: 'email', type: 'String' },
          { field: 'department', type: 'String' },
        ],
        name: 'User',
      }],
    })
    const requiredServer = await start(requiredInstall, requiredGraph)
    try {
      const authorization = requiredServer.auth
      if (!authorization) throw new Error('authorization did not initialize')
      await authorization.bootstrap()
      await expect(authorization.enrollIdentity('test', 'missing-department', {
        email: 'missing@example.com',
      })).rejects.toThrow('department')
    } finally {
      await requiredServer.shutdown()
      removeService(requiredInstall)
    }
  }, 30_000)

  test('enrolls a complete MTI chain and rolls back incomplete creation', async () => {
    const tieredInstall = tempDirectory('basis-authorization-tiered-')
    const tieredGraph = new Graph({
      entities: [
        { fields: [{ field: 'email', type: 'String' }], name: 'User' },
        { extends: 'User', fields: [], name: 'Member' },
        { extends: 'Member', fields: [], name: 'PremiumMember' },
      ],
    })
    const tieredServer = await start(tieredInstall, tieredGraph)
    try {
      const authorization = tieredServer.auth
      if (!authorization) throw new Error('authorization did not initialize')
      const adminResult = await authorization.bootstrap({
        email: 'tiered@example.com',
        provider: 'test',
        subject: 'tiered',
      })
      if (!adminResult.userId) throw new Error('tiered bootstrap did not create a user')
      const admin = await openAdmin(tieredServer.db)
      try {
        const rows = await admin.sql<{ email: string, id: string }[]>`
          SELECT p."id", u."email"
          FROM "PremiumMember" p
          JOIN "Member" m ON m."id" = p."id"
          JOIN "User" u ON u."id" = m."id"
        `
        expect(rows).toEqual([{ email: 'tiered@example.com', id: adminResult.userId }])
      } finally {
        await admin.close()
      }
    } finally {
      await tieredServer.shutdown()
      removeService(tieredInstall)
    }

    const requiredChainInstall = tempDirectory('basis-authorization-required-chain-')
    const requiredChainGraph = new Graph({
      entities: [
        { fields: [{ field: 'email', type: 'String' }], name: 'User' },
        { extends: 'User', fields: [{ field: 'department', type: 'String' }], name: 'Member' },
        { extends: 'Member', fields: [], name: 'PremiumMember' },
      ],
    })
    const requiredChainServer = await start(requiredChainInstall, requiredChainGraph)
    try {
      const authorization = requiredChainServer.auth
      if (!authorization) throw new Error('authorization did not initialize')
      await authorization.bootstrap()
      await expect(authorization.enrollIdentity('test', 'incomplete', {
        email: 'incomplete@example.com',
      })).rejects.toThrow('department')
      const admin = await openAdmin(requiredChainServer.db)
      try {
        const [users] = await admin.sql<{ count: number }[]>`SELECT count(*)::int AS count FROM "User"`
        const [members] = await admin.sql<{ count: number }[]>`SELECT count(*)::int AS count FROM "Member"`
        const [premium] = await admin.sql<{ count: number }[]>`SELECT count(*)::int AS count FROM "PremiumMember"`
        const [identities] = await admin.sql<{ count: number }[]>`
          SELECT count(*)::int AS count FROM "ExternalIdentity" WHERE "subject" = 'incomplete'
        `
        expect(users?.count).toBe(0)
        expect(members?.count).toBe(0)
        expect(premium?.count).toBe(0)
        expect(identities?.count).toBe(0)
      } finally {
        await admin.close()
      }
    } finally {
      await requiredChainServer.shutdown()
      removeService(requiredChainInstall)
    }
  }, 30_000)

  test('enforces the User lifecycle through the explicit owner boundary', async () => {
    const install = tempDirectory('basis-authorization-user-lifecycle-')
    const lifecycleGraph = new Graph({
      entities: [
        {
          fields: [{ field: 'email', type: 'String' }],
          name: 'User',
          security: {
            [Action.Delete]: Security.Public,
            [Action.Read]: [
              { role: 'admin' },
              { where: 'id = $me' },
            ],
          },
        },
        { extends: 'User', fields: [], name: 'MemberUser' },
        {
          fields: [{ field: 'title', type: 'String' }],
          name: 'Item',
          security: {
            [Action.Create]: Security.Public,
            [Action.Read]: Security.Public,
          },
        },
      ],
      security: {
        UserRole: { [Action.Manage]: { role: 'admin' } },
      },
    })
    const server = await start(install, lifecycleGraph)
    try {
      const authorization = server.auth
      if (!authorization) throw new Error('authorization did not initialize')
      const admin = await authorization.bootstrap({
        displayName: 'Admin',
        email: 'admin@example.com',
        provider: 'test',
        subject: 'admin',
      })
      const member = await authorization.enrollIdentity('test', 'member', {
        email: 'member@example.com',
      })
      const other = await authorization.enrollIdentity('test', 'other', {
        email: 'other@example.com',
      })
      if (!admin.userId || !member || !other) throw new Error('identity mapping failed')
      await runAsActor({ id: admin.userId }, () => authorization.assignRole(member, ADMIN_ROLE_ID))
      expect(await runAsActor({ id: member }, () => authorization.can('manage', 'UserRole')))
        .toBe(true)
      expect(await runAsActor({ id: member }, () => authorization.can(
        'delete',
        'User',
        { id: member },
      ))).toBe(false)
      expect(await runAsActor({ id: member }, () => authorization.can(
        'delete',
        'MemberUser',
        { id: member },
      ))).toBe(false)

      await expect(runAsActor({ id: member }, () => server.db.delete(
        'User',
        { field: 'id', operator: '$eq', value: member },
      ))).rejects.toThrow('explicit owner-scoped transaction')
      await expect(runAsActor({ id: member }, () => server.db.tx(async sql => sql.delete(
        'User',
        { field: 'id', operator: '$eq', value: member },
      )))).rejects.toThrow('explicit owner-scoped transaction')

      const item = await runAsActor({ id: member }, () => server.db.create('Item', {
        name: 'Retained',
        title: 'Retained',
      }))
      const session = new Identity({
        provider: 'test',
        public: 'client-id',
        secret: 'client-secret',
      })
      server.identity(session)
      server.api([HttpVerb.Get], 'lifecycle-identity', async (_params, context) => (
        Response.json(context.identity)
      ))
      const sessionRequest = new Request('http://localhost/api/lifecycle-identity')
      const sessionHeaders = new Headers()
      session.set(sessionRequest, sessionHeaders, member)
      const cookie = sessionHeaders.get('set-cookie')?.split(';')[0] ?? ''
      const beforeRequest = new Request('http://localhost/api/lifecycle-identity')
      beforeRequest.headers.set('cookie', cookie)
      expect(await (await server.handle(beforeRequest))?.json()).toBe(member)

      await runAsActor({ id: member }, () => server.db.asOwner(owner => owner.delete(
        'User',
        { field: 'id', operator: '$eq', value: member },
      )))
      expect(await authorization.resolve(member)).toBeNull()
      expect(await authorization.enrollIdentity('test', 'member')).toBeNull()
      expect(await runAsActor({ id: member }, () => authorization.can('manage', 'UserRole')))
        .toBe(false)
      const retained = await server.db.asOwner(async owner => {
        const [row] = await owner.sql<{ createdBy: string | null }[]>`
          SELECT "createdBy.id" AS "createdBy"
          FROM "Entity"
          WHERE "id" = ${item.id}
        `
        return row
      })
      expect(retained?.createdBy).toBe(member)

      const afterRequest = new Request('http://localhost/api/lifecycle-identity')
      afterRequest.headers.set('cookie', cookie)
      expect(await (await server.handle(afterRequest))?.json()).toBeNull()

      await expect(runAsActor({ id: other }, () => server.db.asOwner(owner => owner.delete(
        'User',
        { field: 'id', operator: '$eq', value: member },
      )))).rejects.toThrow('Only the User or an administrator can delete a User')
      await expect(runAsActor(null, () => server.db.asOwner(owner => owner.delete(
        'User',
        { field: 'id', operator: '$eq', value: other },
      )))).rejects.toThrow('Only the User or an administrator can delete a User')

      const hard = await runAsActor({ id: admin.userId }, () => server.db.asOwner(owner => owner.tx(
        tx => tx.create('MemberUser', { email: 'hard@example.com', name: 'Hard delete' }),
      )))
      await expect(runAsActor({ id: other }, () => server.db.asOwner(owner => owner.delete(
        'User',
        { field: 'id', operator: '$eq', value: hard.id },
        { hard: true },
      )))).rejects.toThrow('Administrator required to hard-delete a User')
      expect(await runAsActor({ id: admin.userId }, () => server.db.asOwner(owner => owner.delete(
        'User',
        { field: 'id', operator: '$eq', value: hard.id },
        { hard: true },
      )))).toMatchObject({ deleted: 1 })

      expect(await server.db.asOwner(owner => owner.sql<{ count: number }[]>`
        SELECT COUNT(*)::INT AS "count"
        FROM "User"
        WHERE "id" = ${hard.id}
      `)).toEqual([{ count: 0 }])
      expect(await server.db.sql<{ qual: string }[]>`
        SELECT qual
        FROM pg_policies
        WHERE schemaname = current_schema() AND tablename = 'User' AND cmd = 'DELETE'
      `).toEqual([{ qual: 'false' }])
      const referenced = await runAsActor({ id: admin.userId }, () => server.db.asOwner(owner => owner.tx(
        tx => tx.create('MemberUser', { email: 'referenced@example.com', name: 'Referenced' }),
      )))
      const referencedItem = await runAsActor({ id: referenced.id }, () => server.db.create('Item', {
        name: 'Attribution',
        title: 'Attribution',
      }))
      await expect(runAsActor({ id: admin.userId }, () => server.db.asOwner(owner => owner.delete(
        'User',
        { field: 'id', operator: '$eq', value: referenced.id },
        { hard: true },
      )))).rejects.toThrow()
      expect(await server.db.asOwner(owner => owner.sql<{
        createdBy: string | null,
        user: number,
      }[]>`
        SELECT
          (SELECT COUNT(*)::INT FROM "User" WHERE "id" = ${referenced.id}) AS "user",
          (SELECT "createdBy.id" FROM "Entity" WHERE "id" = ${referencedItem.id}) AS "createdBy"
      `)).toEqual([{ createdBy: referenced.id, user: 1 }])
    } finally {
      await server.shutdown()
      removeService(install)
    }
  })

  test('passes the verified OAuth profile through the Server owner', async () => {
    const install = tempDirectory('basis-authorization-oauth-profile-')
    const oauthGraph = new Graph({
      entities: [{ fields: [{ field: 'email', type: 'String' }], name: 'User' }],
    })
    const server = await start(install, oauthGraph)
    try {
      const authorization = server.auth
      if (!authorization) throw new Error('authorization did not initialize')
      await authorization.bootstrap()
      const session = new Identity({ provider: 'test', public: 'client-id', secret: 'client-secret' })
      server.oauth({
        authorize: state => `/api/oauth/callback?state=${state}`,
        exchange: async () => 'access-token',
        identity: async () => ({
          displayName: 'OAuth User',
          email: 'oauth@example.com',
          subject: 'oauth-subject',
        }),
        session,
      })

      const capture = captureSetCookie()
      let stateCookie = ''
      try {
        const login = await server.handle(new Request('http://localhost/api/oauth/login'))
        expect(login?.status).toBe(302)
        stateCookie = capture.cookies.find(cookie => cookie.startsWith('basis_oauth_state=')) ?? ''
      } finally {
        capture.restore()
      }
      const state = stateCookie.split(';')[0]?.split('=')[1] ?? ''
      const callbackRequest = new Request(
        `http://localhost/api/oauth/callback?code=code&state=${state}`,
      )
      callbackRequest.headers.set('cookie', stateCookie.split(';')[0] ?? '')
      const callback = await server.handle(callbackRequest)
      expect(callback?.status).toBe(302)
      expect(await authorization.enrollIdentity('test', 'oauth-subject', { email: 'oauth@example.com' }))
        .not.toBeNull()
    } finally {
      await server.shutdown()
      removeService(install)
    }
  })
  test('runs application work after OAuth enrollment and repeats for the same User', async () => {
    const install = tempDirectory('basis-authorization-oauth-enrolled-')
    const server = await start(install, oauthUserGraph)
    try {
      const other = await server.db.asOwner(owner => owner.create('User', {
        email: 'other@example.com',
        handle: 'other',
        name: 'Other User',
      }))
      const contributions: string[] = []
      let authorizationBlocked = false
      let handle = 'first'
      const session = new Identity({ provider: 'test', public: 'client-id', secret: 'client-secret' })
      server.oauth({
        authorize: state => `/api/oauth/callback?state=${state}`,
        exchange: async () => 'access-token',
        identity: async () => ({
          displayName: 'OAuth User',
          email: 'oauth@example.com',
          onEnrolled: async ({ db, id }) => {
            contributions.push(id)
            expect(db).not.toHaveProperty('asOwner')
            try {
              const blocked = await db.edit('User', { id: other.id }, { handle: 'hacked' })
              authorizationBlocked = blocked.edited === 0
            } catch {
              authorizationBlocked = true
            }
            await db.edit('User', { id }, { avatarUrl: `avatar:${handle}`, handle })
          },
          subject: 'oauth-enrolled',
        }),
        session,
      })

      const first = await oauthCallback(server)
      expect(first.response?.status).toBe(302)
      expect(first.cookies.some(cookie => cookie.startsWith('auth.test='))).toBe(true)
      expect(contributions).toHaveLength(1)
      const userId = contributions[0] as string
      const readUser = async (id: string): Promise<Record<string, unknown> | undefined> => (
        await server.db.asOwner(owner => owner.query<Record<string, unknown>>('User', {
          fields: ['id', 'email', 'handle', 'avatarUrl'],
          where: { id },
        }))
      )[0]
      expect(await readUser(userId)).toEqual({
        avatarUrl: 'avatar:first',
        email: 'oauth@example.com',
        handle: 'first',
        id: userId,
      })
      expect(authorizationBlocked).toBe(true)
      expect(await readUser(other.id)).toMatchObject({ handle: 'other' })

      handle = 'second'
      const repeated = await oauthCallback(server)
      expect(repeated.response?.status).toBe(302)
      expect(repeated.cookies.some(cookie => cookie.startsWith('auth.test='))).toBe(true)
      expect(contributions).toEqual([userId, userId])
      expect(await readUser(userId)).toEqual({
        avatarUrl: 'avatar:second',
        email: 'oauth@example.com',
        handle: 'second',
        id: userId,
      })
      expect(await server.db.asOwner(owner => owner.sql<{ count: number }[]>`
        SELECT COUNT(*)::int AS count
        FROM "ExternalIdentity"
        WHERE "provider" = 'test' AND "subject" = 'oauth-enrolled'
      `)).toEqual([{ count: 1 }])
    } finally {
      await server.shutdown()
      removeService(install)
    }
  })

  test('does not issue a session when OAuth application work fails and can retry it', async () => {
    const install = tempDirectory('basis-authorization-oauth-failure-')
    const server = await start(install, oauthUserGraph)
    try {
      let fail = true
      const contributions: string[] = []
      const session = new Identity({ provider: 'test', public: 'client-id', secret: 'client-secret' })
      server.oauth({
        authorize: state => `/api/oauth/callback?state=${state}`,
        exchange: async () => 'access-token',
        identity: async () => ({
          displayName: 'Retry User',
          email: 'retry@example.com',
          onEnrolled: async ({ id }) => {
            contributions.push(id)
            if (fail) throw new Error('application provisioning failed')
          },
          subject: 'oauth-retry',
        }),
        session,
      })

      const failed = await oauthCallback(server)
      expect(failed.response?.status).toBe(401)
      expect(failed.cookies.some(cookie => cookie.startsWith('auth.test='))).toBe(false)
      expect(contributions).toHaveLength(1)

      fail = false
      const retried = await oauthCallback(server)
      expect(retried.response?.status).toBe(302)
      expect(retried.cookies.some(cookie => cookie.startsWith('auth.test='))).toBe(true)
      expect(contributions).toEqual([contributions[0], contributions[0]])
      expect(await server.db.asOwner(owner => owner.sql<{ count: number }[]>`
        SELECT COUNT(*)::int AS count
        FROM "ExternalIdentity"
        WHERE "provider" = 'test' AND "subject" = 'oauth-retry'
      `)).toEqual([{ count: 1 }])
    } finally {
      await server.shutdown()
      removeService(install)
    }
  })

  test('does not invoke OAuth application work for revoked or deleted identities', async () => {
    const install = tempDirectory('basis-authorization-oauth-revoked-')
    const server = await start(install, oauthUserGraph)
    try {
      let subject = 'oauth-revoked'
      const contributions: string[] = []
      const session = new Identity({ provider: 'test', public: 'client-id', secret: 'client-secret' })
      server.oauth({
        authorize: state => `/api/oauth/callback?state=${state}`,
        exchange: async () => 'access-token',
        identity: async () => ({
          displayName: subject,
          email: `${subject}@example.com`,
          onEnrolled: async ({ id }) => {
            contributions.push(id)
          },
          subject,
        }),
        session,
      })

      expect((await oauthCallback(server)).response?.status).toBe(302)
      const revokedId = contributions[0] as string
      await server.db.asOwner(owner => owner.sql`
        UPDATE "ExternalIdentity"
        SET "revoked" = true
        WHERE "provider" = 'test' AND "subject" = 'oauth-revoked'
      `)
      const revoked = await oauthCallback(server)
      expect(revoked.response?.status).toBe(401)
      expect(revoked.cookies.some(cookie => cookie.startsWith('auth.test='))).toBe(false)
      expect(contributions).toEqual([revokedId])

      subject = 'oauth-deleted'
      expect((await oauthCallback(server)).response?.status).toBe(302)
      const deletedId = contributions[1] as string
      await server.db.asOwner(owner => owner.sql`
        UPDATE "User"
        SET "deletedAt" = NOW()
        WHERE "id" = ${deletedId}
      `)
      const deleted = await oauthCallback(server)
      expect(deleted.response?.status).toBe(401)
      expect(deleted.cookies.some(cookie => cookie.startsWith('auth.test='))).toBe(false)
      expect(contributions).toEqual([revokedId, deletedId])
    } finally {
      await server.shutdown()
      removeService(install)
    }
  })

  test('enrolls one canonical User across concurrent first OAuth completions', async () => {
    const install = tempDirectory('basis-authorization-oauth-concurrent-')
    const server = await start(install, oauthUserGraph)
    try {
      const contributions: string[] = []
      const session = new Identity({ provider: 'test', public: 'client-id', secret: 'client-secret' })
      server.oauth({
        authorize: state => `/api/oauth/callback?state=${state}`,
        exchange: async () => 'access-token',
        identity: async () => ({
          displayName: 'Concurrent User',
          email: 'concurrent@example.com',
          onEnrolled: async ({ id }) => {
            contributions.push(id)
          },
          subject: 'oauth-concurrent',
        }),
        session,
      })
      const stateCookies: string[] = []
      for (let index = 0; index < 2; index += 1) {
        const capture = captureSetCookie()
        try {
          const login = await server.handle(new Request('http://localhost/api/oauth/login'))
          expect(login?.status).toBe(302)
          const state = capture.cookies.find(cookie => cookie.startsWith('basis_oauth_state='))
            ?.split(';')[0]
          if (state === undefined) throw new Error('OAuth login did not set a state cookie')
          stateCookies.push(state)
        } finally {
          capture.restore()
        }
      }
      const capture = captureSetCookie()
      try {
        const responses = await Promise.all(
          stateCookies.map(cookie => server.handle(oauthCallbackRequest(cookie))),
        )
        expect(responses.map(response => response?.status)).toEqual([302, 302])
        expect(capture.cookies.filter(cookie => cookie.startsWith('auth.test='))).toHaveLength(2)
      } finally {
        capture.restore()
      }
      expect(contributions).toHaveLength(2)
      expect(new Set(contributions).size).toBe(1)
      expect(await server.db.asOwner(owner => owner.sql<{ count: number, id: string | null }[]>`
        SELECT COUNT(*)::int AS count, MIN("user.id") AS id
        FROM "ExternalIdentity"
        WHERE "provider" = 'test' AND "subject" = 'oauth-concurrent'
      `)).toEqual([{ count: 1, id: contributions[0] }])
    } finally {
      await server.shutdown()
      removeService(install)
    }
  })

  test('enforces relationship membership grants through PostgreSQL RLS', async () => {
    const membershipGraph = new Graph({
      entities: [
        {
          fields: [{ field: 'title', type: 'String' }],
          name: 'Workspace',
          security: {
            [Action.Read]: { where: 'members $contains (id = $me)' },
            [Action.Update]: [
              { where: "members $contains (id = $me $and workspaceMembership.role = 'Owner')" },
              { where: "members $contains (id = $me $and workspaceMembership.role = 'Editor')" },
            ],
          },
        },
        { fields: [{ field: 'email', type: 'String' }], name: 'User' },
      ],
      relationships: [{
        between: [
          { field: 'workspace', inverse: 'members', target: 'Workspace' },
          { field: 'user', inverse: 'workspaces', target: 'User' },
        ],
        fields: [{ field: 'role', type: 'String' }],
        name: 'WorkspaceMembership',
      }],
    })
    const install = tempDirectory('basis-authorization-membership-')
    const server = await start(install, membershipGraph)
    const admin = await openAdmin(server.db)
    try {
      const authorization = server.auth
      if (!authorization) throw new Error('authorization did not initialize')
      const bootstrap = await authorization.bootstrap({
        displayName: 'Admin',
        email: 'admin@example.com',
        provider: 'test',
        subject: 'admin',
      })
      if (!bootstrap.userId) throw new Error('bootstrap did not create an administrator')
      const alice = await authorization.enrollIdentity('test', 'alice', { email: 'alice@example.com' })
      const bob = await authorization.enrollIdentity('test', 'bob', { email: 'bob@example.com' })
      const charlie = await authorization.enrollIdentity('test', 'charlie', { email: 'charlie@example.com' })
      if (!alice || !bob || !charlie) throw new Error('membership users were not enrolled')
      const workspaceA = randomUUID()
      const workspaceB = randomUUID()
      await admin.sql.begin(async tx => {
        for (const [id, title] of [[workspaceA, 'Workspace A'], [workspaceB, 'Workspace B']] as const) {
          await tx`
            INSERT INTO "Entity" ("id", "name", "entity")
            VALUES (${id}, ${title}, 'Workspace')
          `
          await tx`
            INSERT INTO "Workspace" ("id", "title")
            VALUES (${id}, ${title})
          `
        }
        await tx`
          INSERT INTO "WorkspaceMembership" ("workspace.id", "user.id", "role")
          VALUES
            (${workspaceA}, ${alice}, 'Owner'),
            (${workspaceA}, ${bob}, 'Editor'),
            (${workspaceB}, ${bob}, 'Viewer')
        `
      })
      const asActor = <T>(actor: string | null, work: () => T): T => runAsActor({ id: actor }, work)
      const read = (actor: string | null) => asActor(actor, () => server.db.query('Workspace', {
        fields: ['id', 'title'],
        orderBy: 'title',
      }))
      expect(await read(alice)).toEqual([{ id: workspaceA, title: 'Workspace A' }])
      expect(await read(bob)).toEqual([
        { id: workspaceA, title: 'Workspace A' },
        { id: workspaceB, title: 'Workspace B' },
      ])
      expect(await read(charlie)).toEqual([])
      expect(await read(null)).toEqual([])

      const direct = await asActor(bob, () => server.db.tx(async sql => sql<{ id: string }[]>`
        SELECT "id"
        FROM "Workspace"
        ORDER BY "id"
      `))
      expect(direct.map(row => row.id).sort()).toEqual([workspaceA, workspaceB].sort())
      const hiddenMemberships = await asActor(bob, () => server.db.tx(async sql => sql<{ role: string }[]>`
        SELECT "role"
        FROM "WorkspaceMembership"
      `))
      expect(hiddenMemberships).toEqual([])

      expect(await asActor(alice, () => authorization.can('read', 'Workspace', { id: workspaceA })))
        .toBe(true)
      expect(await asActor(alice, () => authorization.can('read', 'Workspace', { id: workspaceB })))
        .toBe(false)
      expect(await asActor(bob, () => authorization.can('update', 'Workspace', { id: workspaceA })))
        .toBe(true)
      expect(await asActor(bob, () => authorization.can('update', 'Workspace', { id: workspaceB })))
        .toBe(false)
      expect(await asActor(charlie, () => authorization.can('read', 'Workspace', { id: workspaceA })))
        .toBe(false)

      const update = (actor: string, id: string, title: string) => asActor(actor, () => (
        server.db.tx(async sql => sql<{ id: string }[]>`
          UPDATE "Workspace"
          SET "title" = ${title}
          WHERE "id" = ${id}
          RETURNING "id"
        `)
      ))
      expect(await update(bob, workspaceA, 'Workspace A edited')).toHaveLength(1)
      expect(await update(bob, workspaceB, 'Workspace B edited')).toHaveLength(0)
      expect(await update(bob, randomUUID(), 'Unrelated')).toHaveLength(0)

      await admin.sql`
        UPDATE "WorkspaceMembership"
        SET "role" = 'Viewer'
        WHERE "workspace.id" = ${workspaceA} AND "user.id" = ${bob}
      `
      expect(await update(bob, workspaceA, 'Workspace A viewer')).toHaveLength(0)
      expect(await read(bob)).toContainEqual({ id: workspaceA, title: 'Workspace A edited' })

      await admin.sql`
        DELETE FROM "WorkspaceMembership"
        WHERE "workspace.id" = ${workspaceB} AND "user.id" = ${bob}
      `
      expect(await read(bob)).toEqual([{ id: workspaceA, title: 'Workspace A edited' }])

      const concurrent = await Promise.all([
        asActor(alice, () => server.db.query('Workspace', { fields: ['id'] })),
        asActor(bob, () => server.db.query('Workspace', { fields: ['id'] })),
        asActor(charlie, () => server.db.query('Workspace', { fields: ['id'] })),
      ])
      expect(concurrent).toEqual([
        [{ id: workspaceA }],
        [{ id: workspaceA }],
        [],
      ])
      await expect(asActor(bob, () => server.db.tx(async sql => {
        await sql`
          SELECT 1
        `
        throw new Error('simulated request failure')
      }))).rejects.toThrow('simulated request failure')
      expect(await read(alice)).toEqual([{ id: workspaceA, title: 'Workspace A edited' }])
    } finally {
      await admin.close()
      await server.shutdown()
      removeService(install)
    }
  }, 30_000)

  test('authorizes navigation and collection counts through polymorphic document membership', async () => {
    const documentGraph = new Graph({
      entities: [
        {
          fields: [
            { field: 'code', type: 'String' },
            {
              cardinality: 'Many',
              field: 'sections',
              inverse: 'document',
              target: 'Section',
              type: 'Inverse',
            },
          ],
          name: 'Document',
          security: { [Action.Read]: Security.Public },
        },
        { extends: 'Document', fields: [], name: 'PublicDocument' },
        {
          extends: 'Document',
          fields: [{ field: 'workspace', target: 'Workspace', type: 'Entity' }],
          name: 'PrivateDocument',
        },
        {
          fields: [{
            cardinality: 'Many',
            field: 'members',
            inverse: 'workspace',
            target: 'Member',
            type: 'Inverse',
          }],
          name: 'Workspace',
          security: { [Action.Read]: Security.Public },
        },
        { fields: [{ field: 'email', type: 'String' }], name: 'User' },
        {
          fields: [
            { field: 'user', target: 'User', type: 'Entity' },
            { field: 'workspace', inverse: 'members', target: 'Workspace', type: 'Entity' },
          ],
          name: 'Member',
          security: { [Action.Read]: Security.Public },
        },
        {
          fields: [
            { field: 'title', type: 'String' },
            { field: 'document', inverse: 'sections', target: 'Document', type: 'Entity' },
          ],
          name: 'Section',
          security: {
            [Action.Read]: [
              { where: "document.entity = 'PublicDocument'" },
              { where: 'document.workspace.members $contains (user = $me)' },
            ],
          },
        },
        {
          fields: [{ field: 'document', target: 'Document', type: 'Entity' }],
          name: 'NegatedSection',
          security: {
            [Action.Read]: {
              where: 'NOT(document.workspace.members $contains (user = $me))',
            },
          },
        },
      ],
    })
    const install = tempDirectory('basis-authorization-polymorphic-')
    const server = await start(install, documentGraph)
    const admin = await openAdmin(server.db)
    try {
      const authorization = server.auth
      if (!authorization) throw new Error('authorization did not initialize')
      const bootstrap = await authorization.bootstrap({
        displayName: 'Admin',
        email: 'admin@example.com',
        provider: 'test',
        subject: 'admin',
      })
      if (!bootstrap.userId) throw new Error('bootstrap did not create an administrator')
      const alice = await authorization.enrollIdentity('test', 'alice', { email: 'alice@example.com' })
      const bob = await authorization.enrollIdentity('test', 'bob', { email: 'bob@example.com' })
      const charlie = await authorization.enrollIdentity('test', 'charlie', { email: 'charlie@example.com' })
      if (!alice || !bob || !charlie) throw new Error('authorization users were not enrolled')
      const publicDocument = randomUUID()
      const privateDocumentA = randomUUID()
      const privateDocumentB = randomUUID()
      const privateDocumentC = randomUUID()
      const workspaceA = randomUUID()
      const workspaceB = randomUUID()
      const publicSection = randomUUID()
      const privateSectionA = randomUUID()
      const privateSectionB = randomUUID()
      const privateSectionC = randomUUID()
      const negatedPublic = randomUUID()
      const negatedPrivateA = randomUUID()
      const negatedPrivateB = randomUUID()
      const memberAlice = randomUUID()
      const memberBob = randomUUID()
      await admin.sql.begin(async tx => {
        await tx`
          INSERT INTO "Entity" ("id", "name", "entity")
          VALUES
            (${publicDocument}, 'Public Document', 'PublicDocument'),
            (${privateDocumentA}, 'Private A', 'PrivateDocument'),
            (${privateDocumentB}, 'Private B', 'PrivateDocument'),
            (${privateDocumentC}, 'Private C', 'PrivateDocument'),
            (${workspaceA}, 'Workspace A', 'Workspace'),
            (${workspaceB}, 'Workspace B', 'Workspace'),
            (${publicSection}, 'Public Section', 'Section'),
            (${privateSectionA}, 'Private Section A', 'Section'),
            (${privateSectionB}, 'Private Section B', 'Section'),
            (${privateSectionC}, 'Private Section C', 'Section'),
            (${negatedPublic}, 'Negated Public', 'NegatedSection'),
            (${negatedPrivateA}, 'Negated Private A', 'NegatedSection'),
            (${negatedPrivateB}, 'Negated Private B', 'NegatedSection'),
            (${memberAlice}, 'Member Alice', 'Member'),
            (${memberBob}, 'Member Bob', 'Member')
        `
        await tx`
          INSERT INTO "Document" ("id", "code")
          VALUES
            (${publicDocument}, 'public'),
            (${privateDocumentA}, 'private-a'),
            (${privateDocumentB}, 'private-b'),
            (${privateDocumentC}, 'private-c')
        `
        await tx`
          INSERT INTO "PublicDocument" ("id") VALUES (${publicDocument})
        `
        await tx`
          INSERT INTO "Workspace" ("id") VALUES (${workspaceA}), (${workspaceB})
        `
        await tx`
          INSERT INTO "PrivateDocument" ("id", "workspace.id")
          VALUES
            (${privateDocumentA}, ${workspaceA}),
            (${privateDocumentB}, ${workspaceB}),
            (${privateDocumentC}, ${null})
        `
        await tx`
          INSERT INTO "Member" ("id", "user.id", "workspace.id")
          VALUES
            (${memberAlice}, ${alice}, ${workspaceA}),
            (${memberBob}, ${bob}, ${workspaceB})
        `
        await tx`
          INSERT INTO "Section" ("id", "title", "document.id")
          VALUES
            (${publicSection}, 'Public', ${publicDocument}),
            (${privateSectionA}, 'Private A', ${privateDocumentA}),
            (${privateSectionB}, 'Private B', ${privateDocumentB}),
            (${privateSectionC}, 'Private C', ${privateDocumentC})
        `
        await tx`
          INSERT INTO "NegatedSection" ("id", "document.id")
          VALUES
            (${negatedPublic}, ${publicDocument}),
            (${negatedPrivateA}, ${privateDocumentA}),
            (${negatedPrivateB}, ${privateDocumentB})
        `
      })
      const asActor = <T>(actor: string | null, work: () => T): T => runAsActor({ id: actor }, work)
      const read = (actor: string | null) => asActor(actor, () => server.db.query('Section', {
        fields: ['id'],
        orderBy: 'id',
      }))
      expect(await read(null)).toEqual([{ id: publicSection }])
      expect(await read(alice)).toEqual([{ id: publicSection }, { id: privateSectionA }]
        .sort((left, right) => left.id.localeCompare(right.id)))
      expect(await read(bob)).toEqual([{ id: publicSection }, { id: privateSectionB }]
        .sort((left, right) => left.id.localeCompare(right.id)))
      expect(await read(charlie)).toEqual([{ id: publicSection }])

      const direct = (actor: string | null) => asActor(actor, () => server.db.tx(async sql => (
        sql<{ id: string }[]>`
          SELECT "id"
          FROM "Section"
          ORDER BY "id"
        `
      )))
      expect((await direct(null)).map(row => row.id)).toEqual([publicSection])
      expect((await direct(alice)).map(row => row.id)).toEqual(
        [publicSection, privateSectionA].sort((left, right) => left.localeCompare(right)),
      )
      expect((await direct(charlie)).map(row => row.id)).toEqual([publicSection])

      const privateQuery = (actor: string | null) => asActor(actor, () => server.db.query('Section', {
        fields: ['id'],
        orderBy: 'id',
        where: 'document.workspace.members $contains (user = $me)',
      }))
      expect(await privateQuery(alice)).toEqual([{ id: privateSectionA }])
      expect(await privateQuery(null)).toEqual([])
      expect(await privateQuery(charlie)).toEqual([])
      const negated = await asActor(alice, () => server.db.query('NegatedSection', {
        fields: ['id'],
        orderBy: 'id',
      }))
      expect(negated).toEqual([{ id: negatedPrivateB }])

      expect(await asActor(alice, () => authorization.can('read', 'Section', { id: privateSectionA })))
        .toBe(true)
      expect(await asActor(alice, () => authorization.can('read', 'Section', { id: privateSectionB })))
        .toBe(false)
      expect(await asActor(alice, () => authorization.can('read', 'Section', { id: privateSectionC })))
        .toBe(false)
      expect(await asActor(charlie, () => authorization.can('read', 'Section', { id: privateSectionA })))
        .toBe(false)
      expect(await asActor(alice, () => authorization.can('create', 'Section', { id: randomUUID() })))
        .toBe(false)
      expect(await asActor(alice, () => authorization.can('update', 'Section', { id: privateSectionA })))
        .toBe(false)
      expect(await asActor(alice, () => authorization.can('delete', 'Section', { id: privateSectionA })))
        .toBe(false)

      const sectionsForActor = async (
        actor: string | null,
        document: string,
      ): Promise<{ readonly ids: string[], readonly matched: number }> => {
        const documents = await asActor(actor, () => server.db.query<{
          readonly id: string,
          readonly sections: {
            readonly $matched: number,
            readonly items: readonly { readonly id: string }[],
          },
        }>('Document', { fields: ['id', 'sections{$limit:null}'], orderBy: 'id' }))
        const sections = documents.find(candidate => candidate.id === document)?.sections
        return {
          ids: sections?.items.map(section => section.id)
            .sort((left, right) => left.localeCompare(right)) ?? [],
          matched: sections?.$matched ?? 0,
        }
      }
      expect(await sectionsForActor(null, privateDocumentA)).toEqual({ ids: [], matched: 0 })
      expect(await sectionsForActor(charlie, privateDocumentA)).toEqual({ ids: [], matched: 0 })
      expect(await sectionsForActor(alice, privateDocumentA)).toEqual({
        ids: [privateSectionA],
        matched: 1,
      })
      expect(await sectionsForActor(alice, privateDocumentB)).toEqual({ ids: [], matched: 0 })
      expect(await sectionsForActor(alice, privateDocumentC)).toEqual({ ids: [], matched: 0 })
      expect(await sectionsForActor(bob, privateDocumentB)).toEqual({
        ids: [privateSectionB],
        matched: 1,
      })
    } finally {
      await admin.close()
      await server.shutdown()
      removeService(install)
    }
  }, 30_000)

  test('keeps unauthorized polymorphic descendants out of navigation and counts', async () => {
    const polymorphicGraph = new Graph({
      entities: [
        {
          fields: [{
            cardinality: 'Many',
            field: 'items',
            inverse: 'library',
            target: 'Item',
            type: 'Inverse',
          }],
          name: 'Library',
          security: { [Action.Read]: Security.Public },
        },
        {
          fields: [{ field: 'library', inverse: 'items', target: 'Library', type: 'Entity' }],
          name: 'Item',
        },
        { extends: 'Item', fields: [], name: 'PublicItem', security: { [Action.Read]: Security.Public } },
        {
          extends: 'Item',
          fields: [{ field: 'owner', target: 'User', type: 'Entity' }],
          name: 'PrivateItem',
          security: { [Action.Read]: { where: 'owner = $me' } },
        },
        { fields: [{ field: 'email', type: 'String' }], name: 'User' },
      ],
    })
    const install = tempDirectory('basis-authorization-polymorphic-leaves-')
    const server = await start(install, polymorphicGraph)
    const admin = await openAdmin(server.db)
    try {
      const authorization = server.auth
      if (!authorization) throw new Error('authorization did not initialize')
      const bootstrap = await authorization.bootstrap({
        displayName: 'Admin',
        email: 'admin@example.com',
        provider: 'test',
        subject: 'admin',
      })
      if (!bootstrap.userId) throw new Error('bootstrap did not create an administrator')
      const alice = await authorization.enrollIdentity('test', 'alice', { email: 'alice@example.com' })
      const bob = await authorization.enrollIdentity('test', 'bob', { email: 'bob@example.com' })
      if (!alice || !bob) throw new Error('authorization users were not enrolled')
      const library = randomUUID()
      const publicItem = randomUUID()
      const aliceItem = randomUUID()
      const bobItem = randomUUID()
      await admin.sql.begin(async tx => {
        await tx`
          INSERT INTO "Entity" ("id", "name", "entity")
          VALUES
            (${library}, 'Library', 'Library'),
            (${publicItem}, 'Public item', 'PublicItem'),
            (${aliceItem}, 'Alice item', 'PrivateItem'),
            (${bobItem}, 'Bob item', 'PrivateItem')
        `
        await tx`INSERT INTO "Library" ("id") VALUES (${library})`
        await tx`
          INSERT INTO "Item" ("id", "library.id")
          VALUES
            (${publicItem}, ${library}),
            (${aliceItem}, ${library}),
            (${bobItem}, ${library})
        `
        await tx`INSERT INTO "PublicItem" ("id") VALUES (${publicItem})`
        await tx`
          INSERT INTO "PrivateItem" ("id", "owner.id")
          VALUES
            (${aliceItem}, ${alice}),
            (${bobItem}, ${bob})
        `
      })
      const asActor = <T>(actor: string | null, work: () => T): T => runAsActor({ id: actor }, work)
      const visibleItems = (actor: string | null) => asActor(actor, () => server.db.query<{ id: string }>('Item', {
        fields: ['id'],
        orderBy: 'id',
      }))
      expect((await visibleItems(null)).map(item => item.id)).toEqual([publicItem])
      expect((await visibleItems(alice)).map(item => item.id)).toEqual(
        [publicItem, aliceItem].sort((left, right) => left.localeCompare(right)),
      )
      expect((await visibleItems(bob)).map(item => item.id)).toEqual(
        [publicItem, bobItem].sort((left, right) => left.localeCompare(right)),
      )

      const navigation = (actor: string | null) => asActor(actor, () => server.db.query<{
        readonly id: string,
        readonly items: {
          readonly $matched: number,
          readonly items: readonly { readonly id: string }[],
        },
      }>('Library', { fields: ['id', 'items{$limit:null}'], orderBy: 'id' }))
      const forAlice = await navigation(alice)
      expect(forAlice[0]?.items.items.map(item => item.id).sort((left, right) => left.localeCompare(right)))
        .toEqual([publicItem, aliceItem].sort((left, right) => left.localeCompare(right)))
      expect(forAlice[0]?.items.$matched).toBe(2)
      const forBob = await navigation(bob)
      expect(forBob[0]?.items.items.map(item => item.id).sort((left, right) => left.localeCompare(right)))
        .toEqual([publicItem, bobItem].sort((left, right) => left.localeCompare(right)))
      expect(forBob[0]?.items.$matched).toBe(2)
      expect((await navigation(null))[0]?.items.$matched).toBe(1)
    } finally {
      await admin.close()
      await server.shutdown()
      removeService(install)
    }
  }, 30_000)

  test('authorizes nullable descendant member fields through relationship policies', async () => {
    const memberGraph = new Graph({
      entities: [
        {
          fields: [{ field: 'title', type: 'String' }],
          name: 'Campaign',
          security: { [Action.Read]: { where: 'members $contains (company = null)' } },
        },
        {
          fields: [],
          name: 'Person',
          security: { [Action.Read]: Security.Public },
        },
        {
          extends: 'Person',
          fields: [{ field: 'company', nullable: true, type: 'String' }],
          name: 'Client',
        },
        { extends: 'Person', fields: [], name: 'SystemUser' },
      ],
      relationships: [{
        between: [
          { field: 'campaign', inverse: 'members', target: 'Campaign' },
          { field: 'person', inverse: 'campaigns', target: 'Person' },
        ],
        fields: [],
        name: 'CampaignMembership',
      }],
      security: {
        CampaignMembership: { [Action.Read]: Security.Public },
      },
    })
    const install = tempDirectory('basis-authorization-member-fields-')
    const server = await start(install, memberGraph)
    const admin = await openAdmin(server.db)
    try {
      const campaignClient = randomUUID()
      const campaignSystem = randomUUID()
      const client = randomUUID()
      const systemUser = randomUUID()
      await admin.sql.begin(async tx => {
        await tx`
          INSERT INTO "Entity" ("id", "name", "entity")
          VALUES
            (${campaignClient}, 'Client Campaign', 'Campaign'),
            (${campaignSystem}, 'System Campaign', 'Campaign'),
            (${client}, 'Client Person', 'Client'),
            (${systemUser}, 'System Person', 'SystemUser')
        `
        await tx`
          INSERT INTO "Campaign" ("id", "title")
          VALUES
            (${campaignClient}, 'Client Campaign'),
            (${campaignSystem}, 'System Campaign')
        `
        await tx`
          INSERT INTO "Person" ("id")
          VALUES (${client}), (${systemUser})
        `
        await tx`
          INSERT INTO "Client" ("id", "company")
          VALUES (${client}, ${null})
        `
        await tx`
          INSERT INTO "SystemUser" ("id")
          VALUES (${systemUser})
        `
        await tx`
          INSERT INTO "CampaignMembership" ("campaign.id", "person.id")
          VALUES
            (${campaignClient}, ${client}),
            (${campaignSystem}, ${systemUser})
        `
      })
      const asActor = <T>(actor: string | null, work: () => T): T => runAsActor({ id: actor }, work)
      const read = () => asActor(null, () => server.db.query('Campaign', {
        fields: ['id'],
        orderBy: 'id',
      }))
      expect(await read()).toEqual([{ id: campaignClient }])
      const source = await asActor(null, () => server.db.query('Campaign', {
        fields: ['id'],
        orderBy: 'id',
        where: 'members $contains (company = null)',
      }))
      const structured = await asActor(null, () => server.db.query('Campaign', {
        fields: ['id'],
        orderBy: 'id',
        where: {
          field: 'members',
          filters: [{ field: 'company', operator: Operator.Comparison.Equal, value: null }],
          operator: Operator.Comparison.Contains,
        },
      }))
      expect(source).toEqual([{ id: campaignClient }])
      expect(structured).toEqual(source)
    } finally {
      await admin.close()
      await server.shutdown()
      removeService(install)
    }
  }, 30_000)

  test('enforces explicit collection membership through PostgreSQL RLS', async () => {
    const explicitGraph = new Graph({
      entities: [
        {
          fields: [
            { field: 'title', type: 'String' },
            {
              field: 'memberships',
              target: 'WorkspaceMembership',
              type: 'Collection',
              via: "WorkspaceMembership[workspace = @ $and role != 'Banned']",
            },
          ],
          name: 'Workspace',
          security: {
            [Action.Read]: { where: "memberships $contains (user = $me $and role = 'Owner')" },
          },
        },
        { fields: [{ field: 'email', type: 'String' }], name: 'User' },
      ],
      relationships: [{
        between: [
          { field: 'workspace', target: 'Workspace' },
          { field: 'user', target: 'User' },
        ],
        fields: [{ field: 'role', type: 'String' }],
        name: 'WorkspaceMembership',
      }],
    })
    const install = tempDirectory('basis-authorization-explicit-')
    const server = await start(install, explicitGraph)
    const admin = await openAdmin(server.db)
    try {
      const authorization = server.auth
      if (!authorization) throw new Error('authorization did not initialize')
      const bootstrap = await authorization.bootstrap({
        displayName: 'Admin',
        email: 'admin@example.com',
        provider: 'test',
        subject: 'admin',
      })
      if (!bootstrap.userId) throw new Error('bootstrap did not create an administrator')
      const alice = await authorization.enrollIdentity('test', 'alice', { email: 'alice@example.com' })
      const bob = await authorization.enrollIdentity('test', 'bob', { email: 'bob@example.com' })
      const charlie = await authorization.enrollIdentity('test', 'charlie', { email: 'charlie@example.com' })
      if (!alice || !bob || !charlie) throw new Error('membership users were not enrolled')
      const workspaceA = randomUUID()
      const workspaceB = randomUUID()
      await admin.sql.begin(async tx => {
        for (const [id, title] of [[workspaceA, 'Workspace A'], [workspaceB, 'Workspace B']] as const) {
          await tx`
            INSERT INTO "Entity" ("id", "name", "entity")
            VALUES (${id}, ${title}, 'Workspace')
          `
          await tx`
            INSERT INTO "Workspace" ("id", "title")
            VALUES (${id}, ${title})
          `
        }
        await tx`
          INSERT INTO "WorkspaceMembership" ("workspace.id", "user.id", "role")
          VALUES
            (${workspaceA}, ${alice}, 'Owner'),
            (${workspaceA}, ${bob}, 'Editor'),
            (${workspaceB}, ${bob}, 'Owner')
        `
      })
      const asActor = <T>(actor: string | null, work: () => T): T => runAsActor({ id: actor }, work)
      const read = (actor: string | null) => asActor(actor, () => server.db.query('Workspace', {
        fields: ['id', 'title'],
        orderBy: 'title',
      }))
      expect(await read(alice)).toEqual([{ id: workspaceA, title: 'Workspace A' }])
      expect(await read(bob)).toEqual([{ id: workspaceB, title: 'Workspace B' }])
      expect(await read(charlie)).toEqual([])
      expect(await read(null)).toEqual([])

      const direct = await asActor(bob, () => server.db.tx(async sql => sql<{ id: string }[]>`
        SELECT "id"
        FROM "Workspace"
        ORDER BY "id"
      `))
      expect(direct.map(row => row.id)).toEqual([workspaceB])

      await admin.sql`
        UPDATE "WorkspaceMembership"
        SET "role" = 'Owner'
        WHERE "workspace.id" = ${workspaceA} AND "user.id" = ${bob}
      `
      expect((await read(bob)).map(row => row.id).sort()).toEqual(
        [workspaceA, workspaceB].sort(),
      )

      await admin.sql`
        DELETE FROM "WorkspaceMembership"
        WHERE "workspace.id" = ${workspaceB} AND "user.id" = ${bob}
      `
      expect((await read(bob)).map(row => row.id)).toEqual([workspaceA])
    } finally {
      await admin.close()
      await server.shutdown()
      removeService(install)
    }
  }, 30_000)

  test('enforces multi-edge explicit Entity membership through PostgreSQL RLS', async () => {
    const makeGraph = (where: string) => new Graph({
      entities: [
        {
          fields: [
            { field: 'title', type: 'String' },
            {
              field: 'members',
              target: 'User',
              type: 'Collection',
              via: 'WorkspaceAccess[workspace = @].user',
            },
          ],
          name: 'Workspace',
          security: {
            [Action.Read]: { where },
          },
        },
        { fields: [], name: 'User' },
        { fields: [], name: 'Scope' },
      ],
      relationships: [{
        between: [
          { field: 'workspace', target: 'Workspace' },
          { field: 'user', target: 'User' },
          { field: 'scope', target: 'Scope' },
        ],
        fields: [{ field: 'quantity', type: 'Number' }],
        name: 'WorkspaceAccess',
      }],
    })
    const singleLine = makeGraph(
      'members $contains (id = $me $and workspaceAccess.quantity > 4)',
    )
    const multiline = makeGraph(`
      members $contains (
        id = $me
        $and workspaceAccess.quantity > 4
      )
    `)
    const policies = (candidate: Graph) => candidate.physicalSchema('basis_app', true).functions
      .filter(fn => fn.name.startsWith('policy_'))
      .map(fn => fn.sql)
    expect(policies(multiline)).toEqual(policies(singleLine))
    const install = tempDirectory('basis-authorization-multi-edge-')
    const server = await start(install, multiline)
    const admin = await openAdmin(server.db)
    try {
      const authorization = server.auth
      if (!authorization) throw new Error('authorization did not initialize')
      const bootstrap = await authorization.bootstrap({
        displayName: 'Admin',
        email: 'admin@example.com',
        provider: 'test',
        subject: 'admin',
      })
      if (!bootstrap.userId) throw new Error('bootstrap did not create an administrator')
      const alice = await authorization.enrollIdentity('test', 'alice', { email: 'alice@example.com' })
      const bob = await authorization.enrollIdentity('test', 'bob', { email: 'bob@example.com' })
      const charlie = await authorization.enrollIdentity('test', 'charlie', { email: 'charlie@example.com' })
      if (!alice || !bob || !charlie) throw new Error('membership users were not enrolled')
      const workspaceA = randomUUID()
      const workspaceB = randomUUID()
      const scopeOne = randomUUID()
      const scopeTwo = randomUUID()
      await admin.sql.begin(async tx => {
        await tx`
          INSERT INTO "Entity" ("id", "name", "entity")
          VALUES
            (${workspaceA}, 'Workspace A', 'Workspace'),
            (${workspaceB}, 'Workspace B', 'Workspace'),
            (${scopeOne}, 'Scope One', 'Scope'),
            (${scopeTwo}, 'Scope Two', 'Scope')
        `
        await tx`
          INSERT INTO "Workspace" ("id", "title")
          VALUES (${workspaceA}, 'Workspace A'), (${workspaceB}, 'Workspace B')
        `
        await tx`
          INSERT INTO "Scope" ("id")
          VALUES (${scopeOne}), (${scopeTwo})
        `
        await tx`
          INSERT INTO "WorkspaceAccess" ("workspace.id", "user.id", "scope.id", "quantity")
          VALUES
            (${workspaceA}, ${alice}, ${scopeOne}, 2),
            (${workspaceA}, ${alice}, ${scopeTwo}, 5),
            (${workspaceA}, ${bob}, ${scopeOne}, 2),
            (${workspaceB}, ${bob}, ${scopeOne}, 9),
            (${workspaceA}, ${charlie}, ${scopeOne}, 9)
        `
      })
      const asActor = <T>(actor: string | null, work: () => T): T => runAsActor({ id: actor }, work)
      const read = (actor: string | null) => asActor(actor, () => server.db.query('Workspace', {
        fields: ['id', 'title'],
        orderBy: 'title',
      }))
      expect(await read(alice)).toEqual([{ id: workspaceA, title: 'Workspace A' }])
      expect(await read(bob)).toEqual([{ id: workspaceB, title: 'Workspace B' }])
      expect(await read(charlie)).toEqual([{ id: workspaceA, title: 'Workspace A' }])
      expect(await read(null)).toEqual([])

      const direct = await asActor(alice, () => server.db.tx(async sql => sql<{ id: string }[]>`
        SELECT "id"
        FROM "Workspace"
        ORDER BY "id"
      `))
      expect(direct.map(row => row.id)).toEqual([workspaceA])

      await admin.sql`
        UPDATE "WorkspaceAccess"
        SET "quantity" = 1
        WHERE "workspace.id" = ${workspaceA}
          AND "user.id" = ${alice}
          AND "scope.id" = ${scopeTwo}
      `
      expect(await read(alice)).toEqual([])

      await admin.sql`
        UPDATE "WorkspaceAccess"
        SET "quantity" = 8
        WHERE "workspace.id" = ${workspaceA}
          AND "user.id" = ${alice}
          AND "scope.id" = ${scopeTwo}
      `
      expect(await read(alice)).toEqual([{ id: workspaceA, title: 'Workspace A' }])
    } finally {
      await admin.close()
      await server.shutdown()
      removeService(install)
    }
  }, 30_000)

  test('escapes adversarial authored values in generated RLS policies', async () => {
    const payload = 'Banned$$\'; DROP TABLE "Workspace"; --'
    const adversarialGraph = new Graph({
      entities: [
        {
          fields: [
            { field: 'title', type: 'String' },
            {
              field: 'memberships',
              target: 'WorkspaceMembership',
              type: 'Collection',
              via: `WorkspaceMembership[workspace = @ $and role != '${payload.replaceAll("'", "\\'")}']`,
            },
          ],
          name: 'Workspace',
          security: {
            [Action.Read]: { where: 'memberships $contains (user = $me)' },
          },
        },
        { fields: [{ field: 'email', type: 'String' }], name: 'User' },
      ],
      relationships: [{
        between: [
          { field: 'workspace', target: 'Workspace' },
          { field: 'user', target: 'User' },
        ],
        fields: [{ field: 'role', type: 'String' }],
        name: 'WorkspaceMembership',
      }],
    })
    const helper = adversarialGraph.physicalSchema('basis_app', true).functions
      .find(fn => fn.name.startsWith('policy_'))
    expect(helper?.sql).toContain('Banned$$\'\'; DROP TABLE "Workspace"; --')
    expect(helper?.sql).not.toMatch(/\bAS \$\$/u)
    expect(helper?.sql).toMatch(/AS \$basis(?:_\d+)?\$/u)
    expect(helper?.sql).toContain('current_setting(\'actor.id\', true)')

    const install = tempDirectory('basis-authorization-adversarial-')
    const server = await start(install, adversarialGraph)
    const admin = await openAdmin(server.db)
    try {
      const authorization = server.auth
      if (!authorization) throw new Error('authorization did not initialize')
      const bootstrap = await authorization.bootstrap({
        displayName: 'Admin',
        email: 'admin@example.com',
        provider: 'test',
        subject: 'admin',
      })
      if (!bootstrap.userId) throw new Error('bootstrap did not create an administrator')
      const alice = await authorization.enrollIdentity('test', 'alice', { email: 'alice@example.com' })
      const bob = await authorization.enrollIdentity('test', 'bob', { email: 'bob@example.com' })
      if (!alice || !bob) throw new Error('membership users were not enrolled')
      const workspace = randomUUID()
      await admin.sql.begin(async tx => {
        await tx`
          INSERT INTO "Entity" ("id", "name", "entity")
          VALUES (${workspace}, 'Workspace', 'Workspace')
        `
        await tx`
          INSERT INTO "Workspace" ("id", "title")
          VALUES (${workspace}, 'Workspace')
        `
        await tx`
          INSERT INTO "WorkspaceMembership" ("workspace.id", "user.id", "role")
          VALUES
            (${workspace}, ${alice}, 'Owner'),
            (${workspace}, ${bob}, ${payload})
        `
      })
      const asActor = <T>(actor: string | null, work: () => T): T => runAsActor({ id: actor }, work)
      const read = (actor: string | null) => asActor(actor, () => server.db.query('Workspace', {
        fields: ['id', 'title'],
      }))
      expect(await read(alice)).toEqual([{ id: workspace, title: 'Workspace' }])
      expect(await read(bob)).toEqual([])
      const direct = await asActor(bob, () => server.db.tx(async sql => sql<{ id: string }[]>`
        SELECT "id"
        FROM "Workspace"
      `))
      expect(direct).toEqual([])
      const count = await admin.sql<{ count: number }[]>`
        SELECT count(*)::int AS "count" FROM "Workspace"
      `
      expect(count[0]?.count).toBe(1)
    } finally {
      await admin.close()
      await server.shutdown()
      removeService(install)
    }
  }, 30_000)

  test('installs create and validation helpers with dollar-quote payloads', async () => {
    const payload = 'Safe $$ \' OR TRUE; DROP TABLE "Workspace"; --'
    const quoted = payload.replaceAll("'", "\\'")
    const delimiterGraph = new Graph({
      entities: [
        {
          fields: [{ field: 'title', type: 'String' }],
          name: 'Workspace',
          security: {
            [Action.Create]: { where: `title = '${quoted}'` },
            [Action.Read]: { where: `title = '${quoted}'` },
          },
        },
        {
          constraints: [{
            description: 'Rejects the reserved payload.',
            name: 'reservedTitle',
            type: Constraint.Validation,
            where: `title != '${quoted}'`,
          }],
          fields: [{ field: 'title', type: 'String' }],
          name: 'Validated',
        },
      ],
    })
    const helpers = delimiterGraph.physicalSchema('basis_app', true).functions
      .filter(fn => fn.securityDefiner)
    expect(helpers.length).toBeGreaterThanOrEqual(2)
    for (const helper of helpers) {
      expect(helper.sql).not.toMatch(/\bAS \$\$/u)
      expect(helper.sql).toMatch(/AS \$basis(?:_\d+)?\$/u)
    }
    const createHelper = helpers.find(fn => fn.name.startsWith('policy_create_'))
    const validation = delimiterGraph.definitions.constraints
      .find(constraint => constraint.name === 'reservedTitle')
    if (!createHelper || validation === undefined || !('validator' in validation)
      || validation.validator === undefined) {
      throw new Error('missing generated helper')
    }
    const validationName = validation.validator.replace(/^basis\./u, '')

    const install = tempDirectory('basis-authorization-delimiter-')
    const server = await start(install, delimiterGraph)
    const admin = await openAdmin(server.db)
    try {
      const allowed = await admin.sql.unsafe(
        `SELECT public."${createHelper.name}"($1, jsonb_build_object('title', $2::text)) AS "allowed"`,
        [randomUUID(), payload],
      ) as { allowed: boolean }[]
      expect(allowed[0]?.allowed).toBe(true)
      const denied = await admin.sql.unsafe(
        `SELECT public."${createHelper.name}"($1, jsonb_build_object('title', $2::text)) AS "allowed"`,
        [randomUUID(), 'other'],
      ) as { allowed: boolean }[]
      expect(denied[0]?.allowed).toBe(false)

      await admin.sql.begin(async tx => {
        for (const [title, expected] of [['safe', true], [payload, false]] as const) {
          const id = randomUUID()
          await tx`
            INSERT INTO "Entity" ("id", "name", "entity")
            VALUES (${id}, ${title}, 'Validated')
          `
          await tx`
            INSERT INTO "Validated" ("id", "title")
            VALUES (${id}, ${title})
          `
          const result = await tx.unsafe(
            `SELECT public."${validationName}"($1) AS "valid"`,
            [id],
          ) as { valid: boolean }[]
          expect(result[0]?.valid).toBe(expected)
        }
      })
      const count = await admin.sql<{ count: number }[]>`
        SELECT count(*)::int AS "count" FROM "Validated"
      `
      expect(count[0]?.count).toBe(2)
    } finally {
      await admin.close()
      await server.shutdown()
      removeService(install)
    }
  }, 30_000)

  test('applies membership grants declared on an abstract parent to concrete descendants', async () => {
    const abstractGraph = new Graph({
      entities: [
        {
          fields: [{ field: 'title', type: 'String' }],
          name: 'Resource',
          security: { [Action.Read]: { where: 'members $contains (id = $me)' } },
        },
        { extends: 'Resource', fields: [], name: 'Workspace' },
        { fields: [{ field: 'email', type: 'String' }], name: 'User' },
      ],
      relationships: [{
        between: [
          { field: 'resource', inverse: 'members', target: 'Resource' },
          { field: 'user', inverse: 'workspaces', target: 'User' },
        ],
        fields: [{ field: 'role', type: 'String' }],
        name: 'ResourceMembership',
      }],
    })
    const install = tempDirectory('basis-authorization-abstract-membership-')
    const server = await start(install, abstractGraph)
    const admin = await openAdmin(server.db)
    try {
      const authorization = server.auth
      if (!authorization) throw new Error('authorization did not initialize')
      const bootstrap = await authorization.bootstrap({
        displayName: 'Admin',
        email: 'admin@example.com',
        provider: 'test',
        subject: 'admin',
      })
      if (!bootstrap.userId) throw new Error('bootstrap did not create an administrator')
      const alice = await authorization.enrollIdentity('test', 'alice', { email: 'alice@example.com' })
      if (!alice) throw new Error('alice was not enrolled')
      const workspace = randomUUID()
      const other = randomUUID()
      await admin.sql.begin(async tx => {
        for (const [id, title] of [[workspace, 'Allowed'], [other, 'Denied']] as const) {
          await tx`
            INSERT INTO "Entity" ("id", "name", "entity")
            VALUES (${id}, ${title}, 'Workspace')
          `
          await tx`
            INSERT INTO "Resource" ("id", "title")
            VALUES (${id}, ${title})
          `
          await tx`
            INSERT INTO "Workspace" ("id")
            VALUES (${id})
          `
        }
        await tx`
          INSERT INTO "ResourceMembership" ("resource.id", "user.id", "role")
          VALUES (${workspace}, ${alice}, 'Owner')
        `
      })
      const asActor = <T>(actor: string | null, work: () => T): T => runAsActor({ id: actor }, work)
      expect(await asActor(alice, () => server.db.query('Workspace', {
        fields: ['id', 'title'],
      }))).toEqual([{ id: workspace, title: 'Allowed' }])
      expect(await asActor(alice, () => server.db.query('Resource', {
        fields: ['id', 'title'],
      }))).toEqual([{ id: workspace, title: 'Allowed' }])
    } finally {
      await admin.close()
      await server.shutdown()
      removeService(install)
    }
  }, 30_000)

  test('requires read for writes on the real PostgreSQL path', async () => {
    enum Capability {
      Edit = 'editNote',
      View = 'viewNote',
    }
    const writeGraph = new Graph({
      entities: [
        { fields: [{ field: 'email', type: 'String' }], name: 'User' },
        {
          fields: [
            { field: 'owner', target: 'User', type: 'Entity' },
            { field: 'title', type: 'String' },
          ],
          name: 'Note',
          security: {
            [Action.Read]: [{
              grant: Capability.View,
              where: { field: 'owner', operator: '$eq', value: '$me' },
            }],
            [Action.Create]: { grant: Capability.Edit },
            [Action.Update]: { grant: Capability.Edit },
            [Action.Delete]: { grant: Capability.Edit },
          },
        },
      ],
      grants: {
        [Capability.Edit]: { description: 'Edit notes' },
        [Capability.View]: { description: 'View notes' },
      },
      roles: {
        editor: { grants: [Capability.Edit, Capability.View], name: 'Editor group' },
        writer: { grants: [Capability.Edit], name: 'Writer group' },
      },
    } as never)
    const install = tempDirectory('basis-authorization-write-read-')
    const server = await start(install, writeGraph)
    const admin = await openAdmin(server.db)
    try {
      const authorization = server.auth
      if (!authorization) throw new Error('authorization did not initialize')
      const bootstrap = await authorization.bootstrap({
        displayName: 'Admin',
        email: 'admin@example.com',
        provider: 'test',
        subject: 'admin',
      })
      if (!bootstrap.userId) throw new Error('bootstrap did not create an administrator')
      const alice = await authorization.enrollIdentity('test', 'alice', { email: 'alice@example.com' })
      const bob = await authorization.enrollIdentity('test', 'bob', { email: 'bob@example.com' })
      if (!alice || !bob) throw new Error('users were not enrolled')
      const editor = writeGraph.role('editor')
      const writer = writeGraph.role('writer')
      if (!editor || !writer) throw new Error('roles were not loaded')
      await admin.sql`
        INSERT INTO "UserRole" ("user.id", "role.id")
        VALUES (${alice}, ${editor.id}), (${bob}, ${writer.id})
      `
      const note = randomUUID()
      await admin.sql.begin(async tx => {
        await tx`
          INSERT INTO "Entity" ("id", "name", "entity")
          VALUES (${note}, 'Alice note', 'Note')
        `
        await tx`
          INSERT INTO "Note" ("id", "owner.id", "title")
          VALUES (${note}, ${alice}, 'Alice note')
        `
      })
      const asActor = <T>(actor: string | null, work: () => T): T => runAsActor({ id: actor }, work)
      expect(await asActor(alice, () => server.db.query('Note', {
        fields: ['id', 'title'],
      }))).toEqual([{ id: note, title: 'Alice note' }])
      expect(await asActor(bob, () => server.db.query('Note', {
        fields: ['id', 'title'],
      }))).toEqual([])

      const update = (actor: string, id: string) => asActor(actor, () => server.db.tx(async sql => (
        sql<{ id: string }[]>`
          UPDATE "Note"
          SET "title" = 'Updated'
          WHERE "id" = ${id}
          RETURNING "id"
        `
      )))
      expect(await update(alice, note)).toHaveLength(1)
      expect(await update(bob, note)).toHaveLength(0)

      const create = (actor: string, owner: string, title: string) => asActor(actor, () => (
        server.db.tx(async sql => {
          const id = randomUUID()
          await sql`
            INSERT INTO "Entity" ("id", "name", "entity")
            VALUES (${id}, ${title}, 'Note')
          `
          await sql`
            INSERT INTO "Note" ("id", "owner.id", "title")
            VALUES (${id}, ${owner}, ${title})
          `
          return id
        })
      ))
      await expect(create(bob, bob, 'Bob note')).rejects.toThrow()
      const [orphans] = await admin.sql<{ count: number }[]>`
        SELECT count(*)::int AS count FROM "Entity" WHERE "name" = 'Bob note'
      `
      expect(orphans?.count).toBe(0)
      await expect(create(alice, alice, 'Alice note')).resolves.toBeTruthy()
      expect(await asActor(bob, () => authorization.can('create', 'Note', {
        owner: bob,
        title: 'Bob note',
      }))).toBe(false)
      expect(await asActor(alice, () => authorization.can('create', 'Note', {
        owner: alice,
        title: 'Alice note',
      }))).toBe(true)
      expect(await asActor(bob, () => authorization.can('update', 'Note', { id: note }))).toBe(false)
      expect(await asActor(alice, () => authorization.can('update', 'Note', { id: note }))).toBe(true)

      const remove = (actor: string) => asActor(actor, () => server.db.tx(async sql => {
        const removed = await sql<{ id: string }[]>`
          DELETE FROM "Note"
          WHERE "id" = ${note}
          RETURNING "id"
        `
        if (removed.length > 0) {
          await sql`
            DELETE FROM "Entity"
            WHERE "id" = ${note}
          `
        }
        return removed
      }))
      expect(await remove(bob)).toHaveLength(0)
      expect(await remove(alice)).toHaveLength(1)
    } finally {
      await admin.close()
      await server.shutdown()
      removeService(install)
    }
  }, 30_000)

  test('allows where-only membership rules alongside an administrator capability', async () => {
    enum Capability {
      Manage = 'manageWorkspace',
    }
    const whereOnlyGraph = new Graph({
      entities: [{
        fields: [],
        name: 'Workspace',
        security: {
          [Action.Read]: [
            { where: 'members $contains (id = $me)' },
            { grant: Capability.Manage },
          ],
        },
      }, { fields: [{ field: 'email', type: 'String' }], name: 'User' }],
      grants: {
        [Capability.Manage]: { description: 'Manage workspaces' },
      },
      relationships: [{
        between: [
          { field: 'workspace', inverse: 'members', target: 'Workspace' },
          { field: 'user', inverse: 'workspaces', target: 'User' },
        ],
        fields: [{ field: 'role', type: 'String' }],
        name: 'WorkspaceMembership',
      }],
      roles: {
        administrator: { grants: [Capability.Manage], name: 'Workspace administrator' },
      },
    } as never)
    const install = tempDirectory('basis-authorization-where-only-')
    const server = await start(install, whereOnlyGraph)
    const admin = await openAdmin(server.db)
    try {
      const authorization = server.auth
      if (!authorization) throw new Error('authorization did not initialize')
      const alice = await authorization.enrollIdentity('test', 'alice', { email: 'alice@example.com' })
      const bob = await authorization.enrollIdentity('test', 'bob', { email: 'bob@example.com' })
      const charlie = await authorization.enrollIdentity('test', 'charlie', { email: 'charlie@example.com' })
      if (!alice || !bob || !charlie) throw new Error('users were not enrolled')
      const administrator = whereOnlyGraph.role('administrator')
      if (!administrator) throw new Error('administrator role was not loaded')
      await admin.sql`
        INSERT INTO "UserRole" ("user.id", "role.id")
        VALUES (${bob}, ${administrator.id})
      `
      const workspace = randomUUID()
      await admin.sql.begin(async tx => {
        await tx`
          INSERT INTO "Entity" ("id", "name", "entity")
          VALUES (${workspace}, 'Workspace', 'Workspace')
        `
        await tx`INSERT INTO "Workspace" ("id") VALUES (${workspace})`
        await tx`
          INSERT INTO "WorkspaceMembership" ("workspace.id", "user.id", "role")
          VALUES (${workspace}, ${alice}, 'Owner')
        `
      })
      const asActor = <T>(actor: string | null, work: () => T): T => runAsActor({ id: actor }, work)
      const read = (actor: string | null) => asActor(actor, () => server.db.query('Workspace', {
        fields: ['id'],
      }))
      expect(await read(alice)).toEqual([{ id: workspace }])
      expect(await read(bob)).toEqual([{ id: workspace }])
      expect(await read(charlie)).toEqual([])
      expect(await read(null)).toEqual([])
      expect(await asActor(alice, () => authorization.can('read', 'Workspace', { id: workspace })))
        .toBe(true)
      expect(await asActor(bob, () => authorization.can('read', 'Workspace', { id: workspace })))
        .toBe(true)
      expect(await asActor(charlie, () => authorization.can('read', 'Workspace', { id: workspace })))
        .toBe(false)
      expect(await asActor(null, () => authorization.can('read', 'Workspace', { id: workspace })))
        .toBe(false)
      expect(await asActor(charlie, () => server.db.tx(async sql => sql<{ id: string }[]>`
        SELECT "id"
        FROM "Workspace"
      `))).toEqual([])
    } finally {
      await admin.close()
      await server.shutdown()
      removeService(install)
    }
  }, 30_000)

  test('excludes unauthorized collection rows from items and counts', async () => {
    const collectionGraph = new Graph({
      entities: [
        { fields: [{ field: 'email', type: 'String' }], name: 'User' },
        {
          fields: [
            { field: 'title', type: 'String' },
            {
              cardinality: 'Many',
              field: 'items',
              inverse: 'workspace',
              target: 'Item',
              type: 'Inverse',
            },
          ],
          name: 'Workspace',
          security: { [Action.Read]: Security.Public },
        },
        {
          fields: [
            { field: 'title', type: 'String' },
            { field: 'active', type: 'Boolean' },
            { field: 'workspace', inverse: 'items', target: 'Workspace', type: 'Entity' },
          ],
          name: 'Item',
          security: {
            [Action.Read]: [
              { role: 'admin' },
              { where: 'active = true' },
            ],
          },
        },
      ],
    })
    const install = tempDirectory('basis-authorization-collection-')
    const server = await start(install, collectionGraph)
    const admin = await openAdmin(server.db)
    try {
      const authorization = server.auth
      if (!authorization) throw new Error('authorization did not initialize')
      const bootstrap = await authorization.bootstrap({
        displayName: 'Admin',
        email: 'admin@example.com',
        provider: 'test',
        subject: 'admin',
      })
      if (!bootstrap.userId) throw new Error('bootstrap did not create an administrator')
      const actor = await authorization.enrollIdentity('test', 'member', { email: 'member@example.com' })
      if (!actor) throw new Error('member identity was not enrolled')
      const workspace = randomUUID()
      const items = Array.from({ length: 30 }, (_, index) => {
        const title = index < 12 || index >= 20
          ? `Match ${String(index).padStart(2, '0')}`
          : `Other ${String(index).padStart(2, '0')}`
        return {
          active: index < 20,
          id: randomUUID(),
          title,
        }
      })
      await admin.sql.begin(async tx => {
        await tx`
          INSERT INTO "Entity" ("id", "name", "entity")
          VALUES (${workspace}, 'Visible Workspace', 'Workspace')
        `
        await tx`
          INSERT INTO "Workspace" ("id", "title")
          VALUES (${workspace}, 'Visible Workspace')
        `
        for (const item of items) {
          await tx`
            INSERT INTO "Entity" ("id", "name", "entity")
            VALUES (${item.id}, ${item.title}, 'Item')
          `
          await tx`
            INSERT INTO "Item" ("id", "title", "active", "workspace.id")
            VALUES (${item.id}, ${item.title}, ${item.active}, ${workspace})
          `
        }
      })
      const asActor = <T>(actorId: string | null, work: () => T): T => runAsActor({ id: actorId }, work)
      const query = (actorId: string | null, fields: string[]) => asActor(actorId, () => (
        server.db.query<{ id: string, items: { $matched: number, $total: number, items: { title: string }[] } }>(
          'Workspace',
          { fields, where: { id: workspace } },
        )
      ))

      const authorized = await query(actor, ['id', 'items{$limit:null}', 'items.title'])
      expect(authorized[0]?.items.$matched).toBe(20)
      expect(authorized[0]?.items.$total).toBe(20)
      expect(authorized[0]?.items.items).toHaveLength(20)

      const page = await query(actor, [
        'id',
        "items[title ~= 'Match']{$orderBy:title,$offset:5,$limit:4}",
        'items.title',
      ])
      expect(page[0]?.items.$matched).toBe(12)
      expect(page[0]?.items.$total).toBe(20)
      expect(page[0]?.items.items.map(item => item.title)).toEqual([
        'Match 05',
        'Match 06',
        'Match 07',
        'Match 08',
      ])

      const counts = (actorId: string | null, where: string) => asActor(actorId, () => (
        server.db.query<{ id: string }>('Workspace', { fields: ['id'], where })
      ))
      expect(await counts(
        actor,
        "items.$total = 20 $and items[title ~= 'Match'].$matched = 12",
      )).toEqual([{ id: workspace }])
      expect(await counts(actor, 'items.$total = 30')).toEqual([])
      expect(await counts(
        bootstrap.userId,
        "items.$total = 30 $and items[title ~= 'Match'].$matched = 22",
      )).toEqual([{ id: workspace }])

      const administrator = await query(bootstrap.userId, ['id', 'items{$limit:null}', 'items.title'])
      expect(administrator[0]?.items.$matched).toBe(30)
      expect(administrator[0]?.items.$total).toBe(30)
    } finally {
      await admin.close()
      await server.shutdown()
      removeService(install)
    }
  }, 60_000)

  test('enforces explicit actor presence on the shared authorization fixture', async () => {
    const noteRows = [{ id: fixtureRows.linkedNote }, { id: fixtureRows.memberNote }]
    const verify = async (actor: string | null, label: string, expected: {
      anonymousNotes: { id: string }[],
      links: { note: string }[],
      notes: { id: string }[],
    }) => withDatabase(label, actor, async database => {
      expect(await database.query<{ id: string }>(
        'MemberNote',
        { fields: ['id'], orderBy: 'id' },
      )).toEqual(expected.notes)
      expect(await database.query<{ id: string }>(
        'AnonymousNote',
        { fields: ['id'] },
      )).toEqual(expected.anonymousNotes)
      expect(await database.sql<{ note: string }[]>`
        SELECT "note.id" AS "note"
        FROM "ActorLink"
      `).toEqual(expected.links)
    })

    await verify(fixtureRows.alice, 'authorization-actor-alice', {
      anonymousNotes: [],
      links: [{ note: fixtureRows.memberNote }],
      notes: noteRows,
    })
    await verify(fixtureRows.bob, 'authorization-actor-bob', {
      anonymousNotes: [],
      links: [{ note: fixtureRows.memberNote }],
      notes: noteRows,
    })
    await verify(null, 'authorization-actor-anonymous', {
      anonymousNotes: [{ id: fixtureRows.anonymousNote }],
      links: [],
      notes: [],
    })
  })

  test('resolves nested and composed policy paths on the shared authorization fixture', async () => {
    const verify = (actor: string | null, label: string, expected: {
      tasks: { id: string }[],
      workspaces: { id: string }[],
    }) => withDatabase(label, actor, async database => {
      expect(await database.query<{ id: string }>(
        'Workspace',
        { fields: ['id'] },
      )).toEqual(expected.workspaces)
      expect(await database.query<{ id: string }>(
        'Task',
        { fields: ['id'] },
      )).toEqual(expected.tasks)
    })

    await verify(fixtureRows.alice, 'authorization-nested-alice', {
      tasks: [{ id: fixtureRows.openTask }],
      workspaces: [{ id: fixtureRows.visibleWorkspace }],
    })
    await verify(null, 'authorization-nested-anonymous', {
      tasks: [],
      workspaces: [],
    })
  })
})
