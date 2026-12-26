import type { TableKey } from 'basis/react'
import { Component, TypedTable } from 'basis/react'

interface Person {
  active: boolean,
  id: number,
  name: string,
  role: string,
  score: number,
}

interface State {
  rows: Map<TableKey, Person>,
}

const ROLES: Record<string, string> = {
  Admin: 'admin',
  Editor: 'editor',
  Viewer: 'viewer',
}

const INITIAL_ROWS: Person[] = [
  { active: true, id: 1, name: 'Ada Lovelace', role: 'admin', score: 98 },
  { active: true, id: 2, name: 'Grace Hopper', role: 'editor', score: 95 },
  { active: false, id: 3, name: 'Linus Torvalds', role: 'viewer', score: 88 },
]

const { Column, Table } = TypedTable.of<Person>()

/**
 * Render the table's keyed row map as compact, read-only YAML.
 * @param rows - The current table rows.
 * @returns YAML text.
 */
function toYaml(rows: Map<TableKey, Person>): string {
  if (rows.size === 0) return '{}'

  return Array.from(rows.entries()).map(([key, row]) => [
    `${key}:`,
    `  id: ${row.id}`,
    `  name: ${JSON.stringify(row.name)}`,
    `  role: ${row.role}`,
    `  active: ${row.active}`,
    `  score: ${row.score}`,
  ].join('\n')).join('\n')
}

/**
 * Live example for an editable Table backed by a controlled keyed row map.
 *
 * The table emits the updated `Map<TableKey, Person>` through Editor
 * `onChange`; the demo renders that value beneath the table as read-only YAML.
 */
export class TableEditorExample extends Component<Record<string, never>, HTMLDivElement, State> {
  static displayName = 'TableEditorExample'

  get defaultState(): State {
    return {
      rows: new Map(INITIAL_ROWS.map(row => [row.id, { ...row }])),
    }
  }

  private handleRowsChange = (value: Iterable<Person> | Map<TableKey, Person>): void => {
    if (!(value instanceof Map)) return
    void this.setState({ rows: value })
  }

  content() {
    const { rows } = this.state
    const yaml = toYaml(rows)

    return (
      <div data-table-editor-example style={{ display: 'grid', gap: '1rem', maxWidth: '100%' }}>
        <div
          style={{
            border: '1px solid var(--basis-color-border-subtle)',
            borderRadius: '4px',
            maxWidth: '100%',
            overflow: 'hidden',
            width: 'fit-content',
          }}
        >
          <Table value={rows} onChange={this.handleRowsChange}>
            {Column.Text({ field: 'name', title: 'Name' })}
            {Column.Enum({ enum: ROLES, field: 'role', title: 'Role' })}
            {Column.Boolean({ field: 'active', title: 'Active' })}
            {Column.Number({ field: 'score', title: 'Score' })}
          </Table>
        </div>
        <div>
          <div style={{ fontFamily: 'monospace', fontSize: '0.75rem', marginBottom: '0.25rem' }}>onChange value (read-only .yml)</div>
          <pre
            aria-readonly="true"
            data-testid="table-editor-yaml"
            style={{
              background: 'var(--basis-color-surface-muted)',
              border: '1px solid var(--basis-color-border-subtle)',
              borderRadius: '4px',
              color: 'var(--basis-color-foreground)',
              fontFamily: 'monospace',
              fontSize: '0.75rem',
              lineHeight: 1.5,
              margin: 0,
              maxHeight: '18em',
              overflow: 'auto',
              padding: '0.75rem',
            }}
          >
            {yaml}
          </pre>
        </div>
      </div>
    )
  }
}
