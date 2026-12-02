import { describe, expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { fixtureRows, withDatabase } from '../testing/DatabaseFixture'
import { MutationError } from './Mutation'
import { Operator } from './Operator'

const rows = fixtureRows

/**
 * Require a hydrated identity from one mutation record.
 * @param result - Hydrated entity record.
 * @param result.id - Hydrated record identity.
 * @returns The hydrated identity.
 */
function identify(result: { readonly id?: string }): string {
  if (!result.id) throw new Error('mutation did not return a record')
  return result.id
}

describe('Graph validation constraints', () => {
  test('validates transaction-final state and rolls back final invalidity', async () => {
    await withDatabase('validation-final', async database => {
      expect(identify(await database.create('Document', {
        flag: true,
        name: 'Valid',
        note: 'note',
        owner: rows.ownerA,
        revision: null,
        status: 'ok',
        title: 'Valid',
      }))).toBeDefined()
      expect((await database.upsert('Document', { title: 'Upsert' }, {
        flag: true,
        name: 'Upsert',
        note: 'note',
        owner: rows.ownerA,
        revision: null,
        status: 'ok',
        title: 'Upsert',
      })).created).toBe(1)

      await expect(database.create('Document', {
        flag: true,
        name: 'Invalid',
        note: 'note',
        owner: rows.ownerB,
        revision: rows.revisionA,
        status: 'ok',
        title: 'Invalid',
      })).rejects.toThrow('consistentRevisionOwner')

      await expect(database.tx(async tx => {
        await tx.create('Owner', { label: 'Rolled back', name: 'Rolled back' })
        await tx.create('Document', {
          flag: true,
          name: 'Final invalid',
          note: 'note',
          owner: rows.ownerB,
          revision: rows.revisionA,
          status: 'ok',
          title: 'Final invalid',
        })
      })).rejects.toThrow('consistentRevisionOwner')
    }, { actor: null })
  })

  test('allows intermediate repair and skips subjects deleted before commit', async () => {
    await withDatabase('validation-repair', async database => {
      await database.tx(async tx => {
        const document = await tx.create('Document', {
          flag: true,
          name: 'Repaired',
          note: 'note',
          owner: rows.ownerB,
          revision: rows.revisionA,
          status: 'ok',
          title: 'Repaired',
        })
        await tx.edit('Document', { id: identify(document) }, { owner: rows.ownerA })
      })
      await database.tx(async tx => {
        const document = await tx.create('Document', {
          flag: true,
          name: 'Deleted',
          note: 'note',
          owner: rows.ownerB,
          revision: rows.revisionA,
          status: 'ok',
          title: 'Deleted',
        })
        await tx.delete('Document', { id: identify(document) })
      })
    }, { actor: null })
  })

  test('rejects UNKNOWN optional paths and validates multi-hop relational paths', async () => {
    await withDatabase('validation-relational', async database => {
      await expect(database.create('Document', {
        flag: true,
        name: 'Orphan',
        note: 'note',
        owner: rows.ownerA,
        revision: rows.orphanRevision,
        status: 'ok',
        title: 'Orphan',
      })).rejects.toThrow('consistentRevisionOwner')

      const section = identify(await database.create('Section', {
        document: rows.validDocument,
        name: 'Section',
        title: 'Section',
      }))
      const asset = identify(await database.create('Asset', {
        name: 'Asset',
        owner: rows.ownerA,
        section,
      }))
      await expect(database.create('Asset', {
        name: 'Bad asset',
        owner: rows.ownerB,
        section,
      })).rejects.toThrow('consistentSectionOwner')
      await expect(database.create('Piece', {
        asset,
        name: 'Bad piece',
        owner: rows.ownerB,
      })).rejects.toThrow('consistentAssetOwner')
      expect(identify(await database.create('Piece', {
        asset,
        name: 'Good piece',
        owner: rows.ownerA,
      }))).toBeDefined()
    }, { actor: null })
  })

  test('accepts valid self-revocation and rejects invalid self-revocation', async () => {
    const guard = rows.guardedWorkspace
    await withDatabase('validation-self-valid', async database => {
      await database.tx(async tx => {
        await tx.edit('GuardedWorkspace', { id: guard }, { title: 'Valid edit' })
        await database.sql`
          DELETE FROM "GuardedMembership"
          WHERE "workspace.id" = ${guard}
        `
      })
    }, { actor: rows.alice })
    await withDatabase('validation-self-invalid', async database => {
      await expect(database.tx(async tx => {
        await tx.edit('GuardedWorkspace', { id: guard }, { flag: false })
        await database.sql`
          DELETE FROM "GuardedMembership"
          WHERE "workspace.id" = ${guard}
        `
      })).rejects.toThrow('guardedFlag')
    }, { actor: rows.alice })
  })

  test('keeps validation armed when an attempted delete removes no rows', async () => {
    await withDatabase('validation-denied-delete', async database => {
      let deleted = -1
      const failure = await database.tx(async tx => {
        await tx.edit('GuardedWorkspace', { id: rows.guardedWorkspace }, { flag: false })
        deleted = (await tx.delete('GuardedWorkspace', { id: rows.guardedWorkspace })).deleted
      }).catch((error: unknown) => error)
      expect(deleted).toBe(0)
      expect(failure).toBeInstanceOf(MutationError)
      expect((failure as MutationError).code).toBe('constraint')
      expect((failure as Error).message).toContain('guardedFlag')
    }, { actor: rows.alice })
  })

  test('validates inherited and child MTI fields through canonical root provenance', async () => {
    await withDatabase('validation-mti', async database => {
      expect(await database.edit('Document', { id: rows.validDocument }, { title: 'Inherited edit' }))
        .toMatchObject({ edited: 1 })
      expect(await database.edit('Document', { id: rows.validDocument }, { note: 'Child edit' }))
        .toMatchObject({ edited: 1 })
      await expect(database.edit('Document', { id: rows.invalidChildDocument }, { title: 'Invalid child' }))
        .rejects.toThrow('documentFlag')
      await expect(database.edit('Document', { id: rows.invalidParentDocument }, { note: 'Invalid parent' }))
        .rejects.toThrow('recordStatus')
    }, { actor: null })
  })

  test('restores Graph write tracking when a savepoint rolls back', async () => {
    await expect(withDatabase('validation-savepoint-invalid', async database => {
      await database.edit('Document', { id: rows.validDocument }, { flag: false })
      await database.tx(async tx => {
        await tx.delete('Document', { id: rows.validDocument })
        throw new Error('roll back only the delete')
      }).catch(() => undefined)
    }, { actor: null })).rejects.toThrow('documentFlag')

    await withDatabase('validation-savepoint-valid', async database => {
      const document = identify(await database.create('Document', {
        flag: true,
        name: `Savepoint valid ${randomUUID()}`,
        note: 'note',
        owner: rows.ownerA,
        revision: null,
        status: 'ok',
        title: 'Savepoint valid',
      }))
      await database.tx(async tx => {
        await tx.create('Document', {
          flag: true,
          name: `Savepoint invalid ${randomUUID()}`,
          note: 'note',
          owner: rows.ownerB,
          revision: rows.revisionA,
          status: 'ok',
          title: 'Savepoint invalid',
        })
        throw new Error('roll back the invalid create')
      }).catch(() => undefined)
      expect(await database.query('Document', {
        fields: ['id'],
        where: { field: 'id', operator: Operator.Comparison.Equal, value: document },
      })).toHaveLength(1)
      expect(await database.query('Document', {
        fields: ['id'],
        where: { field: 'title', operator: Operator.Comparison.Equal, value: 'Savepoint invalid' },
      })).toEqual([])
    }, { actor: null })
  })

  test('exposes savepoint results and rejection', async () => {
    await withDatabase('validation-transaction-controls', async database => {
      expect(await database.tx(async tx => {
        await tx.create('Owner', { label: 'Savepoint', name: 'Savepoint' })
        return 'savepoint'
      })).toBe('savepoint')
      await expect(database.tx(async tx => {
        void tx
        throw new Error('savepoint rollback')
      })).rejects.toThrow('savepoint rollback')
    }, { actor: null })
  })
})
