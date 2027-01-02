import { describe, expect, test } from 'bun:test'
import * as React from 'react'
import { FieldType } from '../../../utilities/query/FieldType'
import { render } from '../../testing/render'
import { Simulate } from '../../testing/Simulate'
import { SortDirection } from '../../types/SortDirection'
import { OverlayProvider } from '../OverlayProvider/OverlayProvider'
import { ColumnType } from './Column'
import { Table } from './Table'
import { authoredTable, dataColumns } from './TableData'

interface Row {
  active: boolean,
  name: string,
  score: number,
}

const DATA: Row[] = [
  { active: false, name: 'Zulu', score: 10 },
  { active: true, name: 'Alpha', score: 2 },
]

describe('Table authoring', () => {
  test('normalizes data and either JSX table syntax into the same typed row model', async () => {
    const headers = (
      <tr>
        <th data-field="name">Name</th>
        <th data-field="score">Score</th>
        <th data-field="active">Active</th>
      </tr>
    )
    const rows = (
      <>
        <tr><td>Zulu</td><td>10</td><td>false</td></tr>
        <tr><td>Alpha</td><td>2</td><td>true</td></tr>
      </>
    )
    const inputs = [
      <Table<Row>
        data={DATA}
        columns={[
          { field: 'name', title: 'Name' },
          { field: 'score', title: 'Score' },
          { field: 'active', title: 'Active' },
        ]}
      />,
      <Table<Row>>{headers}{rows}</Table>,
      <Table<Row>><thead>{headers}</thead><tbody>{rows}</tbody></Table>,
    ]
    for (const input of inputs) {
      const { instance, node } = await render<Table<Row>>(input)
      expect(Array.from(instance.current.values())).toEqual(DATA)
      expect(instance.columns.map(({ field, title, type }) => ({ field, title, type }))).toEqual([
        { field: 'name', title: 'Name', type: ColumnType.Text },
        { field: 'score', title: 'Score', type: ColumnType.Number },
        { field: 'active', title: 'Active', type: ColumnType.Boolean },
      ]);
      (node.querySelector('th[data-field="score"]') as HTMLElement).click()
      await new Promise(resolve => setImmediate(resolve))
      const ordered = Array.from(node.querySelectorAll('tbody tr'))
      expect(ordered[0]).toHaveTextContent('Alpha')
      expect(ordered[1]).toHaveTextContent('Zulu')
    }
  })

  test('infers columns, honors explicit types, and retains blank and mixed values', async () => {
    const rows = [{ amount: 2, code: '001', mixed: 'unknown' }, { amount: 10, code: '010', mixed: 7 }]
    const { instance } = await render<Table<(typeof rows)[number]>>(<Table data={rows} />)
    expect(instance.columns.map(({ field, type }) => [field, type])).toEqual([
      ['amount', ColumnType.Number], ['code', ColumnType.Text], ['mixed', ColumnType.Text],
    ])
    const { instance: authored } = await render<Table<Record<string, unknown>>>(
      <Table>
        <tr><th data-type="text">Code</th><th>Score</th><th>Mixed</th></tr>
        <tr><td>001</td><td>2</td><td>unknown</td></tr>
        <tr><td>010</td><td /><td>7</td></tr>
      </Table>,
    )
    expect(authored.columns.map(({ type }) => type)).toEqual([ColumnType.Text, ColumnType.Number, ColumnType.Text])
    expect(Array.from(authored.current.values())).toEqual([
      { code: '001', mixed: 'unknown', score: 2 },
      { code: '010', mixed: '7', score: null },
    ])
  })

  test('keeps ordinary JSX ID columns as data even when repeated or blank', async () => {
    for (const id of ['A-01', null]) {
      const provider = await render(<OverlayProvider />)
      const rendered = await render<Table<Record<string, unknown>>>(
        <Table>
          <tr><th>ID</th><th>Note</th></tr>
          <tr><td>{id}</td><td>First</td></tr>
          <tr><td>A-01</td><td>Second</td></tr>
        </Table>,
      )
      const { instance, node } = rendered
      expect(Array.from(instance.current.entries())).toEqual([
        [0, { id, note: 'First' }], [1, { id: 'A-01', note: 'Second' }],
      ])
      node.querySelector<HTMLButtonElement>('button[aria-label="Table settings"]')?.click()
      await new Promise(resolve => setImmediate(resolve))
      const input = provider.node.querySelector<HTMLTextAreaElement>('textarea[aria-label="Filter predicate"]')
      await Simulate.change(input, "id = 'A-01'")
      await new Promise(resolve => setImmediate(resolve))
      expect(node.querySelectorAll('tbody tr')).toHaveLength(id ? 2 : 1)
      expect(node.querySelector('tbody tr:last-child')).toHaveTextContent('Second')
      rendered.unmount()
      provider.unmount()
    }
  })

  test('uses explicit or selected identities for authored rows, preserving object data defaults', async () => {
    const children = <><tr><th>ID</th><th>Code</th></tr><tr><td>A-01</td><td>B-01</td></tr></>
    const rendered = await render<Table<Record<string, unknown>>>(<Table>{children}</Table>)
    expect(Array.from(rendered.instance.current.keys())).toEqual([0])
    await rendered.update(<Table idField="id">{children}</Table>)
    expect(Array.from(rendered.instance.current.keys())).toEqual(['A-01'])
    await rendered.update(<Table<Record<string, unknown>> keyField="code">{children}</Table>)
    expect(Array.from(rendered.instance.current.keys())).toEqual(['B-01'])
    await rendered.update(
      <Table enableRowSelection selectedRows={[]} onStateChange={() => undefined}>{children}</Table>,
    )
    expect(Array.from(rendered.instance.current.keys())).toEqual(['A-01'])
    expect(rendered.node.querySelector('tbody input')).toHaveAttribute('aria-label', 'Select row A-01')
    rendered.unmount()
    const { instance } = await render<Table<{ id: string }>>(<Table data={[{ id: 'A-01' }]} />)
    expect(Array.from(instance.current.keys())).toEqual(['A-01'])
  })

  test('does not infer adjacent unsafe integer strings as equal numeric values', () => {
    const authored = authoredTable<Record<string, unknown>>(
      <><tr><th>Reference</th></tr><tr><td>9007199254740992</td></tr><tr><td>9007199254740993</td></tr></>,
    )
    expect(authored?.columns[0].type).toEqual(ColumnType.Text)
    expect(authored?.rows).toEqual([{ reference: '9007199254740992' }, { reference: '9007199254740993' }])
  })

  test('retains authored inline links and calendar date display while sorting by normalized values', async () => {
    const { instance, node } = await render<Table<Record<string, unknown>>>(
      <Table>
        <thead><tr><th>Record</th><th>Date</th></tr></thead>
        <tbody>
          <tr><td><a href="/record/second">Second</a></td><td>2026-12-28</td></tr>
          <tr><td><a href="/record/first">First</a></td><td>2025-10-03</td></tr>
        </tbody>
      </Table>,
    )
    expect(instance.columns.map(({ type }) => type)).toEqual([ColumnType.Text, ColumnType.Date]);
    (node.querySelector('th[data-field="date"]') as HTMLElement).click()
    await new Promise(resolve => setImmediate(resolve))
    const links = Array.from(node.querySelectorAll('tbody a'))
    expect(links.map(link => [link.textContent, link.getAttribute('href')])).toEqual([
      ['First', '/record/first'], ['Second', '/record/second'],
    ])
    const dates = Array.from(node.querySelectorAll('tbody [data-field="date"]'))
    expect(dates[0]).toHaveTextContent('2025-10-03')
    expect(dates[1]).toHaveTextContent('2026-12-28')
  })

  test('retains every data row when no header is supplied', async () => {
    const { instance } = await render<Table<Record<string, unknown>>>(
      <Table><tbody><tr><td>Alpha</td><td>2</td></tr><tr><td>Bravo</td><td>10</td></tr></tbody></Table>,
    )
    expect(instance.columns.map(({ title }) => title)).toEqual(['Column 1', 'Column 2'])
    expect(instance.current.size).toBe(2)
  })

  test('leaves authored data immutable while filtering and sorting', async () => {
    const { instance, node } = await render<Table<Row>>(
      <Table<Row> responsive data={DATA} />,
    )
    const original = Array.from(instance.current.entries())
    const search = node.querySelector('input[aria-label="Search rows"]') as HTMLInputElement
    await Simulate.change(search, 'Alpha')
    await new Promise(resolve => setImmediate(resolve))
    expect(node.querySelectorAll('tbody tr')).toHaveLength(1)
    expect(node.querySelector('tbody tr')).toHaveTextContent('Alpha')
    expect(Array.from(instance.current.entries())).toEqual(original)
    expect(instance.dirty).toBe(false)
    await Simulate.change(search, '')
    await new Promise(resolve => setImmediate(resolve))
    expect(node.querySelectorAll('tbody tr')).toHaveLength(2)
  })
  test('retains literal JSX booleans, including false', async () => {
    const { instance, node } = await render<Table<Record<string, unknown>>>(
      <Table><tr><th>Active</th></tr><tr><td>{false}</td></tr><tr><td>{true}</td></tr></Table>,
    )
    expect(Array.from(instance.current.values())).toEqual([{ active: false }, { active: true }])
    const values = Array.from(node.querySelectorAll('tbody .card-value')).map(cell => cell.textContent)
    expect(values).toEqual(['false', 'true'])
  })

  test('rejects ragged rows and merged cells instead of losing authored values', () => {
    const ragged = <><tr><th>Name</th></tr><tr><td>A</td><td>extra</td></tr></>
    expect(() => authoredTable(ragged)).toThrow('same number of cells')
    expect(() => authoredTable(<tr><td colSpan={2}>merged</td></tr>)).toThrow('unmerged')
  })

  test('opens table settings from one gear control and applies sorting live', async () => {
    const provider = await render(<OverlayProvider />)
    const rendered = await render<Table<Row>>(<Table<Row> data={DATA} />)
    const { node } = rendered
    const gear = node.querySelector<HTMLButtonElement>('button[aria-label="Table settings"]')
    expect(gear).not.toBeNull()
    expect(node.querySelector('.table-toolbar .dropdown-menu')).toBeNull()
    gear?.click()
    await new Promise(resolve => setImmediate(resolve))
    const dialog = provider.node.querySelector('dialog')
    expect(dialog).toHaveTextContent('Table settings')
    const trigger = dialog?.querySelector<HTMLButtonElement>('.table-sort .trigger')
    trigger?.click()
    await new Promise(resolve => setImmediate(resolve))
    const field = Array.from(dialog?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? [])
      .find(option => option.textContent === 'score')
    field?.click()
    await new Promise(resolve => setImmediate(resolve))
    expect(node.querySelector('tbody tr')).toHaveTextContent('Alpha')
    expect(trigger?.querySelector('svg.sort')).toHaveAttribute('data-direction', 'asc')
    const descending = Array.from(dialog?.querySelectorAll('label') ?? [])
      .find(label => label.textContent === 'Descending')
    descending?.querySelector('input')?.click()
    await new Promise(resolve => setImmediate(resolve))
    expect(node.querySelector('tbody tr')).toHaveTextContent('Zulu')
    expect(trigger?.querySelector('svg.sort')).toHaveAttribute('data-direction', 'desc')
    expect(dialog?.querySelectorAll('footer button')).toHaveLength(1)
    dialog?.querySelector<HTMLButtonElement>('footer button')?.click()
    await new Promise(resolve => setImmediate(resolve))
    expect(provider.node.querySelector('dialog')).toBeNull()
    rendered.unmount()
    provider.unmount()
  })

  test('pages the sorted and filtered result, leaving all source rows intact', async () => {
    const rows = [...DATA, { active: false, name: 'Foxtrot', score: 7 }]
    const { instance, node } = await render<Table<Row>>(<Table<Row> data={rows} pageSize={1} />)
    expect(node.querySelectorAll('tbody tr')).toHaveLength(1)
    expect(node.querySelector('tbody tr')).toHaveTextContent('Zulu')
    const next = node.querySelector('button[aria-label="Next page"]') as HTMLButtonElement
    next.click()
    await new Promise(resolve => setImmediate(resolve))
    expect(node.querySelector('tbody tr')).toHaveTextContent('Alpha')
    const score = node.querySelector('th[data-field="score"]') as HTMLElement
    score.click()
    await new Promise(resolve => setImmediate(resolve))
    expect(node.querySelector('tbody tr')).toHaveTextContent('Alpha')
    const search = node.querySelector('input[aria-label="Search rows"]') as HTMLInputElement
    await Simulate.change(search, 'Foxtrot')
    await new Promise(resolve => setImmediate(resolve))
    expect(node.querySelector('tbody tr')).toHaveTextContent('Foxtrot')
    expect(next.disabled).toBe(true)
    expect(instance.current.size).toBe(3)
  })

  test('filters data using canonical query source and diagnoses invalid predicates', async () => {
    const provider = await render(<OverlayProvider />)
    const { instance, node } = await render<Table<Row>>(<Table<Row> data={DATA} />)
    node.querySelector<HTMLButtonElement>('button[aria-label="Table settings"]')?.click()
    await new Promise(resolve => setImmediate(resolve))
    const input = provider.node.querySelector<HTMLTextAreaElement>('textarea[aria-label="Filter predicate"]')
    await Simulate.change(input, 'score >= 10 AND active = false')
    await new Promise(resolve => setImmediate(resolve))
    expect(node.querySelectorAll('tbody tr')).toHaveLength(1)
    expect(node.querySelector('tbody tr')).toHaveTextContent('Zulu')
    await Simulate.change(input, 'unknown >= 1')
    await new Promise(resolve => setImmediate(resolve))
    expect(provider.node.querySelector('[role="alert"]')).toHaveTextContent('Unknown local field')
    expect(node.querySelector('[role="alert"]')).toHaveTextContent('Unknown local field')
    expect(node.querySelectorAll('tbody tr')).toHaveLength(0)
    expect(instance.current.size).toBe(2)
    provider.unmount()
  })

})

test('synchronizes live settings with changed columns and dismisses on unmount', async () => {
  const provider = await render(<OverlayProvider />)
  const rendered = await render<Table<Row>>(<Table<Row> data={DATA} />)
  rendered.node.querySelector<HTMLButtonElement>('button[aria-label="Table settings"]')?.click()
  await new Promise(resolve => setImmediate(resolve))
  const dialog = provider.node.querySelector('dialog')
  const input = dialog?.querySelector<HTMLTextAreaElement>('textarea[aria-label="Filter predicate"]')
  await Simulate.change(input, 'score >= 10')
  await rendered.update(<Table<Row> columns={[{ field: 'name' }]} data={DATA} />)
  expect(provider.node.querySelector('dialog')).toBe(dialog)
  expect(input?.value).toBe('score >= 10')
  expect(dialog?.querySelector('.table-fields')).toHaveTextContent('Fields: name')
  expect(dialog?.querySelector('[role="alert"]')).toHaveTextContent('Unknown local field: score')
  rendered.unmount()
  await new Promise(resolve => setImmediate(resolve))
  expect(provider.node.querySelector('dialog')).toBeNull()
  provider.unmount()
})

test('resets paging when data or page size changes rather than resurrecting a stale offset', async () => {
  const rows = Array.from({ length: 8 }, (_, index) => ({ name: `Row ${index}` }))
  const rendered = await render<Table<{ name: string }>>(<Table data={rows} pageSize={2} />)
  rendered.node.querySelector<HTMLButtonElement>('button[aria-label="Next page"]')?.click()
  await new Promise(resolve => setImmediate(resolve))
  expect(rendered.node.querySelector('tbody tr')).toHaveTextContent('Row 2')
  await rendered.update(<Table data={rows.slice(0, 2)} pageSize={2} />)
  await rendered.update(<Table data={rows} pageSize={2} />)
  expect(rendered.node.querySelector('tbody tr')).toHaveTextContent('Row 0')
  rendered.node.querySelector<HTMLButtonElement>('button[aria-label="Next page"]')?.click()
  await new Promise(resolve => setImmediate(resolve))
  await rendered.update(<Table data={rows} pageSize={3} />)
  expect(rendered.node.querySelector('tbody tr')).toHaveTextContent('Row 0')
  expect(rendered.node.querySelector('.table-count')).toHaveTextContent('1–3 of 8')
  rendered.unmount()
})

test('queries numeric enums using real enum values and searches their displayed names', async () => {
  enum Status { InProgress, Done }
  const data = [
    { 'detail': { value: 1 }, 'status': Status.InProgress, 'unit price': 12 },
    { 'detail': { value: 2 }, 'status': Status.Done, 'unit price': 9 },
  ]
  const columns = [
    { enum: Status, field: 'status', type: ColumnType.Enum },
    { field: 'unit price', type: ColumnType.Number },
    { field: 'detail', type: ColumnType.Text },
  ] as const
  const provider = await render(<OverlayProvider />)
  const rendered = await render<Table<(typeof data)[number]>>(<Table columns={columns} data={data} />)
  const search = rendered.node.querySelector<HTMLInputElement>('input[aria-label="Search rows"]')
  await Simulate.change(search, 'In Progress')
  expect(rendered.node.querySelectorAll('tbody tr')).toHaveLength(1)
  await Simulate.change(search, '')
  rendered.node.querySelector<HTMLButtonElement>('button[aria-label="Table settings"]')?.click()
  await new Promise(resolve => setImmediate(resolve))
  expect(provider.node.querySelector('.table-fields')).toHaveTextContent('Fields: status')
  const filter = provider.node.querySelector<HTMLTextAreaElement>('textarea[aria-label="Filter predicate"]')
  await Simulate.change(filter, 'status = 1')
  expect(rendered.node.querySelectorAll('tbody tr')).toHaveLength(1)
  expect(rendered.node.querySelector('tbody tr')).toHaveTextContent('Done')
  rendered.unmount()
  provider.unmount()
})

test('does not enumerate explicit row keys or rederive descriptors on interaction state changes', async () => {
  const row = new Proxy({ name: 'Alpha', score: 2 }, {
    ownKeys: () => { throw new Error('Unexpected key discovery') },
  })
  const columns = [{ field: 'name', type: ColumnType.Text }] as const
  expect(dataColumns([row], columns).map(column => column.field)).toEqual(['name'])
  const rendered = await render<Table<Row>>(<Table<Row> data={DATA} />)
  const { instance } = rendered
  const next = Table.getDerivedStateFromProps(instance.props, { ...instance.state, search: 'Zulu' })
  expect(next.columns).toBe(instance.state.columns)
  expect(next.fields).toBe(instance.state.fields)
  rendered.unmount()
})

test('reconciles inferred columns and query fields from changed working rows', async () => {
  interface Item { score: number | string }
  const columns = [{ field: 'score' }] as const
  const { instance, update } = await render<Table<Item>>(<Table columns={columns} initialValue={[{ score: 3 }]} />)
  expect(instance.columns[0].type).toBe(ColumnType.Number)
  expect(instance.state.fields.has('score')).toBe(true)
  await instance.replaceCurrent([{ score: 'pending' }])
  expect(instance.columns[0].type).toBe(ColumnType.Text)
  expect(instance.state.fields.get('score')).toBe(FieldType.String)
  await update(<Table columns={columns} value={[{ score: 3 }]} />)
  expect(instance.columns[0].type).toBe(ColumnType.Number)
  await update(<Table columns={columns} value={[{ score: 'pending' }]} />)
  expect(instance.columns[0].type).toBe(ColumnType.Text)
})

test('sorts tied values stably in descending order, keeping blanks last', async () => {
  const data = [{ name: 'first', score: 3 }, { name: 'second', score: 3 }, { name: 'blank', score: null }]
  const { node } = await render(
    <Table
      data={data}
      columns={[
        { field: 'name' }, { field: 'score', sortDirection: SortDirection.Desc },
      ]}
    />,
  )
  expect(Array.from(node.querySelectorAll('tbody td[data-field="name"] .card-value'), cell => cell.textContent))
    .toEqual(['first', 'second', 'blank'])
})

test('infers qualified instants and Date objects as datetime columns', () => {
  const rows = [{ instant: new Date('2026-01-01T00:00:00Z'), timestamp: '2026-01-01T01:00:00+01:00' }]
  expect(dataColumns(rows).map(column => column.type)).toEqual([ColumnType.DateTime, ColumnType.DateTime])
})
