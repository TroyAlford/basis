/**
 * Bans alternative test renderers.
 *
 * Basis tests mount components with `render`, drive them with `Simulate`, and
 * await updates with `waitFor` from `basis/testing`.
 */

import type { ResolvedReference } from './imports'
import { exportPath, normalizeSource } from './imports'
import { invocationRule } from './invocationRule'

const TESTING_LIBRARY_PREFIX = '@testing-library/'

const ALTERNATIVE_SOURCES: readonly string[] = [
  'enzyme',
  'react-dom/test-utils',
  'react-test-renderer',
]

const ENZYME_PACKAGE = /^enzyme(?:-|$)/

const REACT_DOM_METHODS: ReadonlySet<string> = new Set(['createRoot', 'hydrate', 'render'])

// Whether a reference names an alternative renderer API.
const isAlternativeRenderer = (reference: ResolvedReference | null): boolean => {
  if (!reference || reference.origin.kind !== 'module') return false
  const source = normalizeSource(reference.origin.source)
  if (source.startsWith(TESTING_LIBRARY_PREFIX)) return true
  if (ALTERNATIVE_SOURCES.includes(source)) return true
  if (ENZYME_PACKAGE.test(source)) return true

  const path = exportPath(reference)
  if (source === 'react-dom/client') return true
  if (source !== 'react-dom') return false
  const [name] = path
  return path.length === 1 && name !== undefined && REACT_DOM_METHODS.has(name)
}

export const noAlternativeTestRenderer = invocationRule({
  description: 'Require the Basis testing renderer instead of an alternative renderer.',
  message: [
    'Alternative test renderers are not allowed.',
    ' Use `render`, `Simulate`, and `waitFor` from `basis/testing` instead.',
  ].join(''),
  messageId: 'noAlternativeTestRenderer',
  prohibited: isAlternativeRenderer,
})
