/* eslint-disable @stylistic/max-len -- dprint cannot break this trigger statement. */
import type { Database, DatabaseTransaction, OwnerDatabase } from 'basis/server'
import { Action, Graph, Security } from 'basis/server'
import type { WithDatabaseOptions } from 'basis/testing'
import { withDatabase } from 'basis/testing'
import { describe, expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { fixtureRows, withDatabase as withInternalDatabase } from '../testing/DatabaseFixture'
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

  test('satisfies the database transaction contract and preserves array results', async () => {
    const run = async (database: Pick<Database, 'tx'>): Promise<string[]> => (
      database.tx(async sql => {
        const rows = await sql<{ value: string }[]>`
          SELECT 'fixture' AS value
        `
        return rows.map(row => row.value)
      })
    )
    await withDatabase('public-transaction-contract', async database => {
      expect(await run(database)).toEqual(['fixture'])
    })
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
      const blockedId = randomUUID()
      const cachedSql = database.sql
      const cachedCreate = database.create
      let cachedChild: DatabaseTransaction | undefined
      let escaped: OwnerDatabase | undefined
      let escapedSql: OwnerDatabase['sql'] | undefined
      let escapedCreate: OwnerDatabase['create'] | undefined
      let escapedChild: DatabaseTransaction | undefined
      await database.sql.savepoint(async child => {
        cachedChild = child
        await database.asOwner(async ownerDatabase => {
          escaped = ownerDatabase
          escapedSql = ownerDatabase.sql
          escapedCreate = ownerDatabase.create
          expect(() => database.sql`
            SELECT 1
          `).toThrow(/Ordinary database access/u)
          expect(() => cachedSql`SELECT 1`).toThrow(/Ordinary database access/u)
          expect(() => cachedChild`SELECT 1`).toThrow(/Ordinary database access/u)
          expect(() => database.query('OwnerProof', { fields: ['id'] }))
            .toThrow(/Ordinary database access/u)
          expect(() => database.create('OwnerProof', { id: blockedId, name: 'ordinary' }))
            .toThrow(/Ordinary database access/u)
          expect(() => cachedCreate('OwnerProof', { id: blockedId, name: 'cached' }))
            .toThrow(/Ordinary database access/u)
          expect(() => cachedChild?.create('OwnerProof', { id: blockedId, name: 'child' }))
            .toThrow(/Ordinary database access/u)
          await (ownerDatabase.sql as DatabaseTransaction).savepoint(async ownerChild => {
            escapedChild = ownerChild
          })
          await expect(database.asOwner(async () => undefined))
            .rejects.toThrow(/Nested fixture owner elevation/u)
        })
      })

      expect(() => escaped?.query('OwnerProof', { fields: ['id'] }))
        .toThrow(/no longer active/u)
      expect(() => escapedCreate?.('OwnerProof', { id: randomUUID(), name: 'expired' }))
        .toThrow(/no longer active/u)
      expect(() => escapedChild`SELECT 1`).toThrow(/no longer active/u)
      await database.asOwner(async ownerDatabase => {
        expect(ownerDatabase).not.toBe(escaped)
        expect(() => escaped?.query('OwnerProof', { fields: ['id'] }))
          .toThrow(/no longer active/u)
        expect(() => escapedCreate?.('OwnerProof', { id: randomUUID(), name: 'expired' }))
          .toThrow(/no longer active/u)
        expect(() => escapedChild`SELECT 1`).toThrow(/no longer active/u)
        expect(() => escapedSql`SELECT 1`).toThrow(/no longer active/u)
      })
      const missing = await database.asOwner(ownerDatabase => (
        ownerDatabase.sql`SELECT * FROM "MissingOwnerProof"`
      )).catch((error: unknown) => error)
      expect(missing).toMatchObject({ errno: '42P01' })

      const [role] = await database.sql<{ role: string }[]>`
        SELECT current_role AS role
      `
      expect(role?.role).toBe('basis_app')
      expect(await database.query('OwnerProof', {
        fields: ['id'],
        where: { id: blockedId },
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

describe('Borrowed transaction savepoint coordination', () => {
  test('returns results from concurrent public queries', async () => {
    await withDatabase('public-concurrent-queries', null, async database => {
      const [first, second] = await Promise.all([
        database.query<{ label: string }>('Owner', {
          fields: ['label'],
          where: { id: fixtureRows.ownerA },
        }),
        database.query<{ label: string }>('Owner', {
          fields: ['label'],
          where: { id: fixtureRows.ownerB },
        }),
      ])
      expect(first).toEqual([{ label: 'A' }])
      expect(second).toEqual([{ label: 'B' }])
    })
  })

  test('runs independent concurrent mutations without corrupting sibling savepoints', async () => {
    const firstLabel = `concurrent-create-a-${randomUUID()}`
    const secondLabel = `concurrent-create-b-${randomUUID()}`
    await withDatabase('public-concurrent-mutations', null, async database => {
      const [first, second] = await Promise.all([
        database.create('Owner', { label: firstLabel, name: firstLabel }),
        database.create('Owner', { label: secondLabel, name: secondLabel }),
      ])
      expect(first).toMatchObject({ label: firstLabel })
      expect(second).toMatchObject({ label: secondLabel })
      expect(await database.query('Owner', {
        fields: ['id', 'label'],
        where: { label: firstLabel },
      })).toEqual([{ id: first.id, label: firstLabel }])
      expect(await database.query('Owner', {
        fields: ['id', 'label'],
        where: { label: secondLabel },
      })).toEqual([{ id: second.id, label: secondLabel }])
    })
  })

  test('does not let a rejected concurrent operation poison later work', async () => {
    const rejectedTitle = `rejected-record-${randomUUID()}`
    const acceptedLabel = `accepted-owner-${randomUUID()}`
    const laterLabel = `later-owner-${randomUUID()}`
    await withDatabase('public-concurrent-rejection', null, async database => {
      const [rejected, accepted] = await Promise.allSettled([
        database.create('Record', { status: 'invalid', title: rejectedTitle }),
        database.create('Owner', { label: acceptedLabel, name: acceptedLabel }),
      ])
      expect(rejected.status).toBe('rejected')
      expect(accepted.status).toBe('fulfilled')
      if (accepted.status !== 'fulfilled') throw new Error('Expected the sibling mutation to succeed')
      expect(accepted.value).toMatchObject({ label: acceptedLabel })

      const later = await database.create('Owner', { label: laterLabel, name: laterLabel })
      expect(later).toMatchObject({ label: laterLabel })
      expect(await database.query('Record', {
        fields: ['id'],
        where: { title: rejectedTitle },
      })).toEqual([])
      expect(await database.query('Owner', {
        fields: ['id'],
        where: { label: laterLabel },
      })).toEqual([{ id: later.id }])
    })
  })

  test('preserves completed sibling work when another operation rolls back', async () => {
    const keptLabel = `kept-owner-${randomUUID()}`
    const rolledBackLabel = `rolled-back-owner-${randomUUID()}`
    await withDatabase('public-rollback-preserves-sibling', null, async database => {
      const kept = await database.create('Owner', { label: keptLabel, name: keptLabel })
      await expect(database.tx(async sql => {
        await sql.create('Owner', { label: rolledBackLabel, name: rolledBackLabel })
        throw new Error('rollback sibling')
      })).rejects.toThrow('rollback sibling')

      expect(await database.query('Owner', {
        fields: ['id'],
        where: { label: keptLabel },
      })).toEqual([{ id: kept.id }])
      expect(await database.query('Owner', {
        fields: ['id'],
        where: { label: rolledBackLabel },
      })).toEqual([])
    })
  })

  test('keeps nested explicit savepoints usable', async () => {
    const outerLabel = `outer-owner-${randomUUID()}`
    const failedLabel = `failed-inner-owner-${randomUUID()}`
    const keptLabel = `kept-inner-owner-${randomUUID()}`
    await withDatabase('public-nested-savepoints', null, async database => {
      await database.tx(async sql => {
        await sql.savepoint(async outer => {
          await outer.create('Owner', { label: outerLabel, name: outerLabel })
          await expect(outer.savepoint(async inner => {
            await inner.create('Owner', { label: failedLabel, name: failedLabel })
            throw new Error('inner rollback')
          })).rejects.toThrow('inner rollback')
          await outer.savepoint(async inner => {
            await inner.create('Owner', { label: keptLabel, name: keptLabel })
          })
        })
      })

      expect(await database.query('Owner', {
        fields: ['id'],
        where: { label: outerLabel },
      })).toHaveLength(1)
      expect(await database.query('Owner', {
        fields: ['id'],
        where: { label: failedLabel },
      })).toEqual([])
      expect(await database.query('Owner', {
        fields: ['id'],
        where: { label: keptLabel },
      })).toHaveLength(1)
    })
  })

  test('serializes concurrent nested explicit savepoints', async () => {
    const firstLabel = `concurrent-nested-a-${randomUUID()}`
    const secondLabel = `concurrent-nested-b-${randomUUID()}`
    const labels = [firstLabel, secondLabel]
    await withDatabase('public-concurrent-nested-savepoints', null, async database => {
      const records = await database.tx(async sql => (
        Promise.all(labels.map(label => (
          sql.savepoint(async inner => inner.create('Owner', { label, name: label }))
        )))
      ))
      expect(records.map(record => record.label)).toEqual(labels)
      expect(await database.query('Owner', {
        fields: ['id', 'label'],
        where: { label: firstLabel },
      })).toEqual([{ id: records[0]?.id, label: firstLabel }])
      expect(await database.query('Owner', {
        fields: ['id', 'label'],
        where: { label: secondLabel },
      })).toEqual([{ id: records[1]?.id, label: secondLabel }])
    })
  })

  test('rechecks the owner guard when deferred work begins', async () => {
    let release!: () => void
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    let started!: () => void
    const entered = new Promise<void>(resolve => {
      started = resolve
    })
    await withDatabase('public-deferred-owner-guard', null, async database => {
      const blocker = database.tx(async sql => {
        void sql
        started()
        await gate
      })
      await entered

      const deferred = database.query('OwnerProof', { fields: ['id'] })
      const elevation = database.asOwner(async ownerDatabase => {
        await ownerDatabase.query('OwnerProof', { fields: ['id'] })
      })
      release()

      await expect(deferred).rejects.toThrow(/Ordinary database access is unavailable/u)
      await elevation
      await blocker
      expect(await database.query('OwnerProof', { fields: ['id'] })).toEqual([])
    }, ownerProofOptions)
  })

  test('keeps restricted actors restricted during concurrent savepoint work', async () => {
    const id = randomUUID()
    await withDatabase('public-concurrent-authorization', publicActor, async database => {
      const [rows, denied] = await Promise.all([
        database.query<{ id: string }>('OwnerProof', {
          fields: ['id'],
          where: { id },
        }),
        database.create('OwnerProof', { id, name: 'forbidden' }).then(
          () => false,
          error => /authorization|row-level security/i.test(String(error)),
        ),
      ])
      expect(rows).toEqual([])
      expect(denied).toBe(true)
      expect(await database.query('OwnerProof', {
        fields: ['id'],
        where: { id },
      })).toEqual([])
    }, ownerProofOptions)
  })

  test('rolls back concurrent mutations with the outer fixture transaction', async () => {
    const firstLabel = `concurrent-rollback-a-${randomUUID()}`
    const secondLabel = `concurrent-rollback-b-${randomUUID()}`
    await withDatabase('public-concurrent-rollback-write', null, async database => {
      await Promise.all([
        database.create('Owner', { label: firstLabel, name: firstLabel }),
        database.create('Owner', { label: secondLabel, name: secondLabel }),
      ])
      expect(await database.query('Owner', {
        fields: ['id'],
        where: { label: firstLabel },
      })).toHaveLength(1)
      expect(await database.query('Owner', {
        fields: ['id'],
        where: { label: secondLabel },
      })).toHaveLength(1)
    })

    await withDatabase('public-concurrent-rollback-read', null, async database => {
      expect(await database.query('Owner', {
        fields: ['id'],
        where: { label: firstLabel },
      })).toEqual([])
      expect(await database.query('Owner', {
        fields: ['id'],
        where: { label: secondLabel },
      })).toEqual([])
    })
  })
})

describe('Basis substrate installation', () => {
  test('preserves unrelated application-owned triggers', async () => {
    await withInternalDatabase('substrate-preserve-trigger', null, async database => {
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
    }, { owner: true })
  })

  test('removes only explicitly identified legacy Basis identity objects', async () => {
    await withInternalDatabase('substrate-remove-legacy', null, async database => {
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
    }, { owner: true })
  })
})
