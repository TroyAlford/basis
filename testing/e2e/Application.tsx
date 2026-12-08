import * as React from 'react'

/** Context supplied by the E2E fixture server. */
export interface ApplicationContext {
  /** Migration probe codes visible to the application request. */
  readonly probes?: readonly string[],
}

/**
 * Minimal server fixture used by the application-level testing lane.
 * @param context - Server context for the current request.
 * @param context.probes - Migration probe codes for this request.
 * @returns The application markup.
 */
export const Application = ({ probes = [] }: ApplicationContext = {}): React.ReactNode => React.createElement(
  React.Fragment,
  null,
  React.createElement('header', null, React.createElement('h1', null, 'Application')),
  React.createElement(
    'main',
    null,
    React.createElement('div', {
      'data-testid': 'swatch',
      'style': { background: '#137cbd', height: 32, width: 32 },
    }),
    React.createElement(
      'ul',
      { 'data-testid': 'probes' },
      probes.map(code => React.createElement('li', { key: code }, code)),
    ),
  ),
)
