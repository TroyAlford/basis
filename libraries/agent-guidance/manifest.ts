import type { AgentGuidanceEntry } from './types'

/**
 * The neutral guidance documents shipped with Basis.
 *
 * These are source Markdown documents, not an agent-runtime format. A consumer
 * adapts them into its own skill, prompt, or instruction mechanism while this
 * manifest supplies stable identity and discovery metadata.
 */
export const AGENT_GUIDANCE_MANIFEST: readonly AgentGuidanceEntry[] = [
  {
    description: 'Canonical mutation, identity, schema, and generated-definition ownership for Basis server changes.',
    file: 'basis-server-architecture.md',
    id: 'basis-server-architecture',
    repositories: ['TroyAlford/basis'],
    title: 'Basis server architecture',
  },
  {
    description: 'Nearest implementation and test idioms for Basis changes, including complete SQL fixtures.',
    file: 'basis-review-idioms.md',
    id: 'basis-review-idioms',
    repositories: ['TroyAlford/basis'],
    title: 'Basis implementation idioms',
  },
]
