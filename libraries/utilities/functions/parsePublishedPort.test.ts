import { describe, expect, test } from 'bun:test'
import { parsePublishedPort } from './parsePublishedPort'

describe('utilities/parsePublishedPort', () => {
  test('extracts the host port Docker published', () => {
    expect(parsePublishedPort('127.0.0.1:32768')).toBe(32768)
  })

  test('extracts the port from IPv6 output', () => {
    expect(parsePublishedPort('[::1]:32768')).toBe(32768)
  })

  test('reports no port when nothing is published', () => {
    expect(parsePublishedPort('')).toBeNull()
    expect(parsePublishedPort('not a port')).toBeNull()
  })
})
