import { describe, expect, test } from 'bun:test'
import { WATCH_IGNORED } from './Builder'

describe('WATCH_IGNORED', () => {
  test('matches a dot entry by its basename, never an ancestor', () => {
    const dot = WATCH_IGNORED[0] as RegExp

    /*
     * A checkout under a hidden directory is still watched: the hidden segment
     * is an ancestor, not the entry being evaluated, so it must not match.
     */
    expect(dot.test('/home/me/.work/project/source/index.ts')).toBe(false)
    expect(dot.test('/home/me/.ai/agent/worktrees/project/source/index.ts')).toBe(false)

    // Dot entries inside the tree are still ignored, as dot files.
    expect(dot.test('/home/me/project/source/.env')).toBe(true)
    expect(dot.test('/home/me/project/source/.cache')).toBe(true)
  })
})
