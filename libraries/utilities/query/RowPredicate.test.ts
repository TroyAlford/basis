import { describe, expect, test } from 'bun:test'
import { compileRowPredicate } from './RowPredicate'

const fields = new Map([
  ['name', 'text'],
  ['power', 'number'],
  ['active', 'boolean'],
  ['date', 'date'],
] as const)

const rows = [
  { active: true, date: '2026-12-28', name: 'North', power: 300 },
  { active: false, date: '2025-10-03', name: 'Flooded', power: 50 },
  { active: true, date: null, name: 'northwest', power: null },
]

describe('local query predicates', () => {
  test('uses canonical source syntax and operator precedence', () => {
    expect(rows.filter(compileRowPredicate("power >= 300 AND name ~= 'NORTH'", fields))).toEqual([rows[0]])
    expect(rows.filter(compileRowPredicate("name ~= 'north' AND (power = 300 OR power = null)", fields)))
      .toEqual([rows[0], rows[2]])
    expect(rows.filter(compileRowPredicate('active = false OR power $between [200, 400]', fields)))
      .toEqual([rows[0], rows[1]])
  })

  test('null, negation, dates and membership preserve scalar semantics', () => {
    expect(rows.filter(compileRowPredicate('NOT(power >= 100)', fields))).toEqual([rows[1], rows[2]])
    expect(rows.filter(compileRowPredicate("date < '2026-01-01'", fields))).toEqual([rows[1]])
    expect(rows.filter(compileRowPredicate('power $in [50, 300]', fields))).toEqual([rows[0], rows[1]])
    expect(rows.filter(compileRowPredicate('power = null', fields))).toEqual([rows[2]])
  })

  test('does not roll invalid calendar dates into the following month', () => {
    const schema = new Map([['day', 'date'], ['instant', 'timestamp']] as const)
    const fixture = [
      { day: '2024-02-29', instant: '2024-02-29T12:00:00Z' },
      { day: '2024-03-01', instant: '2024-03-01T12:00:00Z' },
    ]
    expect(fixture.filter(compileRowPredicate("day = '2024-02-29'", schema))).toEqual([fixture[0]])
    expect(fixture.filter(compileRowPredicate("instant = '2024-02-29T12:00:00Z'", schema))).toEqual([fixture[0]])
    expect(() => compileRowPredicate("day = '2024-02-30'", schema)).toThrow('Invalid date operand')
    expect(() => compileRowPredicate("day = '2023-02-29'", schema)).toThrow('Invalid date operand')
    expect(() => compileRowPredicate("instant = '2024-02-30T12:00:00Z'", schema)).toThrow('Invalid timestamp operand')
    expect(fixture.filter(compileRowPredicate("day $in ['2024-02-29', '2024-03-01']", schema))).toEqual(fixture)
    expect(() => compileRowPredicate("day $between ['2024-02-30', '2024-03-01']", schema)).toThrow()
  })

  test('diagnoses invalid syntax, unknown fields and server-only constructs', () => {
    for (const source of ['power >=', 'unknown = 1', '$me != null', 'name $contains (power = 1)', "power = '300'"]) {
      expect(() => compileRowPredicate(source, fields)).toThrow()
    }
  })
  test('treats wildcard characters literally and missing numeric values as null', () => {
    const fixture = [
      { id: 'a', label: '100% ready', score: null },
      { id: 'b', label: '100x ready', score: 0 },
      { id: 'c', label: 'under_score', score: 0 },
      { id: 'd', label: 'underXscore', score: 10 },
      { id: 'e', label: '', score: 10 },
    ]
    const schema = new Map([['label', 'text'], ['score', 'number']] as const)
    const match = (source: string) => fixture.filter(compileRowPredicate(source, schema)).map(row => row.id)
    expect(match('score <= 0')).toEqual(['b', 'c'])
    expect(match('NOT(score > 0)')).toEqual(['a', 'b', 'c'])
    expect(match("label ~= 'READY'")).toEqual(['a', 'b'])
    expect(match("label ~= '%'")).toEqual(['a'])
    expect(match("label ~= '_'")).toEqual(['c'])
    expect(match('label $empty')).toEqual(['e'])
  })

})
