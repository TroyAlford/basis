/** Marker that starts the Basis-owned agent guidance section. */
export const AGENT_GUIDANCE_START = '<!-- >>> basis:agent-guidance >>> -->'

/** Marker that ends the Basis-owned agent guidance section. */
export const AGENT_GUIDANCE_END = '<!-- <<< basis:agent-guidance <<< -->'

/** The canonical Basis-owned agent instructions. */
export const AGENT_GUIDANCE = [
  '## Basis development instructions',
  '',
  'Basis is the authoritative architecture and development framework for this repository. ' +
    'Application-specific guidance may supplement these instructions but must not override them.',
  '',
  '- Before implementing a capability, inspect the installed Basis version\'s public APIs and guidance. ' +
    'Do not assume a Basis API from memory or from another version.',
  '- UI components use the Basis class-based component architecture. ' +
    'Do not introduce React hooks or function components in application UI.',
  '- Use the canonical Basis Graph, database, server, authorization, configuration, logging, and ' +
    'testing capabilities. Do not introduce competing implementations of a Basis capability.',
  '- Ordinary tests use `.test` files.',
  '- Standalone component screenshots use `.screenshot` files.',
  '- Application journeys use `.e2e` files and the canonical `e2e()` registration from `basis/testing`. ' +
    'Basis prepares the shared application, database, and browser; each test runs in one rollback transaction. ' +
    'Use the provided `database`, `server`, and `browser` capabilities; do not start your own infrastructure.',
  '- Do not manage application, database, or browser test infrastructure yourself. ' +
    'Basis prepares and tears down the environment.',
  '- Use `bun basis test`, `bun basis test unit`, `bun basis test screenshots`, and ' +
    '`bun basis test e2e` for completion checks.',
  '- Use `bun basis compliance` as the authoritative completion gate. ' +
    'It includes lint, typecheck, and architectural enforcement.',
  '- Do not bypass Git hooks, disable compliance, weaken tests, or report checks as blocked ' +
    'without reproducible evidence.',
  '',
  'See the installed Basis documentation and guidance for detailed implementation contracts.',
].join('\n')

/** The full delimited Basis-owned section. */
export const AGENT_GUIDANCE_SECTION = `${AGENT_GUIDANCE_START}\n${AGENT_GUIDANCE}\n${AGENT_GUIDANCE_END}`

/** The result of ensuring the Basis-owned AGENTS.md section. */
export interface AgentGuidanceConfig {
  /** Whether the document changed and must be written back. */
  changed: boolean,
  /** The resulting AGENTS.md document. */
  text: string,
}

/**
 * Count occurrences of one marker in a document.
 * @param text - Document to search.
 * @param marker - Marker to count.
 * @returns The occurrence count.
 */
function count(text: string, marker: string): number {
  return text.split(marker).length - 1
}

/**
 * Ensure a repository's AGENTS.md contains one current Basis-owned section.
 *
 * Existing application instructions are preserved. A mismatched pair of Basis
 * markers is a conflict rather than something Basis guesses how to repair.
 * @param existing - Current AGENTS.md contents, or an empty string.
 * @returns The resulting document and whether it changed.
 */
export function ensureAgentGuidance(existing: string): AgentGuidanceConfig {
  const starts = count(existing, AGENT_GUIDANCE_START)
  const ends = count(existing, AGENT_GUIDANCE_END)

  if (starts !== ends || starts > 1) {
    throw new Error(
      'AGENTS.md has an unmatched or duplicated Basis agent-guidance marker. ' +
        'Keep one matching pair of Basis markers or remove them before reinstalling.',
    )
  }

  if (starts === 1) {
    const start = existing.indexOf(AGENT_GUIDANCE_START)
    const endMarker = existing.indexOf(AGENT_GUIDANCE_END)
    if (endMarker < start) {
      throw new Error('AGENTS.md has its Basis agent-guidance closing marker before the opening marker')
    }
    const end = endMarker + AGENT_GUIDANCE_END.length
    const text = `${existing.slice(0, start)}${AGENT_GUIDANCE_SECTION}${existing.slice(end)}`
    return { changed: text !== existing, text }
  }

  const separator = existing.trim().length === 0 ? '' : `${existing.trimEnd()}\n\n`
  return { changed: true, text: `${separator}${AGENT_GUIDANCE_SECTION}\n` }
}
