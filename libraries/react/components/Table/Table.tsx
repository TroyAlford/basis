import * as React from 'react'
import { clone, deepEquals, get, set, sortBy } from '../../../utilities'
import type { PathOf } from '../../../utilities/types/PathOf'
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

interface ColumnState<T> {
  /** Effective column properties, including the table-managed sort direction. */
  column: ColumnProps<T, PathOf<T>>,
  /** Last consumer-declared direction, used to distinguish a new sort request. */
  declaredSortDirection: SortDirection | null | undefined,
}

interface State<T> {
  /** Normalized input used for controlled reads and uncontrolled dirty checks. */
  baseline: Map<TableKey, T>,
  /** Effective descriptors in declaration order, keyed by field. */
  columns: Map<PathOf<T>, ColumnState<T>>,
  /** Working rows for an uncontrolled table. */
  current: Map<TableKey, T>,
  /** Whether the last normalization required explicit row keys. */
  enableRowSelection?: boolean,
  /** Source of the normalized rows, retained to avoid consuming an iterator twice. */
  input?: TableRows<T>,
  /** Effective row key field used during normalization. */
  keyField?: PathOf<T>,
}

/**
 * Compare declared values by reference, including React titles and cell classes.
 * @param one - The next column.
 * @param two - The previous column.
 * @returns Whether the previous descriptor can be reused.
 */
function columnEquals(one: object, two: object): boolean {
  const keys = Object.keys(one)
  return keys.length === Object.keys(two).length && keys.every(key => (
    Object.hasOwn(two, key) && Object.is(one[key], two[key])
  ))
}

export class Table<T extends object = { id: string }>
  extends Editor<TableRows<T>, HTMLTableElement, Props<T>, State<T>> {
  static displayName = 'Table'
  static Cell = Cell
  static Column = Column
  static ColumnType = ColumnType
  static HeaderCell = HeaderCell

  static get defaultProps() {
    return {
      ...super.defaultProps,
      keyField: 'id',
    }
  }
  override get defaultState(): State<T> & Editor<TableRows<T>>['state'] {
    const base = super.defaultState
    const current = Table.toRows(this.props, base.current)
    return {
      ...base,
      baseline: current,
      columns: new Map(),
      current,
      enableRowSelection: this.props.enableRowSelection,
      input: base.current,
      keyField: this.props.idField ?? this.props.keyField,
    }
  }

  /**
   * The canonical keyed row map backing this table.
   * @returns The current rows keyed by {@link TableKey}.
   */
  override get current(): Map<TableKey, T> {
    return this.controlled ? this.state.baseline : this.state.current
  }

  /**
   * Normalize replacement rows before committing them through the Editor.
   * @param value - Complete map or iterable of rows.
   * @returns Completion of the uncontrolled replacement.
   */
  override replaceCurrent(value: TableRows<T>): Promise<void> {
    return super.replaceCurrent(this.controlled ? value : Table.toRows(this.props, value))
  }

  override get dirty(): boolean {
    return !this.controlled && !deepEquals(this.current, this.state.baseline)
  }

  shouldComponentUpdate(nextProps: Props<T>, nextState: State<T>): boolean {
    if (nextProps.enableRowSelection !== this.props.enableRowSelection) return true
    if (nextProps.selectedRows !== this.props.selectedRows) return true
    if (nextProps.onStateChange !== this.props.onStateChange) return true
    return !deepEquals(this.props, nextProps) || !deepEquals(this.state, nextState)
  }

  /**
   * Derive the row key from the configured field for iterable inputs.
   * @param props - Row key configuration.
   * @param row - Row to identify.
   * @param index - Fallback position for unkeyed rows.
   * @returns The row key.
   */
  private static keyFor<T extends object>(props: Props<T>, row: T, index: number): TableKey {
    const field = props.idField ?? props.keyField ?? ('id' as PathOf<T>)
    const value = get(row, field)

    if (value === undefined) {
      if (props.enableRowSelection) {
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
   * Derive the row key from the configured field for iterable inputs.
   * @param props - Row key configuration.
   * @param rows - A map, iterable, or undefined.
   * @returns The keyed row map.
   */
  private static toRows<T extends object>(props: Props<T>, rows: TableRows<T> | undefined): Map<TableKey, T> {
    if (rows instanceof Map) return rows
    if (!rows) return new Map()

    const result = new Map<TableKey, T>()
    let index = 0
    for (const row of rows) {
      result.set(Table.keyFor(props, row, index), row)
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

  /**
   * Reconcile the row input and column declarations. A changed declared sort
   * direction takes precedence over the table's current sort. Reuse unchanged
   * descriptors so selection updates do not rerender custom body cells.
   * @param props - Incoming table properties.
   * @param state - Previous table state.
   * @returns The normalized rows and effective columns.
   */
  static getDerivedStateFromProps<T extends object>(
    props: Props<T> & Editor<TableRows<T>>['props'],
    state: State<T>,
  ): State<T> {
    const input = props.value !== undefined ? props.value : props.initialValue
    const keyField = props.idField ?? props.keyField
    const { enableRowSelection } = props
    const sameInput = input === state.input
    const samePolicy = keyField === state.keyField && enableRowSelection === state.enableRowSelection
    // Re-key repeatable collections from their original rows, including duplicate keys.
    const oneShot = input && !(input instanceof Map || input instanceof Set || Array.isArray(input))
    const baseline = sameInput && samePolicy
      ? state.baseline
      : Table.toRows(props, sameInput && oneShot ? state.baseline.values() : input)
    const columns = new Map<PathOf<T>, ColumnState<T>>()
    React.Children.forEach(props.children, child => {
      if (!React.isValidElement<ColumnProps<T, PathOf<T>>>(child)) return
      const defaults = (child.type as typeof Column).defaultProps
      const declaration = { ...defaults, ...child.props }
      const { field, sortDirection: declaredSortDirection } = declaration
      const previous = state.columns.get(field)
      // An unchanged declaration leaves the table's active sort in place.
      const sameSort = previous && previous.declaredSortDirection === declaredSortDirection
      const sortDirection = sameSort
        ? previous.column.sortDirection
        : declaredSortDirection
      const column = { ...declaration, sortDirection }
      columns.set(field, sameSort && columnEquals(column, previous.column)
        ? previous
        : { column, declaredSortDirection })
    })
    return { ...state, baseline, columns, enableRowSelection, input, keyField }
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
    const next = new Map(data)
    next.set(rowKey, nextRow)
    void this.handleChange(next)
  }

  private handleColumnChange = (change: ColumnProps<T, PathOf<T>>) => {
    void this.setState(({ columns }) => {
      const next = new Map(columns)
      for (const [field, state] of columns) {
        const sortDirection = field === change.field ? change.sortDirection : null
        if (state.column.sortDirection !== sortDirection) {
          next.set(field, { ...state, column: { ...state.column, sortDirection } })
        }
      }
      return { columns: next }
    })
  }

  get columns(): ColumnProps<T, PathOf<T>>[] {
    const columns = Array.from(this.state.columns.values(), state => state.column)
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
