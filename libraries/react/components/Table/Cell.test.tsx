import { describe, expect, test } from 'bun:test'
import * as React from 'react'
import { kebabCase } from '../../../utilities'
import { render } from '../../testing/render'
import { TextAlign } from '../../types/TextAlign'
import { CheckboxEditor } from '../CheckboxEditor/CheckboxEditor'
import { EnumEditor } from '../EnumEditor/EnumEditor'
import { NumberEditor } from '../NumberEditor/NumberEditor'
import { TextEditor } from '../TextEditor/TextEditor'
import { Cell } from './Cell'
import type { ColumnProps } from './Column'
import { ColumnType } from './Column'

interface TestRow {
  active: boolean,
  age: number,
  id: number,
  name: string,
  role: string,
  user: {
    avatar: string,
    name: string,
  },
}

describe('Cell', () => {
  const defaultProps = {
    column: { field: 'name' as keyof TestRow } as ColumnProps<TestRow>,
    field: 'name' as keyof TestRow,
    row: {
      active: true,
      age: 30,
      id: 1,
      name: 'John Doe',
      role: 'admin',
      user: { avatar: 'avatar.jpg', name: 'John' },
    } as TestRow,
  }

  test.each([
    { editor: TextEditor, field: 'name', type: ColumnType.Text },
    { editor: NumberEditor, field: 'age', type: ColumnType.Number },
    { editor: CheckboxEditor, field: 'active', type: ColumnType.Boolean },
    { editor: EnumEditor, field: 'role', type: ColumnType.Enum },
  ] as const)('renders the $type editor with the row value', async ({ editor, field, type }) => {
    const enumeration = { admin: 'Admin', user: 'User' }
    const { instance, node } = await render<Cell<TestRow>>(
      <Cell
        column={{ enum: enumeration, field } as ColumnProps<TestRow>}
        enum={enumeration}
        field={field}
        row={defaultProps.row}
        type={type}
      />,
    )
    expect(node.tagName).toBe('TD')
    expect(node).toHaveClass('table-cell', 'component')
    expect(node).toHaveAttribute('data-field', field)
    expect(node).toHaveAttribute('data-type', type)
    expect(node.firstElementChild).toHaveClass(kebabCase(editor.displayName))
    const control = instance.content()
    if (!React.isValidElement<{ value: unknown }>(control)) throw new Error('Expected an editor element')
    expect(control.type).toBe(editor)
    expect(control.props.value).toBe(defaultProps.row[field])
  })

  test('renders date as formatted string for date type', async () => {
    const dateRow = { ...defaultProps.row, lastLogin: '2023-12-01T10:00:00Z' }
    const { node } = await render(
      <Cell
        {...defaultProps}
        column={{ field: 'lastLogin' }}
        field="lastLogin"
        row={dateRow}
        type={ColumnType.Date}
      />,
    )
    expect(node).toHaveAttribute('data-field', 'lastLogin')
    expect(node).toHaveAttribute('data-type', 'date')
    expect(node).toHaveTextContent('12/1/2023')
  })

  test('formats date-only strings and database Date objects as UTC calendar dates', async () => {
    const iso = '2023-12-01'
    for (const date of [iso, new Date(iso)]) {
      const { node } = await render(
        <Cell column={{ field: 'day' }} field="day" row={{ day: date }} type={ColumnType.Date} />,
      )
      expect(node).toHaveTextContent(new Date(iso).toLocaleDateString(undefined, { timeZone: 'UTC' }))
    }
  })

  test('renders datetime as formatted string for datetime type', async () => {
    const iso = '2023-12-01T10:00:00Z'
    const dateRow = { ...defaultProps.row, lastLogin: iso }
    const { node } = await render(
      <Cell
        {...defaultProps}
        column={{ field: 'lastLogin' }}
        field="lastLogin"
        row={dateRow}
        type={ColumnType.DateTime}
      />,
    )
    expect(node).toHaveAttribute('data-field', 'lastLogin')
    expect(node).toHaveAttribute('data-type', 'datetime')
    const expected = new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
    expect(node).toHaveTextContent(expected)
  })

  test('renders custom component when provided', async () => {
    const CustomComponent = ({ value }: { value: TestRow['user'] }) => (
      <div data-testid="custom-component">
        <span>{value.name}</span>
        <img alt={value.name} src={value.avatar} />
      </div>
    )

    const columnWithComponent = {
      component: CustomComponent,
      field: 'user' as keyof TestRow,
    } as ColumnProps<TestRow>

    const { node } = await render(<Cell {...defaultProps} column={columnWithComponent} field="user" />)

    expect(node).toHaveAttribute('data-field', 'user')
    expect(node.querySelector('[data-testid="custom-component"]')).toBeTruthy()
    expect(node).toHaveTextContent('John')
    expect(node.querySelector('img')).toHaveAttribute('src', 'avatar.jpg')
  })

  test('applies column width styling', async () => {
    const columnWithWidth = {
      field: 'name' as keyof TestRow,
      width: '200px',
    } as ColumnProps<TestRow>

    const { node } = await render(<Cell {...defaultProps} column={columnWithWidth} />)

    expect(node).toHaveStyle({
      minWidth: '200px',
      width: '200px',
    })
  })

  test('applies text alignment', async () => {
    const columnWithAlign = {
      align: TextAlign.Center,
      field: 'name' as keyof TestRow,
    } as ColumnProps<TestRow>

    const { node } = await render(
      <Cell {...defaultProps} align={TextAlign.Center} column={columnWithAlign} />,
    )

    expect(node).toHaveAttribute('data-align', 'center')
  })

  test('renders as th when header is true', async () => {
    const { node } = await render(<Cell {...defaultProps} header />)
    expect(node.tagName).toBe('TH')
  })

  test('renders as td when header is false', async () => {
    const { node } = await render(<Cell {...defaultProps} header={false} />)
    expect(node.tagName).toBe('TD')
  })

  test('uses provided value when available', async () => {
    const { node } = await render(<Cell {...defaultProps} value="Custom Value" />)
    expect((node.querySelector('input') as HTMLInputElement).value).toBe('Custom Value')
  })

  test('extracts value from row when no value provided', async () => {
    const { node } = await render(<Cell {...defaultProps} />)
    expect((node.querySelector('input') as HTMLInputElement).value).toBe('John Doe')
  })

  test('reads a literal dotted field before a nested field', async () => {
    const row = { 'user': { name: 'nested' }, 'user.name': 'literal' }
    const { node } = await render(<Cell column={{ field: 'user.name' }} field="user.name" row={row} />)
    expect(node.querySelector('input')?.value).toBe('literal')
  })

  test('passes readOnly through to every editor-backed cell type', async () => {
    const text = await render(<Cell {...defaultProps} readOnly type={ColumnType.Text} />)
    expect(text.node).toHaveAttribute('aria-readonly', 'true')
    expect(text.node.querySelector('input')).toBeNull()
    expect(text.node).toHaveTextContent('John Doe')

    const number = await render(
      <Cell
        {...defaultProps}
        readOnly
        column={{ field: 'age' } as ColumnProps<TestRow>}
        field="age"
        type={ColumnType.Number}
      />,
    )
    expect(number.node).toHaveAttribute('aria-readonly', 'true')
    expect(number.node.querySelector('input')).toBeNull()
    expect(number.node).toHaveTextContent('30')

    const boolean = await render(
      <Cell
        {...defaultProps}
        readOnly
        column={{ field: 'active' } as ColumnProps<TestRow>}
        field="active"
        type={ColumnType.Boolean}
      />,
    )
    expect(boolean.node).toHaveAttribute('aria-readonly', 'true')
    expect(boolean.node.querySelector('input')).toHaveAttribute('disabled', '')

    const enumCell = await render(
      <Cell
        {...defaultProps}
        readOnly
        column={{ enum: { Admin: 'admin' }, field: 'role' } as ColumnProps<TestRow>}
        enum={{ Admin: 'admin' }}
        field="role"
        type={ColumnType.Enum}
      />,
    )
    expect(enumCell.node).toHaveAttribute('aria-readonly', 'true')
    expect(enumCell.node).toHaveTextContent('Admin')
    expect(enumCell.node.querySelector('button')).toBeNull()
  })

  test('renders editor-backed cells editable when readOnly is false', async () => {
    const text = await render(<Cell {...defaultProps} readOnly={false} type={ColumnType.Text} />)
    expect(text.node.querySelector('input')).not.toBeNull()

    const boolean = await render(
      <Cell
        {...defaultProps}
        column={{ field: 'active' } as ColumnProps<TestRow>}
        field="active"
        readOnly={false}
        type={ColumnType.Boolean}
      />,
    )
    expect(boolean.node.querySelector('input')).not.toHaveAttribute('disabled')
  })
})
