import { Button, Component, Table } from 'basis/react'

interface RecordRow {
  active: boolean,
  faction: string,
  id: number,
  location: string,
  power: number,
  recharge: number | null,
  region: string,
}

const RECORDS: RecordRow[] = [
  {
    active: true,
    faction: 'Explorers',
    id: 1,
    location: 'North Observatory',
    power: 300,
    recharge: 14,
    region: 'Highlands',
  },
  { active: true, faction: 'Explorers', id: 2, location: 'Flooded Archive', power: 50, recharge: 7, region: 'Coast' },
  {
    active: false,
    faction: 'Archivists',
    id: 3,
    location: 'Deep Library',
    power: 1250,
    recharge: null,
    region: 'Capital',
  },
  { active: true, faction: 'Wardens', id: 4, location: 'Mountain Gate', power: 500, recharge: 21, region: 'Highlands' },
  { active: false, faction: 'Wardens', id: 5, location: 'East Watch', power: 80, recharge: null, region: 'Coast' },
  { active: true, faction: 'Archivists', id: 6, location: 'Sunken Court', power: 600, recharge: 30, region: 'Coast' },
  { active: true, faction: 'Explorers', id: 7, location: 'Silver Hall', power: 100, recharge: 5, region: 'Capital' },
  {
    active: false,
    faction: 'Explorers',
    id: 8,
    location: 'West Crossing',
    power: 20,
    recharge: null,
    region: 'Highlands',
  },
  { active: true, faction: 'Wardens', id: 9, location: 'River Fort', power: 240, recharge: 9, region: 'Capital' },
  {
    active: true,
    faction: 'Archivists',
    id: 10,
    location: 'Hidden Vault',
    power: 2000,
    recharge: 40,
    region: 'Highlands',
  },
]

/** Resize the same table; its data, sort, filters and page never change owner. */
export class TableResponsiveExample extends Component<object, HTMLDivElement, { width: number }> {
  static displayName = 'TableResponsiveExample'

  override get defaultState() { return { width: 760 } }

  content() {
    const { width } = this.state
    return (
      <div data-responsive-table-example>
        <div style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: '.5em', marginBottom: '.75em' }}>
          <Button aria-pressed={width === 760} onActivate={() => this.setState({ width: 760 })}>Desktop</Button>
          <Button aria-pressed={width === 360} onActivate={() => this.setState({ width: 360 })}>Mobile</Button>
          <label>
            Container width: {width}px
            <input
              aria-label="Table container width"
              max={760}
              min={320}
              type="range"
              value={width}
              onChange={event => this.setState({ width: Number(event.target.value) })}
            />
          </label>
        </div>
        <div style={{
          border: '1px solid var(--basis-color-border-subtle)', borderRadius: '.4em', maxWidth: '100%', width,
        }}
        >
          <Table<RecordRow>
            data={RECORDS}
            pageSize={6}
            style={{ maxHeight: 'min(420px, 70dvh)' }}
            columns={[
              { field: 'location', header: true, title: 'Location' },
              { field: 'region', title: 'Region' },
              { field: 'faction', title: 'Faction' },
              { field: 'recharge', title: 'Recharge (days)' },
              { field: 'power', title: 'Power' },
              { field: 'active', title: 'Active' },
            ]}
          />
        </div>
      </div>
    )
  }
}
