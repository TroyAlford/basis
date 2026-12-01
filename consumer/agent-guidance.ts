/**
 * Consumer-facing entrypoint for Basis agent guidance.
 *
 * Re-exports the neutral manifest and Markdown content so an agent runtime can
 * adapt it to its own skill or instruction format from the pinned Basis release.
 */
export * from '../libraries/agent-guidance'
