import { expect, mock, test } from 'bun:test'
import * as React from 'react'
import { Component } from '../components/Component/Component'
import { render } from '../testing/render'
import type { Mixin } from '../types/Mixin'
import type { IActivatable } from './Activatable'
import { Activatable } from './Activatable'

class Action extends Component<IActivatable> {
  static displayName = 'Action'
  static get mixins(): Set<Mixin> { return super.mixins.add(Activatable) }
}

test('activates once per click, Enter or Space and ignores other keys', async () => {
  const onActivate = mock()
  const { node } = await render(<Action onActivate={onActivate} />)
  node.click()
  for (const key of ['Enter', ' ', 'Tab']) {
    node.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key }))
  }
  expect(onActivate).toHaveBeenCalledTimes(3)
  expect(onActivate.mock.calls.map(([event]) => event.type)).toEqual(['click', 'keydown', 'keydown'])
})

test('blocks keyboard and pointer activation when disabled or read-only', async () => {
  for (const props of [{ disabled: true }, { readOnly: true }]) {
    const onActivate = mock()
    const { node } = await render(<Action {...props} onActivate={onActivate} />)
    node.click()
    node.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }))
    expect(onActivate).not.toHaveBeenCalled()
  }
})
