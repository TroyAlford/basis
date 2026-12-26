import { describe, expect, mock, test } from 'bun:test'
import * as React from 'react'
import { render } from '../../testing/render'
import { GripTopRight } from '../GripTopRight'
import { Lightning } from '../Lightning'
import { Plus } from '../Plus'

test('retains grip geometry and inherited icon behavior in subclasses', async () => {
  class CustomGrip extends GripTopRight {
    static displayName = 'CustomGrip'
  }
  const { node } = await render(<CustomGrip filled title="Drag" />)
  expect(node).toHaveClass('custom-grip', 'icon')
  expect(node).toHaveAttribute('aria-label', 'Drag')
  const circles = node.querySelectorAll('circle')
  expect(circles).toHaveLength(6)
  expect(circles[0]).toHaveAttribute('r', '14')
  expect(circles[0]).toHaveAttribute('stroke-width', '10')
})

describe('IconBase overlay', () => {
  test('places the overlay in the lower-right quadrant of the viewBox', async () => {
    const { node } = await render(<Lightning overlay={Plus} />)
    const overlay = node.querySelector('svg[data-overlay]:not([data-mask])')

    expect(overlay).not.toBeNull()
    expect(overlay?.getAttribute('height')).toBe('100')
    expect(overlay?.getAttribute('width')).toBe('100')
    expect(overlay?.getAttribute('x')).toBe('0')
    expect(overlay?.getAttribute('y')).toBe('0')
  })

  test('a component overlay inherits filled from the main icon', async () => {
    const outlined = await render(<Lightning overlay={Plus} />)
    expect(outlined.node.querySelector('svg[data-overlay]:not([data-mask]) path')?.getAttribute('fill'))
      .toBe('transparent')

    const filled = await render(<Lightning filled overlay={Plus} />)
    expect(filled.node.querySelector('svg[data-overlay]:not([data-mask]) path')?.getAttribute('fill'))
      .not.toBe('transparent')
  })

  test('an element overlay keeps its own filled', async () => {
    const filledOverlay = await render(<Lightning overlay={<Plus filled />} />)
    expect(filledOverlay.node.querySelector('g[mask] path')?.getAttribute('fill'))
      .toBe('transparent')
    expect(filledOverlay.node.querySelector('svg[data-overlay]:not([data-mask]) path')?.getAttribute('fill'))
      .not.toBe('transparent')

    const outlinedOverlay = await render(<Lightning filled overlay={<Plus />} />)
    expect(outlinedOverlay.node.querySelector('g[mask] path')?.getAttribute('fill'))
      .not.toBe('transparent')
    expect(outlinedOverlay.node.querySelector('svg[data-overlay]:not([data-mask]) path')?.getAttribute('fill'))
      .toBe('transparent')
  })

  test('masks the main icon with a filled extra-stroke copy of the overlay', async () => {
    const { node } = await render(<Lightning overlay={Plus} />)
    const mask = node.querySelector('mask')
    const masked = node.querySelector('g[mask]')
    const display = node.querySelector('svg[data-overlay]:not([data-mask])')
    const maskOverlay = mask?.querySelector('svg[data-overlay][data-mask]')

    expect(mask).not.toBeNull()
    expect(masked).not.toBeNull()
    expect(masked?.getAttribute('mask')).toBe(`url(#${mask?.id})`)
    expect(display?.getAttribute('stroke-width')).toBeNull()
    expect(maskOverlay).not.toBeNull()
    expect(maskOverlay?.getAttribute('stroke-width')).toBe('40')
    expect(maskOverlay?.querySelector('path')?.getAttribute('fill')).not.toBe('transparent')
  })
})

describe('IconBase interactivity semantics', () => {
  test('reflects filled and disabled state in attributes', async () => {
    const { node: outlined } = await render(<Plus />)
    expect(outlined).toHaveAttribute('data-filled', 'false')
    expect(outlined).not.toHaveAttribute('data-disabled')
    expect(outlined).not.toHaveAttribute('aria-disabled')

    const { node: filledDisabled } = await render(<Plus disabled filled />)
    expect(filledDisabled).toHaveAttribute('data-filled', 'true')
    expect(filledDisabled).toHaveAttribute('data-disabled', 'true')
    expect(filledDisabled).toHaveAttribute('aria-disabled', 'true')
  })

  test('a genuinely clickable icon is a focusable button', async () => {
    const { node } = await render(<Plus onClick={mock()} />)

    expect(node.getAttribute('role')).toBe('button')
    expect(node.getAttribute('tabindex')).toBe('0')
  })

  test('a non-clickable icon is an image', async () => {
    const { node } = await render(<Plus />)

    expect(node.getAttribute('role')).toBe('img')
    expect(node.getAttribute('tabindex')).toBeNull()
  })

  test('a disabled icon with an onClick is not exposed as clickable', async () => {
    const { node } = await render(<Plus disabled onClick={mock()} />)

    expect(node.getAttribute('role')).toBe('img')
    expect(node.getAttribute('tabindex')).toBeNull()
  })
})
