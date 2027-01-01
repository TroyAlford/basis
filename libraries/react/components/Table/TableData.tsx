import * as React from 'react'
import type { PathOf } from '../../../utilities'
import { get, kebabCase } from '../../../utilities'
import type { ColumnProps } from './Column'
import { Column, columnDefaults, ColumnType } from './Column'

/** Parsed data and declarations. Inlines retain their authored rendering. */
export interface AuthoredTable<T extends object> {
  columns: ColumnProps<T, PathOf<T>>[],
  inlines: React.ReactNode[][],
  rows: T[],
}

/**
 * Recursively collect JSX children, including fragments.
 * @param children - The JSX declaration.
 * @returns The flattened children.
 */
function flatten(children: React.ReactNode): React.ReactNode[] {
  return React.Children.toArray(children).flatMap(child => {
    if (React.isValidElement<{ children?: React.ReactNode }>(child) && child.type === React.Fragment) {
      return flatten(child.props.children)
    }
    return [child]
  })
}

/**
 * Validate markup at a table boundary, where only elements and whitespace are allowed.
 * @param children - Row or table children.
 * @returns The native JSX elements.
 */
function elements(children: React.ReactNode): React.ReactElement[] {
  return flatten(children).flatMap(child => {
    if (React.isValidElement(child)) return [child]
    if (typeof child === 'string' && !child.trim()) return []
    throw new Error('Table: expected JSX table elements')
  })
}

/**
 * Extract text without executing an authored child component.
 * @param value - Cell or title JSX.
 * @returns The textual comparison value.
 */
export function cellText(value: React.ReactNode): string {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') return String(value)
  if (React.isValidElement<{ children?: React.ReactNode }>(value)) return cellText(value.props.children)
  if (Array.isArray(value)) return value.map(cellText).join('')
  return ''
}

/**
 * Identify a strict date-only value, not a timestamp or game-world date.
 * @param value - Candidate value.
 * @returns Whether the value is an ISO calendar date.
 */
function dateOnly(value: unknown): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(value)
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value)
}

/**
 * Recognize strict decimal syntax; leading-zero identifiers and units stay text.
 * @param value - Candidate value.
 * @returns Whether the value is an unambiguous finite number.
 */
function numeric(value: unknown): boolean {
  if (typeof value === 'number') return Number.isFinite(value)
  return typeof value === 'string' && /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value) && Number.isFinite(Number(value))
}

/**
 * Infer from every nonblank value, never just the first row.
 * @param values - All values in the column.
 * @param authored - Whether values originate from JSX text.
 * @returns The inferred column type.
 */
function infer(values: unknown[], authored = false): ColumnType {
  const present = values.filter(value => value !== undefined && value !== null && value !== '')
  if (!present.length) return ColumnType.Text
  if (present.every(value => (authored ? numeric(value) : typeof value === 'number' && Number.isFinite(value)))) {
    return ColumnType.Number
  }
  if (present.every(value => (authored ? /^(?:true|false)$/i.test(String(value)) : typeof value === 'boolean'))) {
    return ColumnType.Boolean
  }
  if (present.every(dateOnly)) return ColumnType.Date
  return ColumnType.Text
}

/**
 * Apply the built-in column defaults without replacing explicit options.
 * @param column - The declaration.
 * @param type - The inferred or explicit type.
 * @returns The effective declaration.
 */
function resolveColumn<T extends object>(
  column: ColumnProps<T, PathOf<T>>,
  type: ColumnType,
): ColumnProps<T, PathOf<T>> {
  return { ...Column.defaultProps, ...columnDefaults(type), ...column, type }
}

/**
 * Infer descriptors from object rows, keeping explicitly supplied fields, order and types.
 * @param rows - The normalized source rows.
 * @param columns - Optional explicit column declarations.
 * @returns The column descriptors.
 */
export function dataColumns<T extends object>(
  rows: Iterable<T>,
  columns?: readonly ColumnProps<T, PathOf<T>>[],
): ColumnProps<T, PathOf<T>>[] {
  const values = Array.from(rows)
  const fields = new Set(values.flatMap(row => Object.keys(row))) as Set<PathOf<T>>
  const declarations: readonly ColumnProps<T, PathOf<T>>[] = columns ??
    Array.from(fields, field => ({ field, title: String(field) }))
  return declarations.map(column => {
    const type = column.type ?? infer(values.map(row => get(row, column.field)))
    return resolveColumn<T>(column, type)
  })
}

/**
 * Read and validate the cells of one native row.
 * @param row - Native JSX tr.
 * @returns The unmerged cells.
 */
function cells(row: React.ReactElement): React.ReactElement[] {
  if (row.type !== 'tr') throw new Error('Table: expected tr')
  const children = elements((row.props as { children?: React.ReactNode }).children)
  for (const cell of children) {
    const props = cell.props as React.TdHTMLAttributes<HTMLTableCellElement>
    if (!['th', 'td'].includes(String(cell.type)) || (props.colSpan ?? 1) !== 1 || (props.rowSpan ?? 1) !== 1) {
      throw new Error('Table: data rows require unmerged th or td cells')
    }
  }
  return children
}

interface HeaderProps {
  'children'?: React.ReactNode,
  'data-field'?: string,
  'data-type'?: ColumnType,
}

/**
 * Derive a queryable field name from a header, with a positional fallback
 * for duplicate, reserved, or non-identifier titles.
 * @param header - Optional authored header.
 * @param index - Column position.
 * @param used - Previously assigned fields.
 * @returns The unique field name.
 */
function headerField(header: HeaderProps | undefined, index: number, used: Set<string>): string {
  const reserved = ['__proto__', 'constructor', 'prototype', 'and', 'or', 'not', 'true', 'false', 'null']
  const safe = (name: string) => /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name) && !reserved.includes(name.toLowerCase())
  const inferred = kebabCase(cellText(header?.children)).replace(/-([a-z])/g, (_, char: string) => char.toUpperCase())
  let field = header?.['data-field'] ?? inferred
  if (header?.['data-field'] !== undefined && (!safe(field) || used.has(field))) {
    throw new Error('Table: header data-field must be a unique, safe flat field name')
  }
  if (!safe(field) || used.has(field)) {
    field = `column${index}`
    while (used.has(field)) field += '_'
  }
  used.add(field)
  return field
}

/**
 * Read a rectangular native JSX table declaration into the data and column representation.
 * @param children - Table JSX, including optional thead/tbody and fragments.
 * @returns Normalized data, or undefined for legacy Column declarations.
 */
export function authoredTable<T extends object>(children: React.ReactNode): AuthoredTable<T> | undefined {
  const top = flatten(children)
  const native = top.some(child => React.isValidElement(child) && ['tr', 'thead', 'tbody'].includes(String(child.type)))
  if (!native) return undefined

  let headers: React.ReactElement[] | undefined
  const rows: React.ReactElement[][] = []
  for (const part of elements(children)) {
    switch (part.type) {
      case 'thead': {
        const nested = elements((part.props as { children?: React.ReactNode }).children)
        if (headers || rows.length || nested.length !== 1) {
          throw new Error('Table: expected one header row before body rows')
        }
        headers = cells(nested[0])
        if (!headers.every(cell => cell.type === 'th')) throw new Error('Table: header cells must be th')
        break
      }
      case 'tbody':
        rows.push(...elements((part.props as { children?: React.ReactNode }).children).map(cells))
        break
      case 'tr':
        rows.push(cells(part))
        break
      default:
        throw new Error('Table: expected tr, thead or tbody')
    }
  }
  if (!headers && rows[0]?.length && rows[0].every(cell => cell.type === 'th')) headers = rows.shift()
  const width = headers?.length ?? rows[0]?.length ?? 0
  if (rows.some(row => row.length !== width)) {
    throw new Error('Table: data rows must have the same number of cells as the header')
  }
  const inlines = rows.map(row => row.map(cell => {
    const value = (cell.props as { children?: React.ReactNode }).children
    return typeof value === 'boolean' ? String(value) : value
  }))
  const texts = inlines.map(row => row.map(cell => cellText(cell).trim()))
  const used = new Set<string>()
  const columns = Array.from({ length: width }, (_, index) => {
    const props = headers?.[index]?.props as HeaderProps | undefined
    const field = headerField(props, index, used)
    const type = props?.['data-type'] ?? infer(texts.map(row => row[index]), true)
    if (!Object.values(ColumnType).includes(type) || type === ColumnType.Custom || type === ColumnType.Enum) {
      throw new Error('Table: JSX header data-type must be a built-in scalar type')
    }
    const title = props?.children ?? `Column ${index + 1}`
    return resolveColumn<T>({ field: field as PathOf<T>, title }, type)
  })
  const data = texts.map(row => Object.fromEntries(columns.map(({ field, type }, index) => {
    const value = row[index]
    if (!value) return [field, null]
    switch (type) {
      case ColumnType.Number:
        if (!Number.isFinite(Number(value))) throw new Error('Table: invalid number in numeric column')
        return [field, Number(value)]
      case ColumnType.Boolean:
        if (!/^(true|false)$/i.test(value)) throw new Error('Table: invalid boolean in boolean column')
        return [field, value.toLowerCase() === 'true']
      default: return [field, value]
    }
  })) as T)
  return { columns, inlines, rows: data }
}
