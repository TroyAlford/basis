import * as React from 'react'
import { clone } from '../../../utilities/functions/clone'
import { deepEquals } from '../../../utilities/functions/deepEquals'
import { get } from '../../../utilities/functions/get'
import { set } from '../../../utilities/functions/set'
import { sortBy } from '../../../utilities/functions/sortBy'
import type { RowFieldType } from '../../../utilities/query/RowPredicate'
import { compileRowPredicate } from '../../../utilities/query/RowPredicate'
import type { PathOf } from '../../../utilities/types/PathOf'
import { Gear } from '../../icons/Gear'
import { Search } from '../../icons/Search'
import { TriangleLeft } from '../../icons/TriangleLeft'
import { TriangleRight } from '../../icons/TriangleRight'
import type { IResponsive } from '../../mixins/Responsive'
import { Responsive } from '../../mixins/Responsive'
import { Intent } from '../../types/Intent'
import { Pin } from '../../types/Pin'
import { SortDirection } from '../../types/SortDirection'
import { TextAlign } from '../../types/TextAlign'
import { Button } from '../Button/Button'
import { Editor } from '../Editor/Editor'
import { enumOptions } from '../EnumEditor/EnumEditor'
import type { DialogHandle } from '../OverlayProvider/Dialog'
import { Dialog } from '../OverlayProvider/Dialog'
import { TextEditor } from '../TextEditor/TextEditor'
import { Toolbar } from '../Toolbar/Toolbar'
import { Cell } from './Cell'
import type { ColumnProps } from './Column'
import { Column, columnDefaults, ColumnType } from './Column'
import { HeaderCell } from './HeaderCell'
import type { SelectionContextValue, TableKey, TableState } from './Selection'
import { SELECTION_COLUMN_WIDTH, SELECTION_FIELD, SelectionCell, SelectionContext, SelectionHeader } from './Selection'
import type { AuthoredTable } from './TableData'
import { authoredTable, cellText, dataColumns, queryFields } from './TableData'
import type { TableConfiguration } from './TableSettings'
import { TableSettings } from './TableSettings'

import './Table.styles.ts'

/** Row input accepted by {@link Table}: a keyed map or any iterable of rows. */
export type TableRows<T> = Map<TableKey, T> | Iterable<T>

interface Props<T> extends Pick<IResponsive, 'breakpoints'> {
  children?: React.ReactNode,
  className?: string,
  /** Optional declarative columns for data rows; omitted columns are inferred. */
  columns?: readonly ColumnProps<T, PathOf<T>>[],
  /** Read-only data rows; equivalent to authored JSX rows after normalization. */
  data?: TableRows<T>,
  enableRowSelection?: boolean,
  /** Field to use as the unique row key. Defaults to `id` except for unkeyed, non-selectable JSX rows. */
  idField?: PathOf<T>,
  /** Backwards-compatible alias for {@link idField}. */
  keyField?: PathOf<T>,
  onStateChange?: (state: TableState) => void,
  /** Optional positive page size; when omitted the entire matching collection is shown. */
  pageSize?: number,
  /** Enable container-local cards and the sort/filter toolbar. Defaults on for authored tables. */
  responsive?: boolean,
  selectedRows?: Iterable<TableKey>,
}

/** The local collection envelope uses the same counts as a Basis collection query. */
interface TablePage<T> {
  $matched: number,
  $total: number,
  diagnostic?: string,
  items: [TableKey, T][],
  offset: number,
}

interface ColumnState<T> {
  /** Effective column properties, including the table-managed sort direction. */
  column: ColumnProps<T, PathOf<T>>,
  /** Last consumer-declared direction, used to distinguish a new sort request. */
  declaredSortDirection: SortDirection | null | undefined,
}

interface State<T extends object> {
  /** The parsed JSX input; reused across interaction state changes. */
  authored?: AuthoredTable<T>,
  authoredChildren?: React.ReactNode,
  /** Normalized input used for controlled reads and uncontrolled dirty checks. */
  baseline: Map<TableKey, T>,
  /** Effective descriptors in declaration order, keyed by field. */
  columns: Map<PathOf<T>, ColumnState<T>>,
  /** Working rows for an uncontrolled table. */
  current: Map<TableKey, T>,
  /** The last column declaration array; inference is not repeated for UI state changes. */
  declaredColumns?: Props<T>['columns'],
  /** Whether the last normalization required explicit row keys. */
  enableRowSelection?: boolean,
  /** The query schema derived from the same column and row source. */
  fields: ReadonlyMap<string, RowFieldType>,
  /** Source of the normalized rows, retained to avoid consuming an iterator twice. */
  input?: TableRows<T>,
  /** Effective row key field used during normalization. */
  keyField?: PathOf<T> | null,
  offset: number,
  pageSize?: number,
  predicate: string,
  /** Working row source from which the current query schema was derived. */
  queryRows?: Map<TableKey, T>,
  search: string,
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
  static get mixins() { return super.mixins.add(Responsive) }
  static Cell = Cell
  static Column = Column
  static ColumnType = ColumnType
  static HeaderCell = HeaderCell

  override get defaultState(): State<T> & Editor<TableRows<T>>['state'] {
    const base = super.defaultState
    const current = Table.toRows(this.props, base.current)
    return {
      ...base,
      baseline: current,
      columns: new Map(),
      current,
      enableRowSelection: this.props.enableRowSelection,
      fields: new Map(),
      input: base.current,
      keyField: this.props.idField ?? this.props.keyField,
      offset: 0,
      predicate: '',
      search: '',
    }
  }

  private settings?: DialogHandle<boolean>

  override get controlled(): boolean {
    return super.controlled || this.props.data !== undefined || this.state.authored !== undefined
  }

  private get responsive(): boolean {
    return this.props.responsive ?? (this.props.data !== undefined || this.state.authored !== undefined)
  }

  private get interactive(): boolean {
    return this.responsive || this.props.pageSize !== undefined
  }

  override get attributes() {
    const readOnly = this.props.readOnly || this.props.data !== undefined || this.state.authored !== undefined
    return {
      ...super.attributes,
      'aria-readonly': readOnly ? 'true' : 'false',
      'data-interactive': this.interactive ? 'true' : undefined,
      'data-responsive': this.responsive ? 'true' : undefined,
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
    if (this.controlled) return super.replaceCurrent(value)
    const rows = Table.toRows(this.props, value)
    void this.setState({ offset: 0 }, this.scrollToStart)
    return super.replaceCurrent(rows)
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
   * @param field - The effective identity field or null for positional keys.
   * @returns The row key.
   */
  private static keyFor<T extends object>(
    props: Props<T>,
    row: T,
    index: number,
    field: PathOf<T> | null,
  ): TableKey {
    if (field === null) return index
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
   * @param keyField - Effective identity field (null for positional JSX keys).
   * @returns The keyed row map.
   */
  private static toRows<T extends object>(
    props: Props<T>,
    rows: TableRows<T> | undefined,
    keyField: PathOf<T> | null = props.idField ?? props.keyField ?? ('id' as PathOf<T>),
  ): Map<TableKey, T> {
    if (rows instanceof Map) return rows
    if (!rows) return new Map()

    const result = new Map<TableKey, T>()
    let index = 0
    for (const row of rows) {
      const key = Table.keyFor(props, row, index, keyField)
      if (props.data !== undefined && result.has(key)) throw new Error('Table: data row keys must be unique')
      result.set(key, row)
      index += 1
    }
    return result
  }

  private selectionContext(rowKeys: readonly TableKey[]): SelectionContextValue | null {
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
      rowKeys,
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
    const authored = props.children === state.authoredChildren
      ? state.authored
      : authoredTable<T>(props.children)
    const explicitRows = props.data !== undefined || props.value !== undefined || props.initialValue !== undefined
    if (authored && (explicitRows || props.columns)) {
      throw new Error('Table: choose JSX rows or data rows, not both')
    }
    if (props.data !== undefined && (props.value !== undefined || props.initialValue !== undefined)) {
      throw new Error('Table: data cannot be combined with value or initialValue')
    }
    const input = authored?.rows ?? props.data ?? (props.value !== undefined ? props.value : props.initialValue)
    const { enableRowSelection } = props
    // An ordinary JSX header named ID is data, not an identity declaration.
    const keyField = props.idField ?? props.keyField ?? (authored && !enableRowSelection ? null : undefined)
    const sameInput = input === state.input
    const samePolicy = keyField === state.keyField && enableRowSelection === state.enableRowSelection
    // Re-key repeatable collections from their original rows, including duplicate keys.
    const oneShot = input && !(input instanceof Map || input instanceof Set || Array.isArray(input))
    const baseline = sameInput && samePolicy
      ? state.baseline
      : Table.toRows(props, sameInput && oneShot ? state.baseline.values() : input, keyField)
    if (authored && baseline.size !== authored.rows.length) throw new Error('Table: authored row keys must be unique')
    let { columns, fields } = state
    const sourceChanged = baseline !== state.baseline
    const queryRows = authored || props.data !== undefined || props.value !== undefined ? baseline : state.current
    const rowsChanged = queryRows !== state.queryRows
    const declarationsChanged = props.children !== state.authoredChildren || props.columns !== state.declaredColumns
    if (declarationsChanged || (rowsChanged && (props.columns || props.data !== undefined))) {
      columns = new Map<PathOf<T>, ColumnState<T>>()
      const declarations: ColumnProps<T, PathOf<T>>[] = []
      if (authored) declarations.push(...authored.columns)
      else if (props.columns || (props.data !== undefined && !React.Children.count(props.children))) {
        declarations.push(...dataColumns(queryRows.values(), props.columns))
      } else React.Children.forEach(props.children, child => {
        if (!React.isValidElement<ColumnProps<T, PathOf<T>>>(child)) return
        const defaults = (child.type as typeof Column).defaultProps
        declarations.push({ ...defaults, ...child.props })
      })
      for (const declaration of declarations) {
        const { field, sortDirection: declaredSortDirection } = declaration
        if (columns.has(field)) throw new Error(`Table: duplicate column field "${String(field)}"`)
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
      }
    }
    if (rowsChanged || declarationsChanged) {
      fields = queryFields(Array.from(columns.values(), entry => entry.column), queryRows.values())
    }
    return {
      ...state,
      authored,
      authoredChildren: props.children,
      baseline,
      columns,
      declaredColumns: props.columns,
      enableRowSelection,
      fields,
      input,
      keyField,
      offset: sourceChanged || declarationsChanged || state.pageSize !== props.pageSize ? 0 : state.offset,
      pageSize: props.pageSize,
      queryRows,
    }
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

  private scrollToStart = (): void => {
    const body = this.rootNode?.querySelector<HTMLElement>(':scope > .scroll')
    if (body) body.scrollTop = 0
  }

  private handleColumnChange = (change: ColumnProps<T, PathOf<T>>) => {
    this.applyConfiguration({
      predicate: this.state.predicate,
      sortDirection: change.sortDirection ?? SortDirection.Asc,
      sortField: change.sortDirection ? String(change.field) : null,
    })
  }

  private applyConfiguration = (configuration: TableConfiguration): void => {
    void this.setState(({ columns }) => {
      let next = columns
      for (const [field, state] of columns) {
        const sortDirection = String(field) === configuration.sortField ? configuration.sortDirection : null
        if (state.column.sortDirection !== sortDirection) {
          if (next === columns) next = new Map(columns)
          next.set(field, { ...state, column: { ...state.column, sortDirection } })
        }
      }
      return { columns: next, offset: 0, predicate: configuration.predicate }
    }, this.scrollToStart)
  }

  private settingsContent(): React.ReactNode {
    const columns = this.columns
    const sorted = columns.find(column => column.sortDirection)
    return (
      <TableSettings
        diagnostic={this.predicateResult.diagnostic}
        columns={columns.map(column => ({
          field: String(column.field),
          label: this.columnLabel(column),
          sortBy: column.sortBy ?? columnDefaults(column.type ?? ColumnType.Text).sortBy,
          sortable: Boolean(column.sortable),
          type: this.state.fields.get(String(column.field)),
        }))}
        value={{
          predicate: this.state.predicate,
          sortDirection: sorted?.sortDirection ?? SortDirection.Asc,
          sortField: sorted ? String(sorted.field) : null,
        }}
        onChange={this.applyConfiguration}
      />
    )
  }

  private openSettings = (): void => {
    if (this.settings) return
    const handle = Dialog.open({
      buttons: [{ intent: Intent.Primary, label: 'Done', value: true }],
      content: this.settingsContent(),
      title: 'Table settings',
    })
    this.settings = handle
    void handle.finally(() => {
      if (this.settings === handle) this.settings = undefined
    })
  }

  override componentDidUpdate(previous: Readonly<typeof this.props>, state: Readonly<typeof this.state>): void {
    super.componentDidUpdate(previous, state)
    if (state.queryRows !== this.state.queryRows && this.state.offset > 0) {
      const { offset } = this.page(this.columns)
      if (offset !== this.state.offset) void this.setState({ offset }, this.scrollToStart)
    }
    if (this.settings && (state.columns !== this.state.columns || state.fields !== this.state.fields
      || state.predicate !== this.state.predicate)) {
      this.settings.update({ content: this.settingsContent() })
    }
  }

  override componentWillUnmount(): void {
    void this.settings?.dismiss()
    this.settings = undefined
    super.componentWillUnmount()
  }

  get columns(): ColumnProps<T, PathOf<T>>[] {
    const columns = Array.from(this.state.columns.values(), entry => entry.column)
    // Sort columns by pin priority: Left → Unpinned → Right
    return sortBy(columns, column => {
      switch (column.pin) {
        case Pin.Left: return 0
        case Pin.Right: return 2
        default: return 1
      }
    })
  }

  private columnLabel(column: ColumnProps<T, PathOf<T>>): string {
    return cellText(column.title).trim() || String(column.field)
  }

  private filterText(row: T, column: ColumnProps<T, PathOf<T>>): string {
    const value = get(row, column.field)
    if (column.type === ColumnType.Enum) {
      const name = enumOptions(column.enum ?? {}).find(option => value === option.value)?.name
      if (name !== undefined) return name
    }
    return value == null ? '' : String(value)
  }

  private matchesSearch(row: T, columns: ColumnProps<T, PathOf<T>>[]): boolean {
    if (!this.interactive) return true
    const query = this.state.search.trim().toLowerCase()
    return !query || columns.some(column => this.filterText(row, column).toLowerCase().includes(query))
  }

  private toolbar(columns: ColumnProps<T, PathOf<T>>[], page: TablePage<T>): React.ReactNode {
    const pageSize = this.props.pageSize
    const count = this.props.pageSize
      ? `${page.$matched ? page.offset + 1 : 0}–${page.offset + page.items.length} of ${page.$matched}`
      : String(page.$matched)
    const total = page.$total !== page.$matched ? ` (of ${page.$total} total)` : ''
    const rowCount = pageSize ? `${count}${total}` : `${count}${total} rows`
    return (
      <div className="controls">
        <Toolbar wrap aria-label="Table controls">
          <TextEditor
            className="search"
            data-toolbar-grow=""
            label="Search rows"
            placeholder="Search…"
            prefix={<Search aria-hidden="true" />}
            selectOnFocus={false}
            value={this.state.search}
            onChange={search => this.setState({ offset: 0, search }, this.scrollToStart)}
          />
          <Button
            aria-label="Table settings"
            className="settings"
            data-active={!!this.state.predicate || columns.some(column => column.sortDirection)}
            title="Table settings"
            onActivate={this.openSettings}
          >
            <Gear aria-hidden="true" />
          </Button>
          {this.props.enableRowSelection && this.responsive && (
            <div className="selection"><SelectionHeader /></div>
          )}
          <Toolbar.Group className="page" data-toolbar-end="">
            <small aria-live="polite" className="count">{rowCount}</small>
            {pageSize !== undefined && (
              <>
                <Button
                  aria-label="Previous page"
                  disabled={page.offset === 0}
                  onActivate={() => this.setState({ offset: Math.max(0, page.offset - pageSize) }, this.scrollToStart)}
                >
                  <TriangleLeft filled aria-hidden="true" />
                </Button>
                <Button
                  aria-label="Next page"
                  disabled={page.offset + page.items.length >= page.$matched}
                  onActivate={() => this.setState({ offset: page.offset + pageSize }, this.scrollToStart)}
                >
                  <TriangleRight filled aria-hidden="true" />
                </Button>
              </>
            )}
          </Toolbar.Group>
        </Toolbar>
        {page.diagnostic && <small role="alert">{page.diagnostic}</small>}
      </div>
    )
  }

  private sortKey(row: T, column: ColumnProps<T, PathOf<T>>): string | number | boolean | Date | undefined {
    const value = get(row, column.field)
    if (value === null || value === undefined || value === '') return undefined
    if (column.type === ColumnType.Enum) return this.filterText(row, column)
    if (!column.type || column.type === ColumnType.Custom) return value as string | number | boolean | Date
    switch (column.type) {
      case ColumnType.Number: return Number.isFinite(Number(value)) ? Number(value) : undefined
      case ColumnType.Boolean: return value === true || value === 'true'
      case ColumnType.Date:
      case ColumnType.DateTime: {
        const time = new Date(value as string).getTime()
        return Number.isFinite(time) ? time : undefined
      }
      default: return String(value)
    }
  }

  private compiled?: {
    diagnostic?: string,
    fields: ReadonlyMap<string, RowFieldType>,
    matches?: (row: object) => boolean,
    source: string,
  }

  private get predicateResult() {
    const { fields, predicate: source } = this.state
    if (this.compiled?.fields === fields && this.compiled.source === source) return this.compiled
    try {
      this.compiled = { fields, matches: compileRowPredicate(source, fields), source }
    } catch (error) {
      this.compiled = { diagnostic: error instanceof Error ? error.message : String(error), fields, source }
    }
    return this.compiled
  }

  private page(columns: ColumnProps<T, PathOf<T>>[]): TablePage<T> {
    const data = this.current
    const sortedColumn = columns.find(col => col.sortDirection)
    const { diagnostic, matches } = this.interactive
      ? this.predicateResult
      : { diagnostic: undefined, matches: undefined }
    let items = diagnostic ? [] : Array.from(data.entries()).filter(([, row]) => (
      this.matchesSearch(row, columns) && (!matches || matches(row))
    ))
    if (sortedColumn) {
      const direction = sortedColumn.sortDirection === SortDirection.Desc ? -1 : 1
      items = items.map(item => ({ item, key: this.sortKey(item[1], sortedColumn) })).sort((a, b) => {
        if (a.key === undefined) return b.key === undefined ? 0 : 1
        if (b.key === undefined) return -1
        return a.key < b.key ? -direction : a.key > b.key ? direction : 0
      }).map(({ item }) => item)
    }
    const $matched = items.length
    const $total = data.size
    const limit = this.props.pageSize
    if (limit === undefined) return { $matched, $total, diagnostic, items, offset: 0 }
    if (!Number.isInteger(limit) || limit <= 0) throw new RangeError('Table: pageSize must be a positive integer')
    const offset = Math.min(Math.floor(Math.max(0, $matched - 1) / limit) * limit, this.state.offset)
    return { $matched, $total, diagnostic, items: items.slice(offset, offset + limit), offset }
  }

  content(): React.ReactNode {
    const columns = this.columns
    const selectionEnabled = Boolean(this.props.enableRowSelection)
    const selectionColumn = this.selectionColumn
    const responsive = this.responsive

    if (!columns.length && !selectionEnabled) return null
    const page = this.page(columns)
    const context = this.selectionContext(page.items.map(([rowKey]) => rowKey))
    const cardTitle = columns.find(column => column.header)?.field ?? columns[0]?.field
    const authored = this.state.authored

    const table = (
      <table role={responsive ? 'table' : undefined}>
        <thead role={responsive ? 'rowgroup' : undefined}>
          <tr key="header" role={responsive ? 'row' : undefined}>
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
        <tbody role={responsive ? 'rowgroup' : undefined}>
          {page.items.map(([rowKey, row]) => (
            <tr
              key={rowKey}
              data-selected={context?.selectedRows.has(rowKey) ?? false}
              role={responsive ? 'row' : undefined}
            >
              {selectionEnabled && (
                <SelectionCell key={SELECTION_FIELD} pin={Pin.Left} rowKey={rowKey} />
              )}
              {columns.map(props => {
                const { field, type } = props
                const value = get(row, field)
                const displayValue = authored?.inlines.get(row)?.get(field)
                return (
                  <Cell
                    key={field}
                    align={props.align}
                    cardLabel={responsive ? this.columnLabel(props) : undefined}
                    cardTitle={responsive && cardTitle === field}
                    column={props}
                    displayValue={authored ? { content: displayValue } : undefined}
                    enum={props.enum}
                    field={field}
                    header={props.header}
                    pin={props.pin}
                    readOnly={this.props.readOnly || this.props.data !== undefined || authored !== undefined}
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
    const result = this.interactive ? (
      <>
        {this.toolbar(columns, page)}
        <div className="scroll">{table}</div>
      </>
    ) : table
    return context ? <SelectionContext.Provider value={context}>{result}</SelectionContext.Provider> : result
  }
}
