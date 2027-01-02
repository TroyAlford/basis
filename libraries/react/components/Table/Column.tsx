import * as React from 'react'
import type { TypeAt } from '../../../utilities'
import type { PathOf } from '../../../utilities/types/PathOf'
import { Pin } from '../../types/Pin'
import { SortBy } from '../../types/SortBy'
import type { SortDirection } from '../../types/SortDirection'
import { TextAlign } from '../../types/TextAlign'
import { Component } from '../Component/Component'
import type { CellClassValueOf, CellComponent, ColumnDeclaration, ColumnFactory, ComponentColumnDeclaration, CustomColumnDeclaration, ValueCompatible } from './CellContent'

export enum ColumnType {
  Boolean = 'boolean',
  Custom = 'custom',
  Date = 'date',
  DateTime = 'datetime',
  Enum = 'enum',
  Number = 'number',
  Text = 'text',
}

/**
 * Defaults shared by typed column factories and inferred data columns.
 * @param type - Column value type.
 * @returns Default alignment and sorting presentation.
 */
export function columnDefaults(type: ColumnType): { align: TextAlign, sortBy: SortBy } {
  switch (type) {
    case ColumnType.Number: return { align: TextAlign.Right, sortBy: SortBy.Value }
    case ColumnType.Boolean:
    case ColumnType.Date:
    case ColumnType.DateTime: return { align: TextAlign.Center, sortBy: SortBy.Value }
    default: return { align: TextAlign.Left, sortBy: SortBy.Name }
  }
}

export interface CellProps<T, R = unknown, F extends PathOf<R> = PathOf<R>> {
  column: ColumnProps<R, F>,
  field: F,
  row: R,
  value: T,
}

export interface ColumnProps<TRow = unknown, TField extends PathOf<TRow> = PathOf<TRow>> {
  align?: TextAlign,
  component?: CellComponent<TRow, TField>,
  enum?: Record<string, string | number>,
  field: TField,
  header?: boolean,
  pin?: Pin,
  sortBy?: SortBy,
  sortDirection?: SortDirection | null,
  sortable?: boolean,
  title?: React.ReactNode,
  type?: ColumnType,
  width?: string | number,
}

export class Column<TRow, TField extends PathOf<TRow> = PathOf<TRow>>
  extends Component<ColumnProps<TRow, TField>> {
  static displayName = 'Table.Column'

  override get attributes() {
    const attributes = { ...super.attributes } as Record<string, unknown>
    delete attributes.title
    return attributes
  }

  static get defaultProps() {
    return {
      ...super.defaultProps,
      pin: Pin.Unpinned,
      sortDirection: null,
      sortable: true,
      width: 'auto',
    }
  }

  private static builtin<Type extends ColumnType>(type: Type) {
    return <
      Row extends object,
      Field extends PathOf<Row>,
      C extends CellComponent<Row, Field> = CellComponent<Row, Field>,
    >(declaration: Type extends ColumnType.Custom
      ? CustomColumnDeclaration<Row, Field, C>
      : ComponentColumnDeclaration<Row, Field, C>) => (
      <Column<Row, Field>
        {...Column.defaultProps}
        {...columnDefaults(type)}
        {...declaration}
        type={type}
      />
    )
  }

  static Boolean = Column.builtin(ColumnType.Boolean)
  static Date = Column.builtin(ColumnType.Date)
  static DateTime = Column.builtin(ColumnType.DateTime)
  static Enum = Column.builtin(ColumnType.Enum)
  static Number = Column.builtin(ColumnType.Number)
  static Text = Column.builtin(ColumnType.Text)
  static Custom = Column.builtin(ColumnType.Custom)

  /**
   * Create a reusable custom column factory with its cell component and defaults
   * already bound. Register it once with {@link TypedTable.extend} and call it
   * with only the field and per-use options.
   * @param component - The cell component, usually a {@link CellContent} subclass.
   * @param defaults - Column options applied before each per-use declaration.
   * @returns A row-bound column factory.
   */
  static custom<
    TRow extends object,
    C extends CellComponent<TRow, PathOf<TRow>> = CellComponent<TRow, PathOf<TRow>>,
  >(
    component: C & CellComponent<TRow, PathOf<TRow>>,
    defaults: Partial<Omit<ColumnProps<TRow>, 'component' | 'field' | 'type'>> = {},
  ): ColumnFactory<TRow, CellClassValueOf<C>> {
    const factory = <TColumnField extends PathOf<TRow>>(
      declaration: ColumnDeclaration<TRow, TColumnField>
        & ValueCompatible<TypeAt<TRow, TColumnField>, CellClassValueOf<C>>,
    ) => Column.Custom<TRow, TColumnField>({
      ...defaults,
      ...declaration,
      component: component as CellComponent<TRow, TColumnField>,
    })

    return factory as ColumnFactory<TRow, CellClassValueOf<C>>
  }

  /*
   * This component doesn't render anything directly
   * It's used by Table to extract column configuration
   */
  content(): React.ReactNode { return null }
}
