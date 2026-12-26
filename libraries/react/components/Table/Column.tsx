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

  private static builtin<Type extends ColumnType>(type: Type, align: TextAlign, sortBy: SortBy) {
    return <
      Row extends object,
      Field extends PathOf<Row>,
      C extends CellComponent<Row, Field> = CellComponent<Row, Field>,
    >(declaration: Type extends ColumnType.Custom
      ? CustomColumnDeclaration<Row, Field, C>
      : ComponentColumnDeclaration<Row, Field, C>) => (
      <Column<Row, Field>
        {...Column.defaultProps}
        align={align}
        sortBy={sortBy}
        {...declaration}
        type={type}
      />
    )
  }

  static Boolean = Column.builtin(ColumnType.Boolean, TextAlign.Center, SortBy.Value)
  static Date = Column.builtin(ColumnType.Date, TextAlign.Center, SortBy.Value)
  static DateTime = Column.builtin(ColumnType.DateTime, TextAlign.Center, SortBy.Value)
  static Enum = Column.builtin(ColumnType.Enum, TextAlign.Left, SortBy.Name)
  static Number = Column.builtin(ColumnType.Number, TextAlign.Right, SortBy.Value)
  static Text = Column.builtin(ColumnType.Text, TextAlign.Left, SortBy.Name)
  static Custom = Column.builtin(ColumnType.Custom, TextAlign.Left, SortBy.Name)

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
