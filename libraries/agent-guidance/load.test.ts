import { AGENT_GUIDANCE as CONSUMER_GUIDANCE } from 'basis/agent-guidance'
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { AGENT_GUIDANCE } from './load'
import { AGENT_GUIDANCE_MANIFEST } from './manifest'

const GUIDANCE_DIRECTORY = join(import.meta.dir, 'guidance')

describe('agent guidance loading', () => {
  test('resolves through the consumer boundary', () => {
    expect(CONSUMER_GUIDANCE.map(document => document.id)).toEqual(
      AGENT_GUIDANCE.map(document => document.id),
    )
  })
  test('loads every manifest entry', () => {
    expect(AGENT_GUIDANCE).toHaveLength(AGENT_GUIDANCE_MANIFEST.length)
    expect(AGENT_GUIDANCE.map(document => document.id)).toEqual(
      AGENT_GUIDANCE_MANIFEST.map(entry => entry.id),
    )
  })

  test('loads the checked-in content for each document', () => {
    for (const [index, entry] of AGENT_GUIDANCE_MANIFEST.entries()) {
      expect(AGENT_GUIDANCE[index]?.content).toBe(
        readFileSync(join(GUIDANCE_DIRECTORY, entry.file), 'utf8'),
      )
    }
  })

  test('names the current canonical server owners', () => {
    const architecture = AGENT_GUIDANCE.find(document => document.id === 'basis-server-architecture')
    expect(architecture?.content).toContain('mutationRunner')
    expect(architecture?.content).toContain('Authorization')
    expect(architecture?.content).toContain('Schema.ts')
    expect(architecture?.content).toContain('toMatchSQL')
  })

  test('names the current test idioms', () => {
    const idioms = AGENT_GUIDANCE.find(document => document.id === 'basis-review-idioms')
    expect(idioms?.content).toContain('Mutation.test.ts')
    expect(idioms?.content).toContain('Schema.e2e.ts')
    expect(idioms?.content).toContain('Authorization.e2e.ts')
    expect(idioms?.content).toContain('toMatchSQL')
  })
})
