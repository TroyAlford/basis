import { describe, expect, mock, test } from 'bun:test'
import * as React from 'react'
import { render } from '../../testing/render'
import { Simulate } from '../../testing/Simulate'
import { SortDirection } from '../../types/SortDirection'
import { CheckboxEditor } from '../CheckboxEditor/CheckboxEditor'
import type { Table as TableInstance } from './Table'
import { TypedTable } from './TypedTable'

interface TestRow {
  id: number,
  name: string,
  status: boolean,
}

const ROWS: TestRow[] = [
  { id: 1, name: 'Alpha', status: true },
  { id: 2, name: 'Bravo', status: false },
]

const { Column, Table } = TypedTable.of<TestRow>()

/**
 * Wait for a click or keydown handler's asynchronous state update to flush.
 * @returns A promise resolved after the update.
 */
const flush = (): Promise<void> => new Promise(resolve => setImmediate(resolve))

/**
 * The header cell for a field.
 * @param node - The rendered table.
 * @param field - The column's field.
 * @returns The header cell.
 */
const headerFor = (node: HTMLElement, field: keyof TestRow): HTMLTableCellElement => (
  node.querySelector(`th[data-field="${field}"]`) as HTMLTableCellElement
)

describe('Table', () => {
  describe('titles', () => {
    test('renders a plain text title with native header semantics', async () => {
      const { node } = await render(
        <Table value={ROWS}>
          {Column.Boolean({ field: 'status', title: 'Status' })}
        </Table>,
      )

      const header = headerFor(node, 'status')
      expect(header).toHaveTextContent('Status')
      expect(header).not.toHaveAttribute('aria-label')
      expect(header).toHaveAttribute('aria-sort', 'none')

      header.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await flush()
      expect(header).toHaveAttribute('aria-sort', 'ascending')

      header.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }))
      await flush()
      expect(header).toHaveAttribute('aria-sort', 'descending')
    })

    test('renders arbitrary React content in a title', async () => {
      const onActivate = mock()
      const { node } = await render(
        <Table value={ROWS}>
          {Column.Boolean({
            field: 'status',
            title: (
              <>
                <span>Status</span>
                <button type="button" onClick={onActivate}>Act</button>
              </>
            ),
          })}
        </Table>,
      )

      const header = headerFor(node, 'status')
      expect(header).toHaveTextContent('Status')
      expect(header).toHaveTextContent('Act')
      expect(header.querySelector('button')).not.toBeNull()
    })
  })

  describe('cell editing', () => {
    test('commits cell edits through Table onChange as a keyed map without mutating input rows', async () => {
      const onChange = mock()
      const { node } = await render(
        <Table value={ROWS} onChange={onChange}>
          {Column.Text({ field: 'name', title: 'Name' })}
        </Table>,
      )
      const input = node.querySelector('td[data-field="name"] input') as HTMLInputElement

      await Simulate.change(input, 'Updated')
      await flush()

      expect(onChange).toHaveBeenCalledTimes(1)
      const [rows] = onChange.mock.calls[0] as [Map<string | number, TestRow>]
      expect(rows).toBeInstanceOf(Map)
      expect(rows.get(1)?.name).toBe('Updated')
      expect(rows.get(2)).toBe(ROWS[1])
      expect(rows.get(1)).not.toBe(ROWS[0])
      expect(rows.get(2)?.name).toBe('Bravo')
      expect(ROWS[0].name).toBe('Alpha')
    })

    test('isolates a class-backed row and reports the edit', async () => {
      class Row {
        id = 1
        name = 'Alpha'
        status = true
      }
      const row = new Row()
      const onChange = mock()
      const { instance, node } = await render<TableInstance<TestRow>>(
        <Table initialValue={[row]} onChange={onChange}>{Column.Text({ field: 'name' })}</Table>,
      )
      const input = node.querySelector('input') as HTMLInputElement
      await Simulate.change(input, 'Alpha')
      await flush()
      expect(instance.dirty).toBe(false)
      expect(onChange).not.toHaveBeenCalled()
      await Simulate.change(input, 'Edited')
      await flush()
      expect(row.name).toBe('Alpha')
      expect(instance.current.get(1)?.name).toBe('Edited')
      expect(instance.dirty).toBe(true)
      expect(onChange).toHaveBeenCalledTimes(1)
      await Simulate.change(input, 'Alpha')
      await flush()
      expect(row.name).toBe('Alpha')
      expect(instance.dirty).toBe(false)
      expect(onChange).toHaveBeenCalledTimes(2)
      expect(onChange).toHaveBeenLastCalledWith(instance.current, '', instance)
    })

    test('normalizes imperative replacements before reading and editing keyed rows', async () => {
      const onChange = mock()
      const { instance, node } = await render<TableInstance<TestRow>>(
        <Table initialValue={ROWS} onChange={onChange}>{Column.Text({ field: 'name' })}</Table>,
      )
      for (const replacement of [ROWS, ROWS.values()]) {
        await instance.replaceCurrent(replacement)
        expect(instance.dirty).toBe(false)
        expect(instance.current.get(1)).toBe(ROWS[0])
        expect(instance.current.get(2)).toBe(ROWS[1])
        await Simulate.change(node.querySelector('input') as HTMLInputElement, 'Edited')
        await flush()
        expect(instance.current.get(1)?.name).toBe('Edited')
        expect(instance.current.get(2)).toBe(ROWS[1])
        expect(instance.dirty).toBe(true)
      }
      expect(onChange).toHaveBeenCalledTimes(2)
    })

    test('rekeys a controlled array when the configured field changes', async () => {
      const rows = [ROWS[0], { ...ROWS[1], id: 1 }]
      const { instance, update } = await render<TableInstance<TestRow>>(<Table value={rows} />)
      expect(instance.current.get(1)).toBe(rows[1])
      await update(<Table idField="name" value={rows} />)
      expect(instance.current.get('Alpha')).toBe(rows[0])
      expect(instance.current.get('Bravo')).toBe(rows[1])
      expect(instance.current.has(1)).toBe(false)
      expect(instance.dirty).toBe(false)
    })

    test('normalizes a replacement iterator once across dirty reads and edits', async () => {
      const { instance, node, update } = await render<TableInstance<TestRow>>(
        <Table initialValue={ROWS}>{Column.Text({ field: 'name' })}</Table>,
      )
      await update(<Table initialValue={ROWS.values()}>{Column.Text({ field: 'name' })}</Table>)
      expect(instance.dirty).toBe(false)
      expect(instance.dirty).toBe(false)
      const input = node.querySelector('input') as HTMLInputElement
      await Simulate.change(input, 'Edited')
      await flush()
      expect(instance.dirty).toBe(true)
      await Simulate.change(input, 'Alpha')
      await flush()
      expect(instance.dirty).toBe(false)
      expect(instance.dirty).toBe(false)
    })

    test('compares the working map with the normalized initial rows', async () => {
      const inputs = [ROWS, new Set(ROWS), ROWS.values(), new Map(ROWS.map(row => [row.id, row]))]
      for (const initialValue of inputs) {
        const { instance, node } = await render<TableInstance<TestRow>>(
          <Table initialValue={initialValue}>{Column.Text({ field: 'name' })}</Table>,
        )
        expect(instance.dirty).toBe(false)
        const input = node.querySelector('input') as HTMLInputElement
        await Simulate.change(input, 'Edited')
        await flush()
        expect(instance.dirty).toBe(true)
        await Simulate.change(input, 'Alpha')
        await flush()
        expect(instance.dirty).toBe(false)
      }
      const { instance } = await render<TableInstance<TestRow>>(<Table />)
      expect(instance.dirty).toBe(false)
    })

    test('normalizes an iterable input into the keyed map editor value', async () => {
      const onChange = mock()
      const { node } = await render(
        <Table value={new Set(ROWS)} onChange={onChange}>
          {Column.Text({ field: 'name', title: 'Name' })}
        </Table>,
      )
      const input = node.querySelector('td[data-field="name"] input') as HTMLInputElement

      await Simulate.change(input, 'Updated')
      await flush()

      const [rows] = onChange.mock.calls[0] as [Map<string | number, TestRow>]
      expect(rows).toBeInstanceOf(Map)
      expect(rows.get(1)?.name).toBe('Updated')
      expect(rows.get(2)?.name).toBe('Bravo')
      expect(ROWS[0].name).toBe('Alpha')
    })

    test('derives iterable row keys from idField defaulting to id', async () => {
      interface KeyedRow {
        name: string,
        slug: string,
      }
      const onChange = mock()
      const rows = new Set<KeyedRow>([{ name: 'Alpha', slug: 'alpha' }])
      const { Column: KeyedColumn, Table: KeyedTable } = TypedTable.of<KeyedRow>()

      const { node } = await render(
        <KeyedTable idField="slug" value={rows} onChange={onChange}>
          {KeyedColumn.Text({ field: 'name', title: 'Name' })}
        </KeyedTable>,
      )
      const input = node.querySelector('td[data-field="name"] input') as HTMLInputElement
      await Simulate.change(input, 'Updated')
      await flush()

      const [result] = onChange.mock.calls[0] as [Map<string | number, KeyedRow>]
      expect(result).toBeInstanceOf(Map)
      expect(result.get('alpha')?.name).toBe('Updated')
    })

    test('renders a sparse map directly and preserves its keys', async () => {
      const sparse = new Map<string | number, TestRow>([
        [10, { id: 10, name: 'Ten', status: true }],
        [30, { id: 30, name: 'Thirty', status: false }],
      ])
      const { node } = await render(
        <Table readOnly value={sparse}>
          {Column.Text({ field: 'name', title: 'Name' })}
        </Table>,
      )

      expect(node).toHaveTextContent('Ten')
      expect(node).toHaveTextContent('Thirty')
    })

    test('renders read-only cell editors when the table is readOnly', async () => {
      const { node } = await render(
        <Table readOnly value={ROWS}>
          {Column.Text({ field: 'name', title: 'Name' })}
        </Table>,
      )

      expect(node.querySelector('td[data-field="name"] input')).toBeNull()
      expect(node.querySelector('td[data-field="name"]')).toHaveTextContent('Alpha')
    })
  })

  describe('header interactions', () => {
    test('sorts on a pointer header activation but not a nested control', async () => {
      const onActivate = mock()
      const { node } = await render(
        <Table value={ROWS}>
          {Column.Boolean({
            field: 'status',
            title: (
              <>
                <span>Status</span>
                <button type="button" onClick={onActivate}>Act</button>
              </>
            ),
          })}
        </Table>,
      )

      const header = headerFor(node, 'status')
      const control = (): HTMLButtonElement => header.querySelector('button') as HTMLButtonElement

      control().click()
      await flush()
      expect(onActivate).toHaveBeenCalledTimes(1)
      expect(header).toHaveAttribute('aria-sort', 'none')

      header.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await flush()
      expect(header).toHaveAttribute('aria-sort', 'ascending')
      expect(onActivate).toHaveBeenCalledTimes(1)

      control().click()
      await flush()
      expect(onActivate).toHaveBeenCalledTimes(2)
      expect(header).toHaveAttribute('aria-sort', 'ascending')
    })

    test('sorts on a keyboard header activation but not a nested control', async () => {
      const { node } = await render(
        <Table value={ROWS}>
          {Column.Boolean({
            field: 'status',
            title: (
              <>
                <span>Status</span>
                <input aria-label="Toggle status" type="checkbox" />
              </>
            ),
          })}
        </Table>,
      )

      const header = headerFor(node, 'status')
      const input = header.querySelector('input') as HTMLInputElement

      input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: ' ' }))
      await flush()
      expect(header).toHaveAttribute('aria-sort', 'none')

      header.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }))
      await flush()
      expect(header).toHaveAttribute('aria-sort', 'ascending')

      header.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: ' ' }))
      await flush()
      expect(header).toHaveAttribute('aria-sort', 'descending')
    })

    test('preserves unchanged columns and honors new sort declarations', async () => {
      const table = (sortDirection: SortDirection | null) => (
        <Table value={ROWS}>
          {Column.Text({ field: 'name', sortDirection })}
          {Column.Boolean({ field: 'status' })}
        </Table>
      )
      const { instance, node, update } = await render<TableInstance<TestRow>>(table(null))
      const [name, status] = instance.columns
      headerFor(node, 'name').click()
      await flush()
      expect(name.sortDirection).toBeNull()
      expect(instance.columns[0].sortDirection).toBe(SortDirection.Asc)
      expect(instance.columns[1]).toBe(status)

      const sorted = instance.columns[0]
      await update(table(null))
      expect(instance.columns[0]).toBe(sorted)
      await update(table(SortDirection.Desc))
      expect(instance.columns[0].sortDirection).toBe(SortDirection.Desc)
      expect(instance.columns[1]).toBe(status)
      expect(sorted.sortDirection).toBe(SortDirection.Asc)
      headerFor(node, 'status').click()
      await flush()
      expect(instance.columns[0].sortDirection).toBeNull()
      expect(instance.columns[1].sortDirection).toBe(SortDirection.Asc)
      await update(<Table value={ROWS}>{Column.Boolean({ field: 'status' })}</Table>)
      expect(instance.columns).toHaveLength(1)
      expect(instance.columns[0].sortDirection).toBe(SortDirection.Asc)
    })

    test('updates a rich title and preserves sort state on rerender', async () => {
      const onChange = mock()

      const table = (checked: boolean, label: string, disabled = false): React.ReactElement => (
        <Table value={ROWS}>
          {Column.Boolean({
            field: 'status',
            title: (
              <>
                <span>{label}</span>
                <input
                  aria-label="Toggle status"
                  checked={checked}
                  disabled={disabled}
                  type="checkbox"
                  onChange={onChange}
                />
              </>
            ),
          })}
        </Table>
      )

      const rendered = await render(table(false, 'Status'))
      const header = headerFor(rendered.node, 'status')

      header.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await flush()
      expect(header).toHaveAttribute('aria-sort', 'ascending')

      await rendered.update(table(true, 'Updated'))
      const updatedHeader = headerFor(rendered.node, 'status')
      expect(updatedHeader).toHaveAttribute('aria-sort', 'ascending')
      expect(updatedHeader).toHaveTextContent('Updated')

      const input = updatedHeader.querySelector('input') as HTMLInputElement
      expect(updatedHeader.querySelectorAll('input')).toHaveLength(1)
      expect(input.checked).toBe(true)

      input.click()
      await flush()
      expect(onChange).toHaveBeenCalledTimes(1)
      expect(updatedHeader).toHaveAttribute('aria-sort', 'ascending')

      await rendered.update(table(true, 'Updated', true))
      expect((updatedHeader.querySelector('input') as HTMLInputElement).disabled).toBe(true)
    })

    test('sorts a rich title without traversing its React content', async () => {
      const content: Record<string, unknown> = {}
      Object.defineProperty(content, 'self', {
        enumerable: true,
        get: () => { throw new Error('rich title content was traversed') },
      })

      /**
       * A title component carrying opaque content that must never be cloned.
       * @param props - The title props.
       * @param props.content - Opaque content attached to the element.
       * @returns The rendered title.
       */
      const Title = (props: { content: unknown }): React.ReactElement => {
        void props.content
        return <span>Status</span>
      }

      const { node } = await render(
        <Table value={ROWS}>
          {Column.Boolean({
            field: 'status',
            title: <Title content={content} />,
          })}
        </Table>,
      )

      const header = headerFor(node, 'status')
      header.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await flush()
      expect(header).toHaveAttribute('aria-sort', 'ascending')
    })

    test('takes indeterminate state from the owning consumer', async () => {
      const { node } = await render(
        <Table value={ROWS}>
          {Column.Boolean({
            field: 'status',
            title: (
              <>
                <span>Status</span>
                <CheckboxEditor
                  label="Mark all complete"
                  value={null}
                  onChange={() => undefined}
                />
              </>
            ),
          })}
        </Table>,
      )

      const header = headerFor(node, 'status')
      const input = header.querySelector('input') as HTMLInputElement
      expect(input.checked).toBe(false)
      expect(input.indeterminate).toBe(true)
      expect(input).toHaveAttribute('aria-checked', 'mixed')
      expect(input).toHaveAttribute('aria-label', 'Mark all complete')
    })
  })
})
