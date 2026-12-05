/**
 * The bundler plugin a consuming app's `bunfig.toml` must reference so Bun's
 * development server can compile Basis's modules and refresh class components.
 */
export const SERVE_STATIC_PLUGIN = 'basis/serve'

/** The mandatory Basis test preload. */
export const TEST_PRELOAD = 'basis/testing/bun'

/** Comment markers that fence the block Basis owns, so updates stay idempotent. */
const START_MARKER = '# >>> basis:development-server >>>'
const END_MARKER = '# <<< basis:development-server <<<'

/** The fenced block Basis writes into a consumer's `bunfig.toml`. */
const BLOCK = `
${START_MARKER}
[serve.static]
plugins = [${JSON.stringify(SERVE_STATIC_PLUGIN)}]
${END_MARKER}
`.trimStart()

/** The preload line Basis owns in a consumer's `bunfig.toml`. */
const PRELOAD_LINE = `preload = [${JSON.stringify(TEST_PRELOAD)}]`

/** The result of ensuring the development-server plugin is configured. */
export interface ServeStaticConfig {
  /** Whether the document changed and must be written back. */
  changed: boolean,
  /** The resulting TOML document. */
  text: string,
}

/** The result of ensuring the mandatory test preload is configured. */
export interface TestPreloadConfig {
  /** Whether the document changed and must be written back. */
  changed: boolean,
  /** The resulting TOML document. */
  text: string,
}

/**
 * Ensure a consuming app's `bunfig.toml` registers the Basis development-server
 * plugin, in a fenced, Basis-owned block.
 *
 * Re-running replaces the fenced block instead of appending, so the edit is
 * idempotent and never disturbs the consumer's own comments or formatting. A
 * document that already mentions the plugin outside the fence is left alone.
 * @param existing - The current `bunfig.toml` contents, or an empty string.
 * @returns The (possibly unchanged) document and whether it changed.
 */
export function ensureServeStaticConfig(existing: string): ServeStaticConfig {
  const current = existing.trim().length === 0 ? '' : `${existing.trimEnd()}\n`

  const start = current.indexOf(START_MARKER)
  const end = current.indexOf(END_MARKER)

  if ((start === -1) !== (end === -1)) {
    throw new Error(`bunfig.toml has one ${START_MARKER} marker without its ${END_MARKER} pair`)
  }

  if (start !== -1 && end !== -1) {
    /*
     * A fenced block is consumer-owned after creation. Leave it intact so a
     * custom plugin composition (for example a vendor-aware serve plugin that
     * composes Basis's loaders) survives reinstall.
     */
    return { changed: false, text: current }
  }

  if (current.includes(SERVE_STATIC_PLUGIN)) return { changed: false, text: current }

  const separator = current.length === 0 ? '' : '\n'
  return validate(`${current}${separator}${BLOCK}`, true)
}

/**
 * Read the parsed `[test]` table from a bunfig document.
 * @param text - The TOML document.
 * @returns The table, or undefined when it is absent.
 */
function testSection(text: string): Record<string, unknown> | undefined {
  let parsed: unknown
  try {
    parsed = Bun.TOML.parse(text)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`bunfig.toml is not valid TOML: ${detail}`, { cause: error })
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('bunfig.toml must contain a TOML table')
  }
  const test = (parsed as Record<string, unknown>).test
  if (test === undefined) return undefined
  if (typeof test !== 'object' || test === null || Array.isArray(test)) {
    throw new Error('bunfig.toml [test] must be a table, not an inline value')
  }
  return test as Record<string, unknown>
}

/**
 * Read and validate the configured test preload list.
 * @param text - The TOML document.
 * @returns The configured preload list, or undefined when it is absent.
 */
function configuredPreload(text: string): string[] | undefined {
  const preload = testSection(text)?.preload
  if (preload === undefined) return undefined
  if (!Array.isArray(preload) || !preload.every(item => typeof item === 'string')) {
    throw new Error('bunfig.toml [test] preload must be an array of strings')
  }
  return preload
}

/**
 * Insert the mandatory preload into an existing test section.
 * @param text - The current TOML document.
 * @returns The edited document.
 */
function insertPreload(text: string): string {
  const current = text.trim().length === 0 ? '' : `${text.trimEnd()}\n`
  const lines = current.split('\n')
  const headers = lines.flatMap((line, index) => (
    /^\s*\[test\]\s*(?:#.*)?$/.test(line) ? [index] : []
  ))

  if (headers.length > 1) {
    throw new Error('bunfig.toml declares more than one [test] section; merge them before installing Basis')
  }

  if (headers.length === 1) {
    lines.splice(headers[0] + 1, 0, PRELOAD_LINE)
    return `${lines.join('\n')}\n`
  }

  return `${current}${current.length === 0 ? '' : '\n'}[test]\n${PRELOAD_LINE}\n`
}

/**
 * Ensure a consuming app's `bunfig.toml` declares exactly the Basis test preload.
 *
 * The document is parsed before and after the edit. An existing preload must
 * already be exactly the canonical value; a different preload is a conflict,
 * not something Basis silently replaces. Insertion reuses an existing `[test]`
 * section so comments and unrelated keys are preserved.
 * @param existing - The current `bunfig.toml` contents, or an empty string.
 * @returns The (possibly unchanged) document and whether it changed.
 */
export function ensureTestPreloadConfig(existing: string): TestPreloadConfig {
  const preload = configuredPreload(existing)
  if (preload !== undefined) {
    if (preload.length === 1 && preload[0] === TEST_PRELOAD) {
      return { changed: false, text: existing }
    }
    throw new Error(
      `bunfig.toml [test] preload must be exactly ${JSON.stringify([TEST_PRELOAD])}; ` +
        `found ${JSON.stringify(preload)}. Remove the conflicting preload and run bun install again.`,
    )
  }

  const text = insertPreload(existing)
  configuredPreload(text)
  return { changed: true, text }
}

/**
 * Prove an edited document still parses before it is offered for writing.
 * @param text - The edited TOML document.
 * @param changed - Whether the edit differs from the input.
 * @returns The validated result.
 */
function validate(text: string, changed: boolean): ServeStaticConfig {
  Bun.TOML.parse(text)
  return { changed, text }
}
