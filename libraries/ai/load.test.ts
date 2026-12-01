import { AGENT_GUIDANCE } from 'basis/ai'
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { AGENT_GUIDANCE_MANIFEST } from './manifest'

const GUIDANCE_DIRECTORY = join(import.meta.dir, 'guidance')

describe('AI guidance loading', () => {
  test('loads the complete ordered payload through the public facade', () => {
    const expected = AGENT_GUIDANCE_MANIFEST.map(({ file, ...metadata }) => ({
      ...metadata,
      content: readFileSync(join(GUIDANCE_DIRECTORY, file), 'utf8'),
    }))

    expect(AGENT_GUIDANCE).toEqual(expected)
  })
})
