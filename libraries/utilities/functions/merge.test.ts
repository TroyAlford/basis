import { describe, expect, test } from 'bun:test'
import { merge } from './merge'

describe('merge', () => {
  test('replaces non-record values and preserves opaque instance identity', () => {
    class Value { value = 1 }
    const instance = new Value()
    const next = { date: new Date(1), instance, pattern: /next/iu }
    const result = merge({ date: new Date(0), instance: new Value(), pattern: /before/u }, next)
    expect(result.date.getTime()).toBe(1)
    expect(result.pattern).toEqual(/next/iu)
    expect(result.instance).toBe(instance)
  })

  test('merges a shared source separately into each destination', () => {
    const common = { enabled: true }
    const original = { a: { left: 1 }, b: { right: 2 } }
    const result = merge<Record<string, unknown>>(original, { a: common, b: common })
    expect(result).toEqual({ a: { enabled: true, left: 1 }, b: { enabled: true, right: 2 } })
    expect(result.a).not.toBe(result.b)
    expect(original).toEqual({ a: { left: 1 }, b: { right: 2 } })
    expect(common).toEqual({ enabled: true })
  })

  test('merges cyclic records without revisiting the same pair', () => {
    const original: Record<string, unknown> = { left: 1 }
    const source: Record<string, unknown> = { right: 2 }
    original.self = original
    source.self = source
    const result = merge(original, source)
    expect(result.self).toBe(result)
    expect(result.left).toBe(1)
    expect(result.right).toBe(2)
  })

  test('merges nested objects recursively', () => {
    const result = merge<Record<string, unknown>>(
      {
        foo: {
          bar: 'bar',
          baz: 'baz',
          nested: {
            a: 1,
            b: 2,
          },
        },
      },
      {
        foo: {
          bar: 'qux',
          nested: {
            b: 3,
            c: 4,
          },
          qux: 'quux',
        },
      },
    )
    expect(result).toStrictEqual({
      foo: {
        bar: 'qux',
        baz: 'baz',
        nested: {
          a: 1,
          b: 3,
          c: 4,
        },
        qux: 'quux',
      },
    })
  })

  test('replaces values when types differ', () => {
    expect(merge<Record<string, unknown>>(
      { foo: { bar: 'bar' } },
      { foo: 'bar' },
    )).toStrictEqual({ foo: 'bar' })

    expect(merge<Record<string, unknown>>(
      { foo: 'bar' },
      { foo: { bar: 'bar' } },
    )).toStrictEqual({ foo: { bar: 'bar' } })

    expect(merge<Record<string, unknown>>(
      { foo: [1, 2] },
      { foo: { bar: 'bar' } },
    )).toStrictEqual({ foo: { bar: 'bar' } })
  })

  test('handles empty objects', () => {
    expect(merge(null)).toStrictEqual({})
    expect(merge({})).toStrictEqual({})
    expect(merge({}, {})).toStrictEqual({})
  })

  test('handles null and undefined values', () => {
    expect(merge<Record<string, unknown>>(
      { foo: null },
      { foo: { bar: 'bar' } },
    )).toStrictEqual({ foo: { bar: 'bar' } })

    expect(merge<Record<string, unknown>>(
      { foo: { bar: 'bar' } },
      { foo: null },
    )).toStrictEqual({ foo: null })

    expect(merge<Record<string, unknown>>(
      { foo: undefined },
      { foo: { bar: 'bar' } },
    )).toStrictEqual({ foo: { bar: 'bar' } })

    expect(merge<Record<string, unknown>>(
      { foo: { bar: 'bar' } },
      { foo: undefined },
    )).toStrictEqual({ foo: undefined })
  })

  test('preserves arrays', () => {
    expect(merge<Record<string, unknown>>(
      { bar: { baz: [3, 4] }, foo: [1, 2] },
      { bar: { baz: [7, 8] }, foo: [5, 6] },
    )).toStrictEqual({
      bar: { baz: [7, 8] },
      foo: [5, 6],
    })
  })

  test('handles complex nested structures', () => {
    const result = merge<Record<string, unknown>>(
      {
        a: {
          b: {
            c: 1,
            d: [1, 2],
            e: { f: 'f' },
          },
        },
      },
      {
        a: {
          b: {
            c: 2,
            d: [3, 4],
            e: { g: 'g' },
          },
        },
      },
    )
    expect(result).toStrictEqual({
      a: {
        b: {
          c: 2,
          d: [3, 4],
          e: { f: 'f', g: 'g' },
        },
      },
    })
  })
})
