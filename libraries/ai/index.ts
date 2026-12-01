/**
 * Neutral implementation guidance for coding agents working in Basis.
 *
 * Basis owns the source guidance and its stable manifest. Agent runtimes own
 * the adaptation into their own skill or instruction format.
 */
export { AGENT_GUIDANCE } from './load'
export { AGENT_GUIDANCE_MANIFEST } from './manifest'
export type { AgentGuidanceDocument, AgentGuidanceEntry } from './types'
