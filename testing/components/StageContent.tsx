import { AnchorPoint, Await, Button, Component, Pin, Theme, Toolbar, Tooltip, TypedTable } from 'basis/react'
import * as React from 'react'
import { OverlayStage } from './OverlayStage'

/** One row rendered by the live table stage. */
interface TableRow {
  actions: string,
  id: number,
  name: string,
  value: string,
}

const TABLE_ROWS: TableRow[] = Array.from({ length: 30 }, (_, index) => ({
  actions: `Action ${index}`,
  id: index,
  name: `Row ${index}`,
  value: `Value ${index}`,
}))

const { Column, Table } = TypedTable.of<TableRow>()

/**
 * A pinned cell whose tooltip opens upward over the sticky header.
 * @param props - The cell props.
 * @param props.row - The row being rendered.
 * @param props.value - The cell value.
 * @returns The cell content.
 */
const TooltipCell = (props: { row: TableRow, value: unknown }): React.ReactElement => (
  <span style={{ display: 'inline-block' }}>
    {String(props.value)}
    {props.row.id === 0 && (
      <Tooltip visible anchorPoint={AnchorPoint.Top} offset={4}>Above the header</Tooltip>
    )}
  </span>
)

/**
 * Build the bounded table stage used by the stacking tests.
 * @param name - The rendered Name column.
 * @returns The stage content.
 */
const tableStage = (name: React.ReactNode): React.ReactNode => (
  <div style={{ padding: 24 }}>
    <Table readOnly style={{ maxHeight: '9em', overflow: 'auto', width: '26em' }} value={TABLE_ROWS}>
      {name}
      {Column.Text({ field: 'value', title: 'Value' })}
      {Column.Text({ field: 'actions', pin: Pin.Right, title: 'Actions' })}
    </Table>
  </div>
)

class ToolbarStage extends Component<object, HTMLDivElement, { show: boolean }> {
  static displayName = 'ToolbarStage'

  override get defaultState() { return { show: false } }

  content(): React.ReactNode {
    return (
      <>
        <Button onActivate={() => this.setState({ show: !this.state.show })}>Toggle</Button>
        <div style={{ width: 420 }}>
          <Toolbar>
            {this.state.show && <Button key="a">A</Button>}
            <Button key="b">B</Button>
          </Toolbar>
        </div>
        <div style={{ width: 85 }}>
          <Toolbar>
            <Button>Fixed</Button>
            {this.state.show && <Button key="a">First action</Button>}
            <Button key="b">Second action</Button>
          </Toolbar>
        </div>
      </>
    )
  }
}

const STAGES: Record<string, React.ReactNode> = {
  'await': (
    <Await fallback={<span>Loading…</span>}>{Promise.resolve(<span>Loaded content</span>)}</Await>
  ),
  'overlay': <OverlayStage />,
  'table': tableStage(Column.Text({ field: 'name', pin: Pin.Left, title: 'Name' })),
  'table-tooltip': tableStage(Column.Text({
    component: TooltipCell,
    field: 'name',
    pin: Pin.Left,
    title: 'Name',
  })),
  'toolbar': <ToolbarStage />,
  'tooltip': (
    <div style={{ display: 'inline-block', padding: 80 }}>
      <div style={{ display: 'inline-block', height: 40, position: 'relative', width: 120 }}>
        <Tooltip visible anchorPoint={AnchorPoint.Top}>Tooltip content</Tooltip>
      </div>
    </div>
  ),
}

/** The component-stage paths the shared E2E application serves. */
export const STAGE_PATHS = new Set(Object.keys(STAGES))

/**
 * Render one mounted component stage.
 * @param props - Stage path.
 * @param props.path - One entry from {@link STAGE_PATHS}.
 * @returns The live component stage.
 */
export const StageContent = ({ path }: { readonly path: string }): React.ReactNode => (
  <>
    <Theme />
    <div id="stage" style={{ background: '#fff', display: 'inline-block', padding: 24 }}>
      {STAGES[path] ?? <span>Unknown component: {path}</span>}
    </div>
  </>
)
