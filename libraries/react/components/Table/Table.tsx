import * as React from 'react'
import { clone, deepEquals, get, set, sortBy } from '../../../utilities'
import type { PathOf } from '../../../utilities/types/PathOf'
import type { Mixin } from '../../types/Mixin'
import { Pin } from '../../types/Pin'
import { SortDirection } from '../../types/SortDirection'
import { TextAlign } from '../../types/TextAlign'
import { Editor } from '../Editor/Editor'
import { Cell } from './Cell'
import type { ColumnProps } from './Column'
import { Column, ColumnType } from './Column'
import { HeaderCell } from './HeaderCell'
import type { SelectionContextValue, TableKey, TableState } from './Selection'
import { SELECTION_COLUMN_WIDTH, SELECTION_FIELD, SelectionCell, SelectionContext, SelectionHeader } from './Selection'

import './Table.styles.ts'

/** Row input accepted by {@link Table}: a keyed map or any iterable of rows. */
export type TableRows<T> = Map<TableKey, T> | Iterable<T>

interface Props<T> {
  children?: React.ReactNode,
  className?: string,
  enableRowSelection?: boolean,
  /** Field to use as the unique row key. Defaults to `id`. */
  idField?: PathOf<T>,
  /** Backwards-compatible alias for {@link idField}. */
  keyField?: PathOf<T>,
  onStateChange?: (state: TableState) => void,
  selectedRows?: Iterable<TableKey>,
}

interface State<T> {
  definitions?: Map<PathOf<T>, ColumnProps<T, PathOf<T>>>,
  prevChildren?: React.ReactNode,
  states?: Map<PathOf<T>, Partial<ColumnProps<T, PathOf<T>>>>,
}

/**
 * Compare two column definitions without traversing ReactNode titles.
 *
 * `onKeyDown` is a Component-owned default rather than a column declaration;
 * `Component.defaultProps` creates it fresh on every read, so it must not make
 * an otherwise unchanged column look changed.
 * @param one - The next definition.
 * @param two - The previous definition.
 * @returns Whether every declared value is the same reference or primitive.
 */
function columnEquals(one: object, two: object): boolean {
  const keys = new Set([...Object.keys(one), ...Object.keys(two)])

  for (const key of keys) {
    if (key === 'onKeyDown') continue
    if (!(key in one) || !(key in two)) return false
    if ((one as Record<string, unknown>)[key] !== (two as Record<string, unknown>)[key]) return false
  }

  return true
}

export class Table<T extends object = { id: string }>
  extends Editor<TableRows<T>, HTMLTableElement, Props<T>, State<T>> {
  static displayName = 'Table'
  static Cell = Cell
  static Column = Column
  static ColumnType = ColumnType
  static HeaderCell = HeaderCell

  private columnCache = new WeakMap<object, ColumnProps<T, PathOf<T>>>()

  static get mixins(): Set<Mixin> {
    return super.mixins
  }

  static get defaultProps() {
    return {
      ...super.defaultProps,
      keyField: 'id',
    }
  }
  override get defaultState(): State<T> & Editor<TableRows<T>>['state'] {
    const base = super.defaultState
    return {
      ...base,
      current: this.toRows(base.current),
      definitions: new Map<PathOf<T>, ColumnProps<T, PathOf<T>>>(),
      prevChildren: null,
      states: new Map<PathOf<T>, Partial<ColumnProps<T, PathOf<T>>>>(),
    }
  }

  /**
   * The canonical keyed row map backing this table.
   * @returns The current rows keyed by {@link TableKey}.
   */
  override get current(): Map<TableKey, T> {
    const value = super.current
    return value instanceof Map ? value : this.toRows(value)
  }

  shouldComponentUpdate(nextProps: Props<T>, nextState: State<T>): boolean {
    if (nextProps.enableRowSelection !== this.props.enableRowSelection) return true
    if (nextProps.selectedRows !== this.props.selectedRows) return true
    if (nextProps.onStateChange !== this.props.onStateChange) return true
    return !deepEquals(this.props, nextProps) || !deepEquals(this.state, nextState)
  }

  /**
   * The field used to derive row keys for iterable inputs.
   * @returns The configured id field path.
   */
  private get idField(): PathOf<T> {
    return this.props.idField ?? this.props.keyField ?? ('id' as PathOf<T>)
  }

  private keyFor(row: T, index: number): TableKey {
    const field = this.idField
    const value = get(row, field)

    if (value === undefined) {
      if (this.props.enableRowSelection) {
        throw new Error(
          `Table: row ${index} has no "${String(field)}" value required for row selection`,
        )
      }
      return index
    }

    if (typeof value !== 'string' && typeof value !== 'number') {
      throw new Error(
        `Table: "${String(field)}" must resolve to a string or number (row ${index})`,
      )
    }

    return value
  }

  /**
   * Normalize any supported row input into the internal keyed map.
   * @param rows - A map, iterable, or undefined.
   * @returns The keyed row map.
   */
  private toRows(rows: TableRows<T> | undefined): Map<TableKey, T> {
    if (rows instanceof Map) return rows
    if (!rows) return new Map()

    const result = new Map<TableKey, T>()
    let index = 0
    for (const row of rows) {
      result.set(this.keyFor(row, index), row)
      index += 1
    }
    return result
  }

  private get selectionContext(): SelectionContextValue | null {
    if (!this.props.enableRowSelection) return null

    const { onStateChange, selectedRows } = this.props
    if (selectedRows === undefined || selectedRows === null) {
      throw new Error('Table: enableRowSelection requires selectedRows')
    }
    if (!onStateChange) {
      throw new Error('Table: enableRowSelection requires onStateChange')
    }

    return {
      onStateChange,
      rowKeys: Array.from(this.current.keys()),
      selectedRows: new Set(selectedRows),
    }
  }

  private get selectionColumn(): ColumnProps<T, PathOf<T>> {
    return {
      align: TextAlign.Center,
      field: SELECTION_FIELD as PathOf<T>,
      pin: Pin.Left,
      sortable: false,
      title: <SelectionHeader />,
      width: SELECTION_COLUMN_WIDTH,
    }
  }

  static getDerivedStateFromProps<T extends object>(nextProps: Props<T>, prevState: State<T>): State<T> {
    // Recompute definitions if children changed
    if (nextProps.children !== prevState.prevChildren) {
      const previousDefinitions = prevState.definitions ?? new Map<PathOf<T>, ColumnProps<T, PathOf<T>>>()
      const states = new Map(prevState.states ?? new Map<PathOf<T>, Partial<ColumnProps<T, PathOf<T>>>>())
      const definitions = new Map<PathOf<T>, ColumnProps<T, PathOf<T>>>()

      React.Children.toArray(nextProps.children)
        .filter(child => React.isValidElement(child))
        .forEach(child => {
          // Get the defaultProps from the component class
          const ComponentClass = child.type as typeof Column
          const defaultProps = ComponentClass.defaultProps || {}
          const childProps = child.props as ColumnProps<T, PathOf<T>>

          // Merge defaultProps with actual props
          const definition = {
            ...defaultProps,
            ...childProps,
          } as ColumnProps<T, PathOf<T>>
          const { field } = definition

          definitions.set(field, definition)
          const previous = previousDefinitions.get(field)
          const current = states.get(field)
          const unchanged = current !== undefined
            && previous !== undefined
            && columnEquals(definition, previous)

          /*
           * Sorting is table state, so a rerender preserves it while the
           * consumer's declaration is unchanged. When the consumer declares a
           * new sort direction, that declaration wins.
           */
          const preserveSort = previous !== undefined
            && current !== undefined
            && definition.sortDirection === previous.sortDirection
          const sortDirection = preserveSort && current ? current.sortDirection : definition.sortDirection

          /*
           * Reuse the previous state object for an unchanged declaration so
           * body cells keep stable column props during selection updates.
           */
          const nextState = unchanged && current && sortDirection === current.sortDirection
            ? current
            : { ...definition, sortDirection }

          states.set(field, nextState)
        })

      // Drop state for columns the consumer removed.
      for (const field of states.keys()) {
        if (!definitions.has(field)) states.delete(field)
      }

      return {
        definitions,
        prevChildren: nextProps.children,
        states,
      }
    }

    return null
  }

  /**
   * Commit an editor cell change back into the table's keyed row map.
   * @param value - The new cell value.
   * @param _field - The changed field name (from the editor callback).
   * @param editor - The cell editor instance that produced the change.
   */
  private handleCellChange = (value: unknown, _field: string, editor: unknown): void => {
    const cell = editor as Cell<T, PathOf<T>>
    const rowKey = cell.props.rowKey
    if (rowKey === undefined) return

    const data = this.current
    const row = data.get(rowKey)
    if (row === undefined) return

    const nextRow = clone(row)
    set(nextRow as object, cell.props.field, value)
    const next = clone(data)
    next.set(rowKey, nextRow)
    void this.handleChange(next)
  }

  private handleColumnChange = (change: ColumnProps<T, PathOf<T>>) => {
    const { states } = this.state
    const field = change.field
    const state = states.get(field)

    // If sort direction changed, clear other columns' sort directions
    if (state.sortDirection !== change.sortDirection) {
      states.forEach(column => {
        if (column.field === field) {
          column.sortDirection = change.sortDirection
        } else {
          column.sortDirection = null
        }
      })

      /*
       * Sorting mutates the existing column state, so cached column props must
       * be rebuilt before the next render sees the new direction.
       */
      this.columnCache = new WeakMap<object, ColumnProps<T, PathOf<T>>>()
      this.forceUpdate()
    }
  }

  get columns(): ColumnProps<T, PathOf<T>>[] {
    const { states = new Map() } = this.state

    const columns: ColumnProps<T, PathOf<T>>[] = []
    for (const [, state] of states) {
      let column = this.columnCache.get(state)

      if (!column) {
        column = { ...state } as ColumnProps<T, PathOf<T>>
        this.columnCache.set(state, column)
      }

      columns.push(column)
    }

    // Sort columns by pin priority: Left → Unpinned → Right
    return sortBy(columns, column => {
      switch (column.pin) {
        case Pin.Left: return 0
        case Pin.Right: return 2
        default: return 1
      }
    })
  }

  content(): React.ReactNode {
    const data = this.current
    const columns = this.columns
    const selectionEnabled = Boolean(this.props.enableRowSelection)
    const selectionColumn = this.selectionColumn
    const context = this.selectionContext

    if (!columns.length && !selectionEnabled) return null

    // Look for any column with a sort direction and sort accordingly
    const sortedColumn = columns.find(col => col.sortDirection)
    let displayData = Array.from(data.entries())
    if (sortedColumn) {
      displayData = sortBy(displayData, ([, row]) => (
        get<T>(row, sortedColumn.field) as string | number | boolean | Date
      ))
      if (sortedColumn.sortDirection === SortDirection.Desc) {
        displayData = displayData.reverse()
      }
    }

    const table = (
      <table>
        <thead>
          <tr key="header">
            {selectionEnabled && (
              <HeaderCell<T, PathOf<T>>
                key={SELECTION_FIELD}
                pin={Pin.Left}
                value={selectionColumn}
                onChange={this.handleColumnChange}
              />
            )}
            {columns.map(column => (
              <HeaderCell<T, PathOf<T>>
                key={column.field}
                pin={column.pin}
                value={column}
                onChange={this.handleColumnChange}
              />
            ))}
          </tr>
        </thead>
        <tbody>
          {displayData.map(([rowKey, row]) => (
            <tr key={rowKey} data-selected={context?.selectedRows.has(rowKey) ?? false}>
              {selectionEnabled && (
                <SelectionCell
                  key={SELECTION_FIELD}
                  pin={Pin.Left}
                  rowKey={rowKey}
                />
              )}
              {columns.map(props => {
                const { field, type } = props
                const value = get(row, field)

                return (
                  <Cell
                    key={field}
                    align={props.align}
                    column={props}
                    enum={props.enum}
                    field={field}
                    header={props.header}
                    pin={props.pin}
                    readOnly={this.props.readOnly}
                    row={row}
                    rowKey={rowKey}
                    type={type}
                    value={value}
                    onChange={this.handleCellChange}
                  />
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    )

    return context ? (
      <SelectionContext.Provider value={context}>
        {table}
      </SelectionContext.Provider>
    ) : table
  }
}
