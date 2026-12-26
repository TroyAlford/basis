/**
 * Bans alternative screenshot capture and comparison.
 *
 * `matchScreenshot` from `basis/testing` owns capture, baseline lookup,
 * comparison, and diff output.
 */

import type { ResolvedReference } from './imports'
import { fromSource, memberProperty } from './imports'
import { invocationRule } from './invocationRule'

const IMAGE_SOURCES: readonly string[] = [
  'blink-diff',
  'jest-image-snapshot',
  'jimp',
  'looks-same',
  'pixelmatch',
  'pngjs',
  'resemblejs',
  'sharp',
]

const SCREENSHOT_METHODS: ReadonlySet<string> = new Set([
  'screenshot',
  'toHaveScreenshot',
  'toMatchImageSnapshot',
])

// Whether a reference is an image capture or comparison library.
const isImageLibrary = (reference: ResolvedReference | null): boolean => (
  reference !== null && fromSource(reference, IMAGE_SOURCES)
)

export const noAlternativeScreenshots = invocationRule({
  description: 'Require the Basis screenshot matcher instead of custom capture or comparison.',
  message: [
    'Direct screenshot capture, image comparison, and screenshot assertions are not allowed.',
    ' Use `matchScreenshot` from `basis/testing` instead.',
  ].join(''),
  messageId: 'noAlternativeScreenshots',
  prohibited: (reference, node) => {
    const method = memberProperty(node.callee)
    return isImageLibrary(reference) || (method !== null && SCREENSHOT_METHODS.has(method))
  },
})
