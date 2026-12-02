/* eslint-disable @stylistic/max-len -- dprint cannot break this trigger statement. */
import type { Database, OwnerDatabase } from 'basis/server'
import { Action, Graph, Security } from 'basis/server'
import type { WithDatabaseOptions } from 'basis/testing'
import { withDatabase } from 'basis/testing'
import { describe, expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { fixtureRows, useDatabaseFixture, withDatabase as withInternalDatabase } from '../testing/DatabaseFixture'
import { withLifecycleDatabase } from '../testing/DatabaseLifecycle'
import { runAsActor } from './ActorContext'
import { installBasis } from './Schema'

const owner = '00000000-0000-4000-8000-000000000201'
const viewer = '00000000-0000-4000-8000-000000000202'
const workspace = '00000000-0000-4000-8000-000000000203'
const publicActor = fixtureRows.alice

const graph = new Graph({
  entities: [
    { fields: [], name: 'Workspace' },
    {
      fields: [{ field: 'workspace', nullable: false, target: 'Workspace', type: 'Entity' }],
      name: 'Resource',
      security: {
        create: { where: 'workspace.members $contains (id = $me and workspaceMembership.role = "owner")' },
        read: { where: 'workspace.members $contains (id = $me and workspaceMembership.role = "owner")' },
      },
    },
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

const ownerProofGraph = new Graph({
  entities: [{
    fields: [],
    name: 'OwnerProof',
    security: {
      [Action.Create]: { role: 'admin' },
      [Action.Read]: Security.Public,
      [Action.Update]: { role: 'admin' },
    },
  }],
})

const ownerProofOptions = {
  graph: ownerProofGraph,
  setup: async database => {
    await database.sql`
      INSERT INTO "Entity" ("id", "name", "entity")
      VALUES (${publicActor}, 'Public actor', 'User')
      ON CONFLICT DO NOTHING
    `
    await database.sql`
      INSERT INTO "User" ("id")
      VALUES (${publicActor})
      ON CONFLICT DO NOTHING
    `
  },
}

const options = {
  graph,
  setup: async database => {
    await database.sql`
      INSERT INTO "Entity" ("id", "name", "entity")
      VALUES
        (${owner}, 'Owner', 'User'),
        (${viewer}, 'Viewer', 'User'),
        (${workspace}, 'Workspace', 'Workspace')
    `
    await database.sql`
      INSERT INTO "User" ("id")
      VALUES (${owner}), (${viewer})
    `
    await database.sql`
      INSERT INTO "Workspace" ("id")
      VALUES (${workspace})
    `
    await database.sql`
      INSERT INTO "WorkspaceMembership" ("workspace.id", "user.id", "role")
      VALUES
        (${workspace}, ${owner}, 'owner'),
        (${workspace}, ${viewer}, 'viewer')
    `
  },
}

/**
 * Invoke transaction work only when the transaction boundary resolves the result.
 * @param work - Transaction-bound work.
 * @returns A lazy thenable for the transaction result.
 */
function resolvedByBoundary(work: () => Promise<unknown>): PromiseLike<unknown> {
  return {
    then: (onfulfilled, onrejected) => work().then(onfulfilled, onrejected),
  }
}

/**
 * Accept a fixture context where the canonical database transaction is required.
 * @param database - Public fixture context.
 * @returns The same context with its canonical transaction capability.
 */
function canonicalTransaction(database: Pick<Database, 'tx'>): Pick<Database, 'tx'> {
  return database
}

test('custom Graph fixtures install app-role RLS and select an actor', async () => {
  await withDatabase('custom-graph-owner', owner, async database => {
    expect(await database.create('Resource', { name: 'Owner resource', workspace }))
      .toMatchObject({ name: 'Owner resource' })
  }, options)

  await expect(withDatabase('custom-graph-viewer', viewer, async database => {
    await database.create('Resource', { name: 'Viewer resource', workspace })
  }, options)).rejects.toThrow(/row-level security|authorization/i)
})

test('asOwner swaps role and commits inside the fixture transaction', async () => {
  await withInternalDatabase('custom-graph-owner-api', owner, async database => {
    const appRole = await database.sql<{ role: string }[]>`
      SELECT current_role AS role
    `
    expect(appRole[0]?.role).toBe('basis_app')

    await database.asOwner(async ownerDatabase => {
      const ownerRole = await ownerDatabase.sql<{ role: string }[]>`SELECT current_role AS role`
      expect(ownerRole[0]?.role).not.toBe('basis_app')

      await ownerDatabase.sql`CREATE TABLE "OwnerApiProof" ("id" uuid PRIMARY KEY)`
      await ownerDatabase.tx(async sql => {
        await sql`
          INSERT INTO "OwnerApiProof" ("id")
          VALUES (gen_random_uuid())
        `
      })
      const [committed] = await ownerDatabase.sql<{ count: number }[]>`
        SELECT count(*)::int AS count FROM "OwnerApiProof"
      `
      expect(committed?.count).toBe(1)
      await ownerDatabase.sql`DROP TABLE "OwnerApiProof"`
    })

    const restored = await database.sql<{ role: string }[]>`
      SELECT current_role AS role
    `
    expect(restored[0]?.role).toBe('basis_app')
  }, options)
})

test('resolves pooled fixture transaction results before validation', async () => {
  await withDatabase('pooled-result-install', async () => undefined)
  const fixture = await useDatabaseFixture('pooled-result-lifecycle')
  const actor = { id: fixtureRows.alice }
  const searchPath = `set local search_path to "${fixture.fixtureSchema}", public, basis, pg_temp`
  const result = await runAsActor(actor, () => fixture.database.tx(async sql => {
    await sql.unsafe(searchPath).simple()
    return [
      sql<{ value: number }[]>`
        SELECT 1 AS value
      `,
      sql<{ value: number }[]>`
        SELECT 2 AS value
      `,
    ]
  }))
  expect(result).toEqual([[{ value: 1 }], [{ value: 2 }]])

  await expect(runAsActor(actor, () => fixture.database.tx(async sql => {
    await sql.unsafe(searchPath).simple()
    return [
      resolvedByBoundary(async () => {
        await sql.edit('GuardedWorkspace', { id: fixtureRows.guardedWorkspace }, { flag: false })
      }),
    ]
  }))).rejects.toThrow('guardedFlag')
})

test('settles every deferred owner result before rolling back its savepoint', async () => {
  const label = `owner-deferred-${randomUUID()}`
  await withInternalDatabase('owner-deferred-result', async database => {
    let release!: () => void
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    let siblingSettled!: () => void
    const siblingDone = new Promise<void>(resolve => {
      siblingSettled = resolve
    })
    const timer = setTimeout(release, 50)
    const failure = await database.tx(async sql => {
      await sql.create('Owner', { label: `${label}-before`, name: `${label}-before` })
      return [
        resolvedByBoundary(async () => {
          await sql.create('Owner', { label: `${label}-rejecting`, name: `${label}-rejecting` })
          throw new Error('deferred owner failure')
        }),
        resolvedByBoundary(async () => {
          await gate
          try {
            await sql.create('Owner', { label, name: label })
          } finally {
            siblingSettled()
          }
        }),
      ]
    }).catch((error: unknown) => error)
    try {
      await siblingDone
    } finally {
      clearTimeout(timer)
    }

    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).toBe('deferred owner failure')
    expect(await database.query('Owner', { fields: ['id'], where: { label: `${label}-before` } }))
      .toEqual([])
    expect(await database.query('Owner', { fields: ['id'], where: { label: `${label}-rejecting` } }))
      .toEqual([])
    expect(await database.query('Owner', { fields: ['id'], where: { label } })).toEqual([])
    expect(await database.query('Owner', { fields: ['id'], where: { label: `${label}-after` } }))
      .toEqual([])
  })
})

describe('Public database fixture isolation', () => {
  test('does not expose committed-write or owner-proof options to consumers', () => {
    const accept = (candidate: WithDatabaseOptions): WithDatabaseOptions => candidate
    expect(accept({ graph })).toBeDefined()
    // @ts-expect-error commit is an internal proof option.
    accept({ commit: true })
    // @ts-expect-error owner is an internal proof option.
    accept({ owner: true })
    // @ts-expect-error fresh is an internal proof option.
    accept({ fresh: true })
    // @ts-expect-error entities is an internal proof option.
    accept({ entities: {} })
  })

  test('runs both public overloads as the restricted application role', async () => {
    await withDatabase('public-overload-callback', async database => {
      const [role] = await database.sql<{ role: string }[]>`
        SELECT current_role AS role
      `
      expect(role?.role).toBe('basis_app')
    })
    await withDatabase('public-overload-actor', null, async database => {
      const [role] = await database.sql<{ role: string }[]>`
        SELECT current_role AS role
      `
      expect(role?.role).toBe('basis_app')
    })
  })

  test('resolves returned SQL promises with Bun callback-result semantics', async () => {
    await withDatabase('public-array-result', async database => {
      const result = await canonicalTransaction(database).tx(async sql => [
        sql<{ value: number }[]>`
          SELECT 1 AS value
        `,
        sql<{ value: number }[]>`
          SELECT 2 AS value
        `,
      ])
      expect(result).toEqual([[{ value: 1 }], [{ value: 2 }]])
    })
  })

  test('resolves deferred Graph writes before transaction-final validation', async () => {
    const id = fixtureRows.guardedWorkspace
    await withDatabase('public-deferred-validation', fixtureRows.alice, async database => {
      await expect(database.tx(async sql => [
        resolvedByBoundary(async () => {
          await sql.edit('GuardedWorkspace', { id }, { flag: false })
        }),
      ])).rejects.toThrow('guardedFlag')
      expect(await database.query('GuardedWorkspace', {
        fields: ['id', 'flag'],
        where: { id },
      })).toEqual([{ flag: true, id }])
    })
  })

  test('resolves deferred owner writes before fixture savepoint release', async () => {
    const id = fixtureRows.guardedWorkspace
    await withDatabase('public-owner-deferred-validation', fixtureRows.alice, async database => {
      await expect(database.asOwner(ownerDatabase => ownerDatabase.tx(async sql => [
        resolvedByBoundary(async () => {
          await sql.edit('GuardedWorkspace', { id }, { flag: false })
        }),
      ]))).rejects.toThrow('guardedFlag')
      expect(await database.query('GuardedWorkspace', {
        fields: ['id', 'flag'],
        where: { id },
      })).toEqual([{ flag: true, id }])
    })
  })

  test('rolls back writes from the callback-only overload', async () => {
    const label = `public-inline-rollback-${randomUUID()}`
    await withDatabase('public-inline-rollback-write', async database => {
      await database.create('Owner', { label, name: label })
      expect(await database.query('Owner', { fields: ['id'], where: { label } }))
        .toHaveLength(1)
    })
    await withDatabase('public-inline-rollback-read', null, async database => {
      expect(await database.query('Owner', { fields: ['id'], where: { label } }))
        .toHaveLength(0)
    })
  })

  test('owner work commits within the fixture boundary and restores restricted access', async () => {
    const id = randomUUID()
    await withDatabase('public-owner-context', publicActor, async database => {
      expect(typeof database.asOwner).toBe('function')
      await expect(database.create('OwnerProof', { id, name: 'ordinary' }))
        .rejects.toThrow(/authoriz|row-level security/i)

      await database.asOwner(async ownerDatabase => {
        await ownerDatabase.tx(async sql => {
          const [actor] = await sql<{ actor: string }[]>`
            SELECT current_setting('actor.id', TRUE) AS actor
          `
          expect(actor?.actor).toBe(publicActor)
          await sql.create('OwnerProof', { id, name: 'owner' })
        })
      })

      expect(await database.query('OwnerProof', {
        fields: ['id', 'name'],
        where: { id },
      })).toEqual([{ id, name: 'owner' }])

      const rolledBackId = randomUUID()
      await expect(database.asOwner(ownerDatabase => ownerDatabase.tx(async sql => {
        await sql.create('OwnerProof', { id: rolledBackId, name: 'rolled back' })
        throw new Error('rollback proof')
      }))).rejects.toThrow('rollback proof')
      expect(await database.query('OwnerProof', {
        fields: ['id'],
        where: { id: rolledBackId },
      })).toEqual([])

      const [role] = await database.sql<{ role: string }[]>`
        SELECT current_role AS role
      `
      expect(role?.role).toBe('basis_app')
    }, ownerProofOptions)
  })

  test('owner elevation guards ordinary access and restores after failure', async () => {
    await withDatabase('public-owner-guard', publicActor, async database => {
      const cachedSql = database.sql
      let escaped: OwnerDatabase | undefined
      let escapedSql: OwnerDatabase['sql'] | undefined
      await database.asOwner(async ownerDatabase => {
        escaped = ownerDatabase
        escapedSql = ownerDatabase.sql
        expect(() => database.sql`
          SELECT 1
        `).toThrow(/Ordinary database access/u)
        expect(() => cachedSql`SELECT 1`).toThrow(/Ordinary database access/u)
        expect(() => database.query('OwnerProof', { fields: ['id'] }))
          .toThrow(/Ordinary database access/u)
        expect(() => database.create('OwnerProof', { id: randomUUID(), name: 'ordinary' }))
          .toThrow(/Ordinary database access/u)
        await expect(database.asOwner(async () => undefined))
          .rejects.toThrow(/Nested fixture owner elevation/u)
      })

      expect(() => escaped?.query('OwnerProof', { fields: ['id'] }))
        .toThrow(/no longer active/u)
      await database.asOwner(async ownerDatabase => {
        expect(ownerDatabase).not.toBe(escaped)
        expect(() => escaped?.query('OwnerProof', { fields: ['id'] }))
          .toThrow(/no longer active/u)
        expect(() => escapedSql`SELECT 1`).toThrow(/no longer active/u)
      })
      await expect(database.asOwner(ownerDatabase => (
        ownerDatabase.sql`SELECT * FROM "MissingOwnerProof"`
      ))).rejects.toThrow()

      const [role] = await database.sql<{ role: string }[]>`
        SELECT current_role AS role
      `
      expect(role?.role).toBe('basis_app')
      expect(await database.query('OwnerProof', {
        fields: ['id'],
        where: { id: randomUUID() },
      })).toEqual([])
    }, ownerProofOptions)
  })

  test('owner writes remain inside the consumer test boundary', async () => {
    const id = randomUUID()
    await withDatabase('public-owner-isolation-write', publicActor, async database => {
      await database.asOwner(ownerDatabase => ownerDatabase.tx(
        sql => sql.create('OwnerProof', { id, name: 'isolated' }),
      ))
      expect(await database.query('OwnerProof', {
        fields: ['id'],
        where: { id },
      })).toEqual([{ id }])
    }, ownerProofOptions)

    await withDatabase('public-owner-isolation-read', publicActor, async database => {
      expect(await database.query('OwnerProof', {
        fields: ['id'],
        where: { id },
      })).toEqual([])
    }, ownerProofOptions)
  })

  test('rolls back owner setup before the next consumer test', async () => {
    const label = `public-owner-setup-${randomUUID()}`
    await withDatabase('public-owner-setup-write', null, async database => {
      expect(await database.query('Owner', { fields: ['id'], where: { label } }))
        .toHaveLength(1)
    }, {
      setup: async ownerDatabase => {
        await ownerDatabase.create('Owner', { label, name: label })
      },
    })
    await withDatabase('public-owner-setup-read', null, async database => {
      expect(await database.query('Owner', { fields: ['id'], where: { label } }))
        .toHaveLength(0)
    })
  })

  test('always rolls back a consumer withDatabase transaction', async () => {
    const title = `public-rollback-${randomUUID()}`
    await withDatabase('public-rollback-write', null, async database => {
      await database.create('Owner', { label: title, name: title })
      expect(await database.query('Owner', { fields: ['id'], where: { label: title } }))
        .toHaveLength(1)
    })
    await withDatabase('public-rollback-read', null, async database => {
      expect(await database.query('Owner', { fields: ['id'], where: { label: title } }))
        .toHaveLength(0)
    })

    const forcedTitle = `${title}-forced`
    await withDatabase('public-rollback-forced-write', null, async database => {
      await database.create('Owner', { label: forcedTitle, name: forcedTitle })
    }, { commit: true } as never)
    await withDatabase('public-rollback-forced-read', null, async database => {
      expect(await database.query('Owner', { fields: ['id'], where: { label: forcedTitle } }))
        .toHaveLength(0)
    })
  })
})

describe('Basis substrate installation', () => {
  test('preserves unrelated application-owned triggers', async () => {
    await withLifecycleDatabase('substrate-preserve-trigger', async database => {
      await database.sql`
        CREATE TABLE "Invoice" (
          "id" TEXT PRIMARY KEY,
          "status" TEXT
        )
      `
      await database.sql.unsafe(`
        CREATE FUNCTION "resolve_invoice_status"() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          NEW."status" := 'resolved';
          RETURN NEW;
        END $$;
      `).simple()
      await database.sql`
        CREATE TRIGGER "resolve_invoice_status" BEFORE INSERT ON "Invoice" FOR EACH ROW EXECUTE FUNCTION "resolve_invoice_status"()
      `
      await installBasis(database.sql)
      await database.sql`
        INSERT INTO "Invoice" ("id")
        VALUES ('invoice-1')
      `
      expect(await database.sql<{ status: string }[]>`
        SELECT "status"
        FROM "Invoice"
      `)
        .toEqual([{ status: 'resolved' }])
      expect(await database.sql<{ present: boolean }[]>`
        SELECT EXISTS (
          SELECT 1
          FROM pg_trigger "trigger"
          JOIN pg_class relation ON relation.oid = trigger.tgrelid
          JOIN pg_namespace namespace ON namespace.oid = relation.relnamespace
          WHERE namespace.nspname = current_schema()
            AND relation.relname = 'Invoice'
            AND trigger.tgname = 'resolve_invoice_status'
        ) AS present
      `).toEqual([{ present: true }])
    })
  })

  test('removes only explicitly identified legacy Basis identity objects', async () => {
    await withLifecycleDatabase('substrate-remove-legacy', async database => {
      await database.sql`
        CREATE TABLE "Invoice" (
          "id" TEXT PRIMARY KEY,
          "status" TEXT
        )
      `
      await database.sql.unsafe(`
        CREATE FUNCTION "resolve_invoice_status"() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          NEW."status" := 'resolved';
          RETURN NEW;
        END $$;
      `).simple()
      await database.sql`
        CREATE TRIGGER "resolve_invoice_status" BEFORE INSERT ON "Invoice" FOR EACH ROW EXECUTE FUNCTION "resolve_invoice_status"()
      `
      await database.sql.unsafe(`
        CREATE OR REPLACE FUNCTION basis.enroll_identity(
          provider_name text,
          provider_subject text,
          display_name text,
          email_address text
        ) RETURNS text LANGUAGE sql AS $$ SELECT NULL::text $$;
      `).simple()
      await database.sql.unsafe(`
        CREATE OR REPLACE FUNCTION basis.resolve_identity(candidate text)
        RETURNS text LANGUAGE sql AS $$ SELECT NULL::text $$;
      `).simple()
      await database.sql.unsafe(`
        CREATE OR REPLACE FUNCTION basis.has_role(role_id text)
        RETURNS boolean LANGUAGE sql AS $$ SELECT FALSE $$;
      `).simple()
      await installBasis(database.sql)
      expect(await database.sql<{
        enroll: boolean,
        resolve: boolean,
        role: boolean,
        triggerFunction: boolean,
      }[]>`
        SELECT
          TO_REGPROCEDURE('basis.enroll_identity(text,text,text,text)') IS NULL AS "enroll",
          TO_REGPROCEDURE('basis.resolve_identity(text)') IS NULL AS "resolve",
          TO_REGPROCEDURE('basis.has_role(text)') IS NULL AS "role",
          TO_REGPROCEDURE('resolve_invoice_status()') IS NOT NULL AS "triggerFunction"
      `).toEqual([{ enroll: true, resolve: true, role: true, triggerFunction: true }])
      expect(await database.sql<{ present: boolean }[]>`
        SELECT EXISTS (
          SELECT 1
          FROM pg_trigger "trigger"
          JOIN pg_class relation ON relation.oid = trigger.tgrelid
          JOIN pg_namespace namespace ON namespace.oid = relation.relnamespace
          WHERE namespace.nspname = current_schema()
            AND relation.relname = 'Invoice'
            AND trigger.tgname = 'resolve_invoice_status'
        ) AS present
      `).toEqual([{ present: true }])
      await database.sql`
        INSERT INTO "Invoice" ("id")
        VALUES ('invoice-2')
      `
      expect(await database.sql<{ status: string }[]>`
        SELECT "status"
        FROM "Invoice"
      `)
        .toEqual([{ status: 'resolved' }])
    })
  })
})
