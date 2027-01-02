import * as React from 'react'
import type { RowFieldType } from '../../../utilities/query/RowPredicate'
import { compileRowPredicate } from '../../../utilities/query/RowPredicate'
import { Sort } from '../../icons/Sort'
import { TriangleDown } from '../../icons/TriangleDown'
import { Orientation } from '../../types/Orientation'
import { SortBy } from '../../types/SortBy'
import { SortDirection } from '../../types/SortDirection'
import { Button } from '../Button/Button'
import { DropdownMenu } from '../DropdownMenu/DropdownMenu'
import { Editor } from '../Editor/Editor'
import { OptionGroup } from '../OptionGroup/OptionGroup'
import { TextEditor } from '../TextEditor/TextEditor'

/** Table-local query settings, independent of its row storage or layout. */
export interface TableConfiguration {
  predicate: string,
  sortDirection: SortDirection,
  sortField: string | null,
}

/** Column descriptors for the table configuration panel. */
export interface TableConfigurationColumn {
  field: string,
  label: string,
  sortBy: SortBy,
  sortable: boolean,
  type: RowFieldType,
}

/** Live editor for the table's query settings; the managed Dialog owns its chrome. */
export class TableSettings extends Editor<TableConfiguration, HTMLDivElement, {
  columns: readonly TableConfigurationColumn[],
}> {
  static displayName = 'TableSettings'

  private get diagnostic(): string | undefined {
    try {
      const fields = new Map(this.props.columns.map(column => [column.field, column.type]))
      compileRowPredicate(this.current.predicate, fields)
      return undefined
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }

  content(): React.ReactNode {
    const columns = this.props.columns.filter(column => column.sortable)
    const selected = columns.find(column => column.field === this.current.sortField)
    const { predicate, sortDirection } = this.current
    const iconType = selected?.sortBy ?? SortBy.None
    const diagnostic = this.diagnostic
    return (
      <>
        {columns.length > 0 && (
          <div className="settings-section">
            <strong>Sort by</strong>
            <DropdownMenu
              className="table-sort"
              trigger={(
                <>
                  <Sort direction={sortDirection} sortBy={iconType} title="Sort field:" />
                  {selected?.label ?? 'None'}
                  <TriangleDown filled aria-hidden="true" className="sort-caret" />
                </>
              )}
            >
              <DropdownMenu.Item
                aria-checked={!selected}
                role="menuitemradio"
                onActivate={() => this.handleField(null, 'sortField')}
              >None
              </DropdownMenu.Item>
              {columns.map(column => (
                <DropdownMenu.Item
                  key={column.field}
                  aria-checked={selected?.field === column.field}
                  role="menuitemradio"
                  onActivate={() => this.handleField(column.field, 'sortField')}
                >
                  {column.label}
                </DropdownMenu.Item>
              ))}
            </DropdownMenu>
            {selected && (
              <OptionGroup<SortDirection>
                field="sortDirection"
                label="Sort direction"
                orientation={Orientation.Horizontal}
                value={sortDirection}
                onChange={value => !Array.isArray(value) && this.handleField(value, 'sortDirection')}
              >
                <OptionGroup.Option data={SortDirection.Asc}><Sort aria-hidden="true" direction={SortDirection.Asc} sortBy={iconType} />Ascending</OptionGroup.Option>
                <OptionGroup.Option data={SortDirection.Desc}><Sort aria-hidden="true" direction={SortDirection.Desc} sortBy={iconType} />Descending</OptionGroup.Option>
              </OptionGroup>
            )}
          </div>
        )}
        <div className="settings-section">
          <strong>Filter</strong>
          <TextEditor
            field="predicate"
            invalid={!!diagnostic}
            label="Filter predicate"
            multiline={3}
            placeholder="field >= 10 AND active = true"
            selectOnFocus={false}
            value={predicate}
            onChange={this.handleField}
          />
          {diagnostic && <small role="alert">{diagnostic}</small>}
          <small className="table-fields">Fields: {this.props.columns.map(column => column.field).join(', ')}</small>
          <Button disabled={!predicate} onActivate={() => this.handleField('', 'predicate')}>Clear filter</Button>
        </div>
      </>
    )
  }
}
