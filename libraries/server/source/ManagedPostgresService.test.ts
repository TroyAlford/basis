import { describe, expect, test } from 'bun:test'
import type { CutoverJournal, CutoverRecoveryService, ManagedContainerState } from './ManagedPostgresService'
import { managedDatabaseIdentity, ManagedPostgresService, reconcileCutoverJournal, restoreRecoveryVolume } from './ManagedPostgresService'

describe('managed database identity', () => {
  test('is stable for one installation and distinct for another', () => {
    expect(managedDatabaseIdentity('/checkout/a')).toBe(managedDatabaseIdentity('/checkout/a/'))
    expect(managedDatabaseIdentity('/checkout/a')).not.toBe(managedDatabaseIdentity('/checkout/b'))
  })

  test('derives the container and volume from the installation, not service names', () => {
    const previousInstall = Bun.env.BASIS_MANAGED_DATABASE_INSTALL
    const previousService = Bun.env.SERVICE_NAME
    Bun.env.BASIS_MANAGED_DATABASE_INSTALL = '/fake/install'
    try {
      Bun.env.SERVICE_NAME = 'first'
      const first = new ManagedPostgresService()
      const identity = managedDatabaseIdentity('/fake/install')
      Bun.env.SERVICE_NAME = 'second'
      const second = new ManagedPostgresService()
      expect(managedDatabaseIdentity('/fake/install')).toBe(identity)
      expect(first.containerName).toBe(`basis-postgres-${first.identity}`)
      expect(first.containerName).toBe(second.containerName)
      expect(first.volumeName).toBe(first.containerName)
    } finally {
      if (previousInstall === undefined) delete Bun.env.BASIS_MANAGED_DATABASE_INSTALL
      else Bun.env.BASIS_MANAGED_DATABASE_INSTALL = previousInstall
      if (previousService === undefined) delete Bun.env.SERVICE_NAME
      else Bun.env.SERVICE_NAME = previousService
    }
  })

  test('uses an explicit installation root when supplied', () => {
    const first = new ManagedPostgresService({ installation: '/fake/first' })
    const second = new ManagedPostgresService({ installation: '/fake/second' })
    expect(first.installation).toBe('/fake/first')
    expect(first.containerName).not.toBe(second.containerName)
    expect(first.volumeName).not.toBe(second.volumeName)
  })

  test('builds an encoded role URL from the published port', () => {
    const service = new ManagedPostgresService()
    expect(service.databaseUrl('basis_app', 'p@ss', 5432))
      .toBe('postgres://basis_app:p%40ss@127.0.0.1:5432/basis')
  })

})

/**
 * Build a fake cutover service and its call log.
 * @param source Whether the stable source volume exists.
 * @param recovery Whether the recovery volume exists.
 * @param container Observed source container state.
 * @returns The fake service and recorded operations.
 */
function cutoverService(
  source: boolean,
  recovery: boolean,
  container: ManagedContainerState = 'missing',
): { readonly calls: string[], readonly service: CutoverRecoveryService } {
  const calls: string[] = []
  return {
    calls,
    service: {
      clearCutover: async () => { calls.push('clear') },
      containerName: 'basis-postgres-fake',
      containerState: async () => container,
      copyVolume: async () => { calls.push('copy') },
      createContainer: async () => { calls.push('create-container') },
      createVolume: async () => { calls.push('create-volume') },
      removeContainer: async () => { calls.push('remove-container') },
      removeVolume: async () => { calls.push('remove-volume') },
      secret: async () => ({ file: '/fake/secret', password: 'password' }),
      volumeExists: async (name?: string) => (name === undefined ? source : recovery),
      volumeName: 'basis-postgres-fake',
      waitReady: async () => { calls.push('wait') },
    },
  }
}

/**
 * Build one cutover journal.
 * @param phase Persisted phase.
 * @returns The journal.
 */
function journal(phase: CutoverJournal['phase']): CutoverJournal {
  return {
    candidateVolume: 'candidate',
    phase,
    recoveryVolume: 'recovery',
    sourceImage: 'postgres:17-alpine',
    version: 1,
  }
}

describe('interrupted cutover reconciliation', () => {
  test('refuses a committed journal with a missing source volume', async () => {
    const { calls, service } = cutoverService(false, true)
    await expect(reconcileCutoverJournal(journal('committed'), service))
      .rejects.toThrow('committed but the stable volume is missing')
    expect(calls).toEqual([])
  })

  test('clears a committed journal after finding the source', async () => {
    const { calls, service } = cutoverService(true, false)
    await reconcileCutoverJournal(journal('committed'), service)
    expect(calls).toEqual(['clear'])
  })

  test('keeps an intact prepared source and recreates only its missing container', async () => {
    const { calls, service } = cutoverService(true, false, 'missing')
    await reconcileCutoverJournal(journal('prepared'), service)
    expect(calls).toEqual(['create-container', 'wait', 'clear'])
  })

  test('refuses a detached journal with a missing recovery volume', async () => {
    const { calls, service } = cutoverService(false, false)
    await expect(reconcileCutoverJournal(journal('detached'), service))
      .rejects.toThrow('recovery volume "recovery" is missing')
    expect(calls).toEqual([])
  })

  test('checks the copy and existing credentials before removing a stable source', async () => {
    const { calls, service } = cutoverService(true, false)
    await expect(restoreRecoveryVolume(service, 'missing', 'postgres:17-alpine'))
      .rejects.toThrow('recovery volume "missing" is missing')
    await expect(restoreRecoveryVolume(service, service.volumeName, 'postgres:17-alpine'))
      .rejects.toThrow('Invalid PostgreSQL recovery source')
    const withoutCredentials = {
      ...service,
      secret: async () => { throw new Error('missing credentials') },
      volumeExists: async () => true,
    }
    await expect(restoreRecoveryVolume(withoutCredentials, 'recovery', 'postgres:17-alpine'))
      .rejects.toThrow('missing credentials')
    expect(calls).toEqual([])
  })

  test('restores a detached recovery volume before clearing its journal', async () => {
    const { calls, service } = cutoverService(false, true)
    await reconcileCutoverJournal(journal('detached'), service)
    expect(calls).toEqual([
      'remove-container',
      'remove-volume',
      'create-volume',
      'copy',
      'create-container',
      'wait',
      'clear',
    ])
  })
})
