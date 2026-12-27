import { expect, test } from 'bun:test'
import { readCookie, serializeCookie } from './cookies'

test('OAuth uses the first raw value and keeps restrictive response attributes', () => {
  expect(readCookie('bad; state=a%20b==; state=other', 'state')).toBe('a%20b==')
  expect(serializeCookie('state', 'a%20b==', { maxAgeSeconds: 0 }))
    .toBe('state=a%20b==; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0')
})
