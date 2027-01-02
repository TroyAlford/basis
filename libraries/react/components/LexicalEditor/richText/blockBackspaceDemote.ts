/**
 * Tag to convert to when Backspace is pressed at the start of an HTML block.
 * Headings step down one level; h1 and blockquote become paragraphs.
 * @param tag - Current block tag (`h1`–`h6`, `blockquote`, `p`, …).
 * @returns Replacement tag, or `null` when Backspace should not retarget.
 */
export function blockBackspaceDemote(tag: string): string | null {
  const current = tag.toLowerCase()
  if (current === 'blockquote' || current === 'h1') return 'p'
  const heading = /^h([2-6])$/.exec(current)
  if (!heading) return null
  return `h${Number(heading[1]) - 1}`
}
