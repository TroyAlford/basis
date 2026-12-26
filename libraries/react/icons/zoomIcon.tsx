import * as React from 'react'
import { IconBase } from './IconBase/IconBase'
import { Path } from './parts/Path'

const lens = 'M50 -15C50 -0.6562 45.3438 12.5938 37.5 23.3438L77.0625 62.9375C80.9688 66.8438 80.9688 73.1875 77.0625 77.0938S66.8125 81 62.9063 77.0938L23.3438 37.5C12.5938 45.3438 -0.6562 50 -15 50C-50.9062 50 -80 20.9063 -80 -15S-50.9062 -80 -15 -80S50 -50.9062 50 -15Z'

/**
 * Compose the shared magnifier and its masked detail.
 * @param name - Detail label and mask name.
 * @param d - Detail path.
 * @returns A subclassable zoom icon.
 */
export function zoomIcon(name: 'minus' | 'plus', d: string) {
  return class extends IconBase {
    renderContent = (): React.ReactNode => {
      const detail = <Path d={d} data-name={name} />
      const mask = this.mask(name, React.cloneElement(detail, { fill: true }))
      return (
        <>
          <defs>{mask}</defs>
          <Path
            d={lens}
            data-name={`magnifying-glass-${name}`}
            fill={this.props.filled}
            mask={mask.props.url}
            stroke={10}
          />
          {!this.props.filled && detail}
        </>
      )
    }
  }
}
