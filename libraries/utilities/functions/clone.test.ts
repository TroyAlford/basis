import { describe, expect, test } from 'bun:test'
import { clone } from './clone'
import { deepEquals } from './deepEquals'

describe('clone', () => {
  test('clones deeply nested records without exhausting the call stack', () => {
    let source = {}
    for (let i = 0; i < 100_000; i++) source = { next: source }
    const result = clone(source)
    expect(result).not.toBe(source)
    expect(deepEquals(result, source)).toBe(true)
  })

  test('copies sibling paths independently while preserving back-edges within each branch', () => {
    const shared = { name: 'A', parent: new Map<string, unknown>() }
    shared.parent.set('self', shared)
    const result = clone({ primary: shared, secondary: shared })
    expect(result.primary).not.toBe(result.secondary)
    expect(result.primary.parent.get('self')).toBe(result.primary)
    expect(result.secondary.parent.get('self')).toBe(result.secondary)
    result.primary.name = 'B'
    expect(result.secondary.name).toBe('A')
    expect(shared.name).toBe('A')
  })

  test('clones objects', () => {
    const o = { a: 1, b: { c: 2 } }
    const c = clone(o)
    expect(c).toEqual(o)
    expect(c).not.toBe(o)
    expect(c.b).not.toBe(o.b)
  })

  test('clones arrays', () => {
    const a = [1, 2, [3, 4]]
    const c = clone(a)
    expect(c).toEqual(a)
    expect(c).not.toBe(a)
    expect(c[2]).not.toBe(a[2])
  })

  test('clones dates', () => {
    const d = new Date()
    const c = clone(d)
    expect(c).toEqual(d)
    expect(c).not.toBe(d)
  })

  test('clones regexps', () => {
    const r = /test/gi
    const c = clone(r)
    expect(c).toEqual(r)
    expect(c).not.toBe(r)
  })
})
