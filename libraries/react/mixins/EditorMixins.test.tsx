import { expect, test } from 'bun:test'
import * as React from 'react'
import { Component } from '../components/Component/Component'
import { render } from '../testing/render'
import type { Mixin } from '../types/Mixin'
import type { IAccessible } from './Accessible'
import { Accessible } from './Accessible'
import type { IPlaceholder } from './Placeholder'
import { Placeholder } from './Placeholder'
import type { IPrefixSuffix } from './PrefixSuffix'
import { PrefixSuffix } from './PrefixSuffix'

class Control extends Component<IAccessible & IPlaceholder & IPrefixSuffix> {
  static displayName = 'Control'
  static get mixins(): Set<Mixin> { return super.mixins.add(PrefixSuffix).add(Accessible).add(Placeholder) }

  content(): React.ReactNode { return super.content(<input />) }
}

test('maps accessibility attributes onto the interactive element', async () => {
  const { node } = await render(
    <Control
      invalid
      describedBy="help"
      errorMessage="error"
      hasPopup="listbox"
      label="Name"
      labelledBy="title"
    />,
  )
  const input = node.querySelector('input')
  expect(input).toHaveAttribute('aria-describedby', 'help')
  expect(input).toHaveAttribute('aria-errormessage', 'error')
  expect(input).toHaveAttribute('aria-haspopup', 'listbox')
  expect(input).toHaveAttribute('aria-invalid', 'true')
  expect(input).toHaveAttribute('aria-label', 'Name')
  expect(input).toHaveAttribute('aria-labelledby', 'title')
})

test('applies placeholder before wrapping the control in prefix and suffix content', async () => {
  const { node } = await render(<Control placeholder="Enter name" prefix="[" suffix="]" />)
  expect(node).toHaveAttribute('data-has-prefix', 'true')
  expect(node).toHaveAttribute('data-has-suffix', 'true')
  expect(node.children[0]).toHaveTextContent('[')
  expect(node.children[1]).toHaveAttribute('placeholder', 'Enter name')
  expect(node.children[2]).toHaveTextContent(']')
})
