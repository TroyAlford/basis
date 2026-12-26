import * as React from 'react'
import { IconBase } from './IconBase/IconBase'
import { Circle } from './parts/Circle'

/**
 * Build a grip from its ordered circle centers.
 * @param positions - Centers in the icon view box.
 * @param radius - Circle radius.
 * @param stroke - Optional stroke override.
 * @returns A subclassable grip icon.
 */
export function gripIcon(positions: [number, number][], radius: number, stroke?: number) {
  return class extends IconBase {
    renderContent = (): React.ReactNode => positions.map(position => (
      <Circle
        key={position.join(',')}
        fill={this.props.filled}
        position={position}
        radius={radius}
        stroke={stroke}
      />
    ))
  }
}
