import { describe, expect, test } from 'bun:test'
import { get } from './get'
import { set } from './set'

describe('set', () => {
  test('sets a value at the specified path', () => {
    const o = {}
    set(o, 'a.b.c', 5)
    expect(o).toEqual({ a: { b: { c: 5 } } })
  })

  test('sets numeric keys on pre-existing objects and arrays', () => {
    const o = {}
    set(o, '0', 5)
    expect(o).toEqual({ 0: 5 })

    const a: number[] = []
    set(a, '0', 5)
    expect(a).toEqual([5])
  })

  test('writes the same longest literal key that get reads at each level', () => {
    const row = { 'user': { name: 'nested' }, 'user.name': 'literal' }
    set(row, 'user.name', 'updated')
    expect(get(row, 'user.name')).toBe('updated')
    expect(row.user.name).toBe('nested')

    const nested = { rows: [{ 'a': { b: { c: 2 } }, 'a.b': { c: 1 } }] }
    set(nested, 'rows.0.a.b.c', 3)
    expect(get(nested, 'rows.0.a.b.c')).toBe(3)
    expect(nested.rows[0]?.a.b.c).toBe(2)
  })

  test('prefers existing string Map keys and falls back to numeric keys', () => {
    const map = new Map<string | number, string>([[1, 'number'], ['1', 'string'], [-2.5, 'decimal']])
    set(map, '1', 'updated')
    set(map, '-2.5', 'changed')
    set(map, '3', 'new')
    expect(map.get(1)).toBe('number')
    expect(map.get('1')).toBe('updated')
    expect(map.get(-2.5)).toBe('changed')
    expect(map.get('3')).toBe('new')
    expect(get<Record<string, unknown>>({ map }, 'map.1')).toBe('updated')
    expect(get<Record<string, unknown>>({ map }, 'map.-2.5')).toBe('changed')
  })

  test('creates objects for missing keys', () => {
    const o = {}
    set(o, 'a.b.c', 5)
    expect(o).toEqual({ a: { b: { c: 5 } } })

    set(o, 'a.n.0', 5)
    expect(o).toEqual({ a: { b: { c: 5 }, n: { 0: 5 } } })
  })
})
