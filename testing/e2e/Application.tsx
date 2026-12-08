import * as React from 'react'
import { STAGE_PATHS, StageContent } from '../components/StageContent'

/** Context supplied by the E2E fixture server. */
export interface ApplicationContext {
  /** Application path without its leading slash. */
  readonly path?: string,
  /** Migration probe codes visible to the application request. */
  readonly probes?: readonly string[],
}

/**
 * Minimal server fixture used by the application-level testing lane.
 * @param context - Server context for the current request.
 * @param context.path - Application path without its leading slash.
 * @param context.probes - Migration probe codes visible to the request.
 * @returns The application markup.
 */
export const Application = ({
  path = '',
  probes = [],
}: ApplicationContext = {}): React.ReactNode => {
  let content: React.ReactNode
  if (STAGE_PATHS.has(path)) {
    content = React.createElement(StageContent, { path })
  } else {
    content = React.createElement(
      'ul',
      { 'data-testid': 'probes' },
      probes.map(code => React.createElement('li', { key: code }, code)),
    )
  }
  return React.createElement(
    React.Fragment,
    null,
    React.createElement('header', null, React.createElement('h1', null, 'Application')),
    React.createElement('main', null, content),
  )
}
