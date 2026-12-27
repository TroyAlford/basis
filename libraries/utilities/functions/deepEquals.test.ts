import { describe, expect, test } from 'bun:test'
import { clone } from './clone'
import { deepEquals } from './deepEquals'

describe('deepEquals', () => {
  test('distinguishes dates, patterns, sparse arrays and enumerable class fields', () => {
    expect(deepEquals(new Date(0), new Date(1))).toBe(false)
    expect(deepEquals(/foo/u, /bar/u)).toBe(false)
    expect(deepEquals(/foo/u, /foo/iu)).toBe(false)
    expect(deepEquals<unknown>([], {})).toBe(false)
    expect(deepEquals(Array(2), [])).toBe(false)
    expect(deepEquals(Array(1), [undefined])).toBe(false)
    class Instance { value = 1 }
    const instance = new Instance()
    const copied = clone(instance)
    expect(copied).not.toBe(instance)
    expect(deepEquals(instance, copied)).toBe(true)
    copied.value = 2
    expect(deepEquals(instance, copied)).toBe(false)
  })

  test('preserves membership identity and compares cyclic structural values', () => {
    const key = { id: 1 }
    const row = { members: new Set([key]), values: new Map([[key, { count: 1 }]]) }
    const copy = clone(row)
    expect(copy.members.has(key)).toBe(true)
    expect(copy.values.get(key)).not.toBe(row.values.get(key))
    expect(deepEquals(row, copy)).toBe(true)
    const cycle: { next?: unknown, value: number } = { value: 1 }
    cycle.next = cycle
    const other = clone(cycle)
    expect(other.next).toBe(other)
    expect(deepEquals(cycle, other)).toBe(true)
    other.value = 2
    expect(deepEquals(cycle, other)).toBe(false)
  })

  test('compares two objects', () => {
    expect(deepEquals({ a: 1, b: 2 }, { a: 1, b: 2 })).toBe(true)
    expect(deepEquals({ a: 1, b: 2 }, { a: 1, b: 3 })).toBe(false)
    expect(deepEquals({ a: 1, b: 2 }, { a: 1 })).toBe(false)
  })

  test('compares two arrays', () => {
    expect(deepEquals([1, 2], [1, 2])).toBe(true)
    expect(deepEquals([1, 2], [1, 3])).toBe(false)
    expect(deepEquals([1, 2], [1])).toBe(false)
  })

  test('compares two nested objects', () => {
    expect(deepEquals({ a: { b: 1 } }, { a: { b: 1 } })).toBe(true)
    expect(deepEquals({ a: { b: 1 } }, { a: { b: 2 } })).toBe(false)
    expect(deepEquals({ a: { b: 1 } }, { a: { c: 1 } })).toBe(false)
  })

  test('compares two nested arrays', () => {
    expect(deepEquals([[1], [2]], [[1], [2]])).toBe(true)
    expect(deepEquals([[1], [2]], [[1], [3]])).toBe(false)
    expect(deepEquals([[1], [2]], [[1], []])).toBe(false)
  })

  test('compares two mixed objects', () => {
    expect(deepEquals({ a: [1, 2] }, { a: [1, 2] })).toBe(true)
    expect(deepEquals({ a: [1, 2] }, { a: [1, 3] })).toBe(false)
    expect(deepEquals({ a: [1, 2] }, { a: [1] })).toBe(false)
  })

  test('compares two mixed arrays', () => {
    expect(deepEquals([{ a: 1 }, { b: 2 }], [{ a: 1 }, { b: 2 }])).toBe(true)
    expect(deepEquals([{ a: 1 }, { b: 2 }], [{ a: 1 }, { b: 3 }])).toBe(false)
    expect(deepEquals([{ a: 1 }, { b: 2 }], [{ a: 1 }, { c: 2 }])).toBe(false)
  })

  test('compares two objects with out-of-order keys', () => {

    expect(deepEquals({ a: 1, b: 2 }, { a: 1, b: 2 })).toBe(true)
    expect(deepEquals({ a: 1, b: 2 }, { a: 3, b: 2 })).toBe(false)

  })

  test('compares scalar values', () => {
    expect(deepEquals(1, 1)).toBe(true)
    expect(deepEquals(1, 2)).toBe(false)
    expect(deepEquals('foo', 'foo')).toBe(true)
    expect(deepEquals('foo', 'bar')).toBe(false)
    expect(deepEquals(true, true)).toBe(true)
    expect(deepEquals(true, false)).toBe(false)
  })
})
