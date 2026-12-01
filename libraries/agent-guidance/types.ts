/** A guidance document listed in the shipped manifest. */
export interface AgentGuidanceEntry {
  /** Short description an agent runtime can use to advertise the guidance. */
  readonly description: string,
  /** Markdown file name inside the `guidance` directory. */
  readonly file: string,
  /** Stable kebab-case identifier for the guidance. */
  readonly id: string,
  /** Repositories the guidance applies to, when it is repository-specific. */
  readonly repositories?: readonly string[],
  /** Human-readable title. */
  readonly title: string,
}

/** A guidance document with its Markdown content loaded. */
export interface AgentGuidanceDocument extends Omit<AgentGuidanceEntry, 'file'> {
  /** Markdown guidance content. */
  readonly content: string,
}
