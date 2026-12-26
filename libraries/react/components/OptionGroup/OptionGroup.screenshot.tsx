import * as React from 'react'
import { matchScreenshot, test } from '../../../testing'
import { gallery } from '../../testing/screenshotGallery'
import { Orientation } from '../../types/Orientation'
import { ToggleEditor } from '../ToggleEditor/ToggleEditor'
import { OptionGroup } from './OptionGroup'

const optionItems = (
  <>
    <OptionGroup.Option data="a">Alpha</OptionGroup.Option>
    <OptionGroup.Option data="b">Beta</OptionGroup.Option>
  </>
)
const buttonItems = (
  <>
    <ToggleEditor data="a" off="Alpha" on="Alpha" />
    <ToggleEditor data="b" off="Beta" on="Beta" />
    <ToggleEditor data="c" off="Gamma" on="Gamma" />
  </>
)

test('renders its states', async () => {
  await matchScreenshot(gallery([
    ['vertical', (
      <OptionGroup initialValue="a">{optionItems}</OptionGroup>
    )],
    ['horizontal', (
      <OptionGroup initialValue="a" orientation={Orientation.Horizontal}>{optionItems}</OptionGroup>
    )],
    ['multiple', (
      <OptionGroup multiple initialValue={['a', 'b']}>{optionItems}</OptionGroup>
    )],
    ['disabled', (
      <OptionGroup initialValue="a">
        <OptionGroup.Option data="a">Alpha</OptionGroup.Option>
        <OptionGroup.Option disabled data="b">Beta</OptionGroup.Option>
      </OptionGroup>
    )],
    ['read-only', (
      <OptionGroup readOnly initialValue="a">{optionItems}</OptionGroup>
    )],
    ['buttons-horizontal', (
      <OptionGroup initialValue="a" orientation={Orientation.Horizontal}>{buttonItems}</OptionGroup>
    )],
    ['buttons-vertical', (
      <OptionGroup initialValue="a">{buttonItems}</OptionGroup>
    )],
    ['buttons-disabled', (
      <OptionGroup initialValue="a" orientation={Orientation.Horizontal}>
        <ToggleEditor data="a" off="Alpha" on="Alpha" />
        <ToggleEditor disabled data="b" off="Beta" on="Beta" />
        <ToggleEditor data="c" off="Gamma" on="Gamma" />
      </OptionGroup>
    )],
  ]), undefined, { maxDiffPixelRatio: 0.05 })
})
