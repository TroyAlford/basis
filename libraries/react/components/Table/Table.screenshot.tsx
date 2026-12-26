import { Button, DARK_THEME, Theme, TypedTable } from 'basis/react'
import type * as React from 'react'
import { matchScreenshot, test } from '../../../testing'
import { gallery } from '../../testing/screenshotGallery'

interface Row {
  action: string,
  id: number,
  quantity: number,
  role: string,
  title: string,
}

const ROWS: Row[] = [
  { action: 'Open', id: 1, quantity: 1234.5, role: 'admin', title: 'Alpha' },
  { action: 'Open', id: 2, quantity: 42, role: 'viewer', title: 'Bravo' },
]

/** Enum options are keyed by display label; the row stores the value. */
const ROLES: Record<string, string> = { Administrator: 'admin', Viewer: 'viewer' }

const { Column, Table } = TypedTable.of<Row>()

/**
 * A custom component cell, like the `Button` cells the issue calls out.
 * @param props - The cell props.
 * @param props.value - The value shown on the button.
 * @returns The rendered button.
 */
const ActionCell = (props: { value: unknown }): React.ReactNode => <Button>{String(props.value)}</Button>

/**
 * Vertical alignment of every cell flavor the issue names: editor-backed
 * text/enum/number cells plus a custom `Button` component cell, at the
 * reproduction's fixed row height and again with a taller row so any
 * off-center content is obvious.
 *
 * `th`/`td` use the browser's default `vertical-align: middle`, and the editor
 * roots center their own value, so all four flavors share one baseline without
 * consumer CSS. These snapshots pin that.
 */
test('vertically centers text, enum, number, and component cells', async () => {
  const table = (rowHeight: string): React.ReactElement => (
    <div style={{ '--basis-table-row-height': rowHeight, 'width': '36em' } as React.CSSProperties}>
      <Table value={ROWS}>
        {Column.Text({ field: 'title', title: 'Title' })}
        {Column.Enum({ enum: ROLES, field: 'role', title: 'Role' })}
        {Column.Number({ field: 'quantity', title: 'Quantity' })}
        {Column.Text({ component: ActionCell, field: 'action', title: 'Action' })}
      </Table>
    </div>
  )

  await matchScreenshot(table('2em'))
  await matchScreenshot(table('4em'))
})

/**
 * A minimal table for the default visual gallery.
 * @returns The table element.
 */
function Users(): React.ReactElement {
  interface User {
    active: boolean,
    email: string,
    id: number,
    name: string,
  }

  const users: User[] = [
    { active: true, email: 'ada@example.com', id: 1, name: 'Ada Lovelace' },
    { active: false, email: 'grace@example.com', id: 2, name: 'Grace Hopper' },
  ]

  const { Column: UserColumn, Table: UserTable } = TypedTable.of<User>()
  return (
    <UserTable readOnly initialValue={users}>
      {UserColumn.Number({ field: 'id', header: true, title: 'ID' })}
      {UserColumn.Text({ field: 'name', title: 'Name' })}
      {UserColumn.Text({ field: 'email', title: 'Email' })}
      {UserColumn.Boolean({ field: 'active', title: 'Active' })}
    </UserTable>
  )
}

test('renders its states', async () => {
  await matchScreenshot(gallery([['default', <Users />]]))
})

test('highlights selected rows in light and dark themes', async () => {
  const selectedTable = (theme: 'light' | 'dark'): React.ReactElement => (
    <div
      data-theme={theme}
      style={{
        background: 'var(--basis-color-background)',
        color: 'var(--basis-color-foreground)',
        padding: 8,
        width: '32em',
      }}
    >
      {theme === 'dark' && <Theme name="dark" {...DARK_THEME} />}
      <Table
        enableRowSelection
        readOnly
        selectedRows={[1]}
        value={ROWS}
        onStateChange={() => undefined}
      >
        {Column.Text({ field: 'title', title: 'Title' })}
        {Column.Enum({ enum: ROLES, field: 'role', title: 'Role' })}
        {Column.Number({ field: 'quantity', title: 'Quantity' })}
      </Table>
    </div>
  )

  await matchScreenshot(selectedTable('light'), 'selected light')
  await matchScreenshot(selectedTable('dark'), 'selected dark')
})
