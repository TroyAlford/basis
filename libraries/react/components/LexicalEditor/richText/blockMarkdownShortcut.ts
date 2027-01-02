/**
 * A markdown-style prefix typed at the start of an HTML block.
 */
export type BlockMarkdownShortcut =
  | { kind: 'heading', tag: string }
  | { kind: 'ol' }
  | { kind: 'quote' }
  | { kind: 'ul' }

/**
 * Maps a caret prefix (no trailing space) to a block conversion.
 * `#.` is an ordered list so it is not treated as `h1`.
 * @param prefix - Text from the start of the block up to the caret.
 * @returns The shortcut, or `null` when the prefix is not a marker.
 */
export function blockMarkdownShortcut(prefix: string): BlockMarkdownShortcut | null {
  if (prefix === '#.') return { kind: 'ol' }
  const heading = /^(#{1,6})$/.exec(prefix)
  if (heading) return { kind: 'heading', tag: `h${heading[1].length}` }
  if (prefix === '>') return { kind: 'quote' }
  if (prefix === '*') return { kind: 'ul' }
  if (/^\d+\.$/.test(prefix)) return { kind: 'ol' }
  return null
}
