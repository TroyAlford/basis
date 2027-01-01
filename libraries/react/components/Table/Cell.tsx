import * as React from 'react'
import { get } from '../../../utilities/functions/get'
import type { PathOf } from '../../../utilities/types/PathOf'
import type { TypeAt } from '../../../utilities/types/TypeAt'
import type { IPinnable } from '../../mixins/Pinnable'
import { Pinnable } from '../../mixins/Pinnable'
import type { Mixin } from '../../types/Mixin'
import type { TextAlign } from '../../types/TextAlign'
import { CheckboxEditor } from '../CheckboxEditor/CheckboxEditor.tsx'
import { Editor } from '../Editor/Editor'
import { EnumEditor } from '../EnumEditor/EnumEditor'
import { NumberEditor } from '../NumberEditor/NumberEditor'
import { TextEditor } from '../TextEditor/TextEditor'
import type { CellProps, ColumnProps } from './Column'
import { ColumnType } from './Column'
import type { TableKey } from './Selection'

import './Cell.styles.ts'

type Props<TRow, TField extends PathOf<TRow> = PathOf<TRow>> = {
  align?: TextAlign,
  cardLabel?: string,
  cardTitle?: boolean,
  column: ColumnProps<TRow, TField>,
  displayValue?: { content: React.ReactNode },
  enum?: Record<string, string | number>,
  field: TField,
  header?: boolean,
  onChange?: (value: unknown, field: string, editor: unknown) => void,
  readOnly?: boolean,
  row: TRow,
  rowKey?: TableKey,
  type?: ColumnType,
  value?: unknown,
} & IPinnable

export class Cell<TRow, TField extends PathOf<TRow> = PathOf<TRow>>
  extends Editor<unknown, HTMLTableCellElement, Props<TRow, TField>> {
  static displayName = 'Table.Cell'
  static get mixins(): Set<Mixin> {
    return super.mixins.add(Pinnable)
  }

  get attributes() {
    const { cardLabel, column, displayValue, readOnly } = this.props
    const value = this.current
    const blank = value === null || value === undefined || value === ''
    const hasInline = React.Children.toArray(displayValue?.content)
      .some(child => typeof child !== 'string' || child.trim())
    const cardWidth = typeof column.width === 'number' ? `${column.width}px` : column.width ?? 'auto'
    return {
      ...super.attributes,
      'data-align': this.props.align,
      'data-card-title': this.props.cardTitle ? 'true' : undefined,
      'data-empty': cardLabel !== undefined && readOnly && !column.component && blank && !hasInline
        ? 'true'
        : undefined,
      'data-field': this.props.field,
      'data-type': this.props.type,
      'role': this.props.cardLabel !== undefined ? (this.props.header ? 'rowheader' : 'cell') : undefined,
      'style': this.props.cardLabel !== undefined ? {
        '--basis-table-column-width': cardWidth,
      } : {
        minWidth: this.props.column.width ?? undefined,
        width: this.props.column.width ?? '100%',
      },
    }
  }

  get tag(): keyof React.JSX.IntrinsicElements {
    return this.props.header ? 'th' : 'td'
  }

  get current(): unknown {
    const { field, row, value } = this.props
    // If value is provided directly, use it; otherwise extract from row
    return value !== undefined ? value : get(row, field)
  }

  content(): React.ReactNode {
    const value = this.props.displayValue ? this.props.displayValue.content : this.renderValue()
    if (this.props.cardLabel === undefined) return value
    return (
      <>
        <span className="card-label">{this.props.cardLabel}</span>
        <div className="card-value">{value}</div>
      </>
    )
  }

  private renderValue(): React.ReactNode {
    const { column, field, readOnly, row, type = ColumnType.Text } = this.props
    const value = this.current

    if (column.component) {
      /*
       * Class cells are accepted through a constructor constraint rather than
       * `React.ComponentType`, so the declared value narrows to the public cell
       * contract at this single rendering boundary.
       */
      const TComponent = column.component as React.ComponentType<
        CellProps<TypeAt<TRow, TField>, TRow, TField>
      >
      return super.content(
        <TComponent
          column={column}
          field={field}
          row={row}
          value={value as TypeAt<TRow, TField>}
        />,
      )
    }

    switch (type) {
      case ColumnType.Number:
        return super.content(
          <NumberEditor
            field={field}
            readOnly={readOnly}
            value={value as number}
            onChange={this.handleChange}
          />,
        )

      case ColumnType.Boolean:
        return super.content(
          <CheckboxEditor
            field={field}
            readOnly={readOnly}
            value={value as boolean}
            onChange={this.handleChange}
          />,
        )

      case ColumnType.Enum:
        return super.content(
          <EnumEditor
            enum={this.props.enum}
            field={field}
            readOnly={readOnly}
            value={value as string | number}
            onChange={this.handleChange}
          />,
        )

      case ColumnType.DateTime:
        return super.content(
          value
            ? new Date(value as string).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
            : '',
        )

      case ColumnType.Date: {
        // Date-only values are calendar dates, not local timestamps.
        const dateOnly = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
        return super.content(
          value
            ? new Date(value as string).toLocaleDateString(undefined, dateOnly ? { timeZone: 'UTC' } : undefined)
            : '',
        )
      }

      case ColumnType.Text:
      default:
        return super.content(
          <TextEditor
            field={field}
            readOnly={readOnly}
            value={value as string}
            onChange={this.handleChange}
          />,
        )
    }
  }
}
