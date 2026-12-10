import * as React from 'react'
import { STAGE_PATHS, StageContent } from '../components/StageContent'
import { Counter } from './components/Counter'

import './components/Application.styles.ts'

/** Context supplied by the E2E fixture server. */
export interface ApplicationContext {
  /** Label codes visible to the application request. */
  readonly labels?: readonly string[],
  /** Application path without its leading slash. */
  readonly path?: string,
}

/**
 * Minimal server fixture used by the application-level testing lane.
 * @param context - Server context for the current request.
 * @param context.labels - Label codes visible to the request.
 * @param context.path - Application path without its leading slash.
 * @returns The application markup.
 */
export const Application = ({
  labels = [],
  path = '',
}: ApplicationContext = {}): React.ReactNode => {
  let content: React.ReactNode
  if (STAGE_PATHS.has(path)) {
    content = React.createElement(StageContent, { path })
  } else {
    content = React.createElement(
      'ul',
      { 'data-testid': 'labels' },
      labels.map(code => React.createElement('li', { key: code }, code)),
    )
  }
  return React.createElement(
    React.Fragment,
    null,
    React.createElement('header', null, React.createElement('h1', null, 'Application')),
    React.createElement(
      'main',
      null,
      content,
      React.createElement('img', {
        'alt': 'asset',
        'data-testid': 'asset-image',
        'height': 16,
        'src': '/assets/e2e-image.svg',
        'width': 16,
      }),
      React.createElement('span', { 'data-testid': 'asset-font' }, 'Versioned font'),
      React.createElement(Counter),
    ),
  )
}
