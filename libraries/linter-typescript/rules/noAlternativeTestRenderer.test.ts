import { describe, expect, test } from 'bun:test'
import { lintCases } from './complianceTestUtils'

describe('noAlternativeTestRenderer', () => {
  const cases = lintCases('noAlternativeTestRenderer', 'fixture.test.tsx', [
    {
      code: 'import { render } from \'@testing-library/react\'\nrender(<div />)',
      expected: 1,
      name: 'reports Testing Library render',
    },
    {
      code: 'import { render as mount } from \'@testing-library/react\'\nmount(<div />)',
      expected: 1,
      name: 'reports an aliased Testing Library render',
    },
    {
      code: 'import * as testing from \'@testing-library/react\'\ntesting.render(<div />)',
      expected: 1,
      name: 'reports a Testing Library namespace member',
    },
    {
      code: 'import { within } from \'@testing-library/dom\'\nwithin(document.body)',
      expected: 1,
      name: 'reports Testing Library DOM queries',
    },
    {
      code: 'import userEvent from \'@testing-library/user-event\'\nawait userEvent.click(document.body)',
      expected: 1,
      name: 'reports user-event',
    },
    {
      code: 'import TestRenderer from \'react-test-renderer\'\nTestRenderer.create(<div />)',
      expected: 1,
      name: 'reports react-test-renderer',
    },
    {
      code: 'const { create } = require(\'react-test-renderer\')\ncreate(<div />)',
      expected: 1,
      name: 'reports a react-test-renderer require',
    },
    {
      code: 'import { shallow } from \'enzyme\'\nshallow(<div />)',
      expected: 1,
      name: 'reports enzyme shallow',
    },
    {
      code: 'import Adapter from \'enzyme-adapter-react-19\'\nnew Adapter()',
      expected: 1,
      name: 'reports an enzyme adapter',
    },
    {
      code: 'import { createRoot } from \'react-dom/client\'\ncreateRoot(document.body)',
      expected: 1,
      name: 'reports react-dom/client createRoot',
    },
    {
      code: 'import { createRoot as mount } from \'react-dom/client\'\nmount(document.body)',
      expected: 1,
      name: 'reports a react-dom/client alias',
    },
    {
      code: 'import ReactDOM from \'react-dom\'\nReactDOM.render(<div />, document.body)',
      expected: 1,
      name: 'reports ReactDOM.render',
    },
    {
      code: 'import * as ReactDOM from \'react-dom\'\nReactDOM.hydrate(<div />, document.body)',
      expected: 1,
      name: 'reports ReactDOM.hydrate',
    },
    {
      code: 'import { act } from \'react-dom/test-utils\'\nawait act(async () => undefined)',
      expected: 1,
      name: 'reports react-dom/test-utils act',
    },
    {
      code: [
        'import type { ReactTestRenderer } from \'react-test-renderer\'',
        'const value: ReactTestRenderer | null = null',
      ].join('\n'),
      expected: 0,
      name: 'allows type-only renderer imports',
    },
    {
      code: [
        'import { render, Simulate, waitFor } from \'basis/testing\'',
        'render(<div />)',
        'Simulate.click(document.body)',
        'await waitFor(() => undefined)',
      ].join('\n'),
      expected: 0,
      name: 'allows the Basis testing renderer',
    },
  ])
  test.each(cases)('$name', ({ expected, messages }) => {
    expect(messages).toHaveLength(expected)
    if (expected) {
      expect(messages[0]?.messageId).toBe('noAlternativeTestRenderer')
      expect(messages[0]?.message).toContain('basis/testing')
    }
  })
})
