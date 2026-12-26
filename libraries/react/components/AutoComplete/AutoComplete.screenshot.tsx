import * as React from 'react'
import { matchScreenshot, test } from '../../../testing'
import { gallery, TOLERANCE } from '../../testing/screenshotGallery'
import { AutoComplete } from './AutoComplete'

/**
 * The label for an autocomplete option.
 * @param option - The option.
 * @returns The option.
 */
function optionLabel(option: string): string {
  return option
}

/**
 * An empty autocomplete search.
 * @returns No options.
 */
async function noOptions(): Promise<string[]> {
  return []
}

test('renders its states', async () => {
  await matchScreenshot(gallery([
    ['closed', (
      <AutoComplete
        getOptionLabel={optionLabel}
        getOptionValue={optionLabel}
        placeholder="Search…"
        onSearch={noOptions}
      />
    )],
  ]), undefined, { maxDiffPixelRatio: TOLERANCE.maxDiffPixelRatio })
})
