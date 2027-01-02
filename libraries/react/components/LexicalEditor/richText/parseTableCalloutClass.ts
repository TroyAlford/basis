import { CalloutVariant } from './CalloutVariant'

const VARIANTS = new Set<string>(Object.values(CalloutVariant))
const CHROME = new Set(['callout', 'floater', 'info-box', ...VARIANTS])

interface TableCalloutClass {
  float?: string,
  rest: string,
  variant: string,
}

/**
 * Reads old table chrome classes (`callout`, variant, `floater left/right`).
 * @param className - The table `class` attribute.
 * @returns Callout props and leftover classes, or `null` when this is not a callout table.
 */
export function parseTableCalloutClass(className: string): TableCalloutClass | null {
  const tokens = className.split(/\s+/).filter(Boolean)
  if (!tokens.includes('callout')) return null
  const floater = tokens.includes('floater')
  const strip = new Set(CHROME)
  if (floater) {
    strip.add('left')
    strip.add('right')
  }
  const variant = tokens.find(token => VARIANTS.has(token)) ?? CalloutVariant.Info
  const float = floater && tokens.includes('left')
    ? 'left'
    : floater && tokens.includes('right')
      ? 'right'
      : undefined
  return {
    float,
    rest: tokens.filter(token => !strip.has(token)).join(' '),
    variant,
  }
}
