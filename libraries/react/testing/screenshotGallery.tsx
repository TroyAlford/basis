import type * as React from 'react'

/** Antialiasing differs across machines; absorb it the way the other snapshots do. */
export const TOLERANCE = { maxDiffPixelRatio: 0.01 }

/** A small, deterministic placeholder image for image-bearing components. */
export const IMAGE = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="100">' +
  '<rect width="160" height="100" fill="#dbeafe"/><text x="80" y="54" fill="#2563eb"' +
  ' font-family="sans-serif" font-size="16" text-anchor="middle">image</text></svg>',
)}`

const GALLERY_STYLE: React.CSSProperties = {
  alignItems: 'flex-start',
  background: '#fff',
  display: 'flex',
  flexWrap: 'wrap',
  gap: 20,
  // Room for an open popup (EnumEditor/DropdownMenu) to fall inside the capture.
  minHeight: 180,
  padding: 16,
}

const LABEL: React.CSSProperties = {
  color: '#666',
  font: '600 11px system-ui, sans-serif',
}

const CELL: React.CSSProperties = {
  alignItems: 'center',
  display: 'inline-flex',
  minHeight: 32,
}

export const SIZED_IMAGE: React.CSSProperties = { display: 'inline-flex', height: 100, width: 160 }

export const SIZED_CAROUSEL: React.CSSProperties = { display: 'inline-flex', height: 160, width: 260 }

export const SIZED_EDITOR: React.CSSProperties = { display: 'inline-flex', width: 120 }

/**
 * Lay out labelled component states in a wrap row.
 * @param states - Labelled states.
 * @returns The gallery element.
 */
export function gallery(states: [string, React.ReactNode][]): React.ReactElement {
  return (
    <div style={GALLERY_STYLE}>
      {states.map(([label, node]) => (
        <div key={label} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={LABEL}>{label}</span>
          <span style={CELL}>{node}</span>
        </div>
      ))}
    </div>
  )
}
