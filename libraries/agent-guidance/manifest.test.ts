import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { AGENT_GUIDANCE_MANIFEST } from './manifest'

const GUIDANCE_DIRECTORY = join(import.meta.dir, 'guidance')

describe('agent guidance manifest', () => {
  test('uses unique kebab-case identifiers', () => {
    const ids = AGENT_GUIDANCE_MANIFEST.map(entry => entry.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) expect(id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
  })

  test('describes every document for agent discovery', () => {
    for (const entry of AGENT_GUIDANCE_MANIFEST) {
      expect(entry.description.length).toBeGreaterThan(0)
      expect(entry.title.length).toBeGreaterThan(0)
      expect(entry.repositories).toContain('TroyAlford/basis')
    }
  })

  test('points at checked-in Markdown documents', () => {
    for (const entry of AGENT_GUIDANCE_MANIFEST) {
      const path = join(GUIDANCE_DIRECTORY, entry.file)
      expect(existsSync(path)).toBe(true)
      const content = readFileSync(path, 'utf8')
      expect(content.startsWith('# ')).toBe(true)
      expect(content.trim().length).toBeGreaterThan(0)
    }
  })
})
