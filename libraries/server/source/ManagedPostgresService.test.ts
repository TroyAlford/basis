import { describe, expect, test } from 'bun:test'
import { managedDatabaseIdentity, ManagedPostgresService, publishedPort } from './ManagedPostgresService'

describe('managed database identity', () => {
  test('is stable for one installation and distinct for another', () => {
    expect(managedDatabaseIdentity('/checkout/a')).toBe(managedDatabaseIdentity('/checkout/a'))
    expect(managedDatabaseIdentity('/checkout/a')).not.toBe(managedDatabaseIdentity('/checkout/b'))
  })

  test('derives the container and volume from the installation, not service names', () => {
    const previousInstall = Bun.env.BASIS_MANAGED_DATABASE_INSTALL
    const previousService = Bun.env.SERVICE_NAME
    Bun.env.BASIS_MANAGED_DATABASE_INSTALL = '/fake/install'
    try {
      Bun.env.SERVICE_NAME = 'first'
      const first = new ManagedPostgresService()
      Bun.env.SERVICE_NAME = 'second'
      const second = new ManagedPostgresService()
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

  test('reads the published loopback port', () => {
    expect(publishedPort('127.0.0.1:49152')).toBe(49152)
    expect(publishedPort('127.0.0.1:49152\n')).toBe(49152)
    expect(publishedPort('')).toBeNull()
    expect(publishedPort('not a port')).toBeNull()
  })
})
