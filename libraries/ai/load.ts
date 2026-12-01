import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { AGENT_GUIDANCE_MANIFEST } from './manifest'
import type { AgentGuidanceDocument } from './types'

/**
 * Guidance documents with their Markdown content loaded.
 *
 * Loading is thin and deterministic: the manifest owns metadata and file
 * names, while this module is the only place that touches the filesystem.
 */
export const AGENT_GUIDANCE: readonly AgentGuidanceDocument[] = AGENT_GUIDANCE_MANIFEST.map(entry => {
  const { file, ...metadata } = entry
  return {
    ...metadata,
    content: readFileSync(join(import.meta.dir, 'guidance', file), 'utf8'),
  }
})
