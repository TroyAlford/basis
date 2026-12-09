import { describe, expect, test } from 'bun:test'
import { ensureServeStaticConfig, ensureTestPreloadConfig, SERVE_STATIC_PLUGIN, TEST_PRELOAD } from './serve-static'

/**
 * Read the configured development-server plugins back out of a TOML document.
 * @param text - The TOML document to parse.
 * @returns The `[serve.static].plugins` array, or an empty array.
 */
function plugins(text: string): string[] {
  const parsed = Bun.TOML.parse(text) as { serve?: { static?: { plugins?: string[] } } }
  return parsed.serve?.static?.plugins ?? []
}

describe('ensureServeStaticConfig', () => {
  test('creates the fenced section when the document is empty', () => {
    const { changed, text } = ensureServeStaticConfig('')

    expect(changed).toBe(true)
    expect(plugins(text)).toEqual([SERVE_STATIC_PLUGIN])
  })

  test('appends the fence without disturbing existing content', () => {
    const existing = '# consumer config\n\n[test]\npreload = ["basis/testing/bun"]\n'
    const { changed, text } = ensureServeStaticConfig(existing)

    expect(changed).toBe(true)
    expect(text).toContain('# consumer config')
    expect(text).toContain('preload = ["basis/testing/bun"]')
    expect(plugins(text)).toEqual([SERVE_STATIC_PLUGIN])
  })

  test('is idempotent once fenced', () => {
    const first = ensureServeStaticConfig('')
    const second = ensureServeStaticConfig(first.text)

    expect(second.changed).toBe(false)
    expect(second.text).toBe(first.text)
  })

  test('preserves a customized fenced block', () => {
    const custom = `
# >>> basis:development-server >>>
[serve.static]
plugins = ["./custom-serve.ts"]
# <<< basis:development-server <<<

    `.trim()
    const { changed, text } = ensureServeStaticConfig(custom)

    expect(changed).toBe(false)
    expect(plugins(text)).toEqual(['./custom-serve.ts'])
    expect(text.trimEnd()).toBe(custom)
  })

  test('leaves a document that already names the plugin alone', () => {
    const existing = '[serve.static]\nplugins = ["basis/serve"]\n'
    const { changed, text } = ensureServeStaticConfig(existing)

    expect(changed).toBe(false)
    expect(text).toBe(existing)
  })

  test('fails loudly on a mismatched fence', () => {
    expect(() => ensureServeStaticConfig('# >>> basis:development-server >>>\n')).toThrow(/marker/)
  })
})

describe('ensureTestPreloadConfig', () => {
  test('adds the mandatory preload when no test section exists', () => {
    const { changed, text } = ensureTestPreloadConfig('')
    const parsed = Bun.TOML.parse(text) as { test?: { preload?: string[] } }

    expect(changed).toBe(true)
    expect(parsed.test?.preload).toEqual([TEST_PRELOAD])
  })

  test('inserts the preload into an existing test section without a duplicate', () => {
    const existing = '# consumer comment\n\n[test]\ncoverage = true\n'
    const { changed, text } = ensureTestPreloadConfig(existing)

    expect(changed).toBe(true)
    expect(text).toContain('# consumer comment')
    expect(text.match(/^\s*\[test\]\s*$/gm)).toHaveLength(1)
    expect(Bun.TOML.parse(text)).toMatchObject({
      test: { coverage: true, preload: [TEST_PRELOAD] },
    })
  })

  test('leaves the canonical preload unchanged', () => {
    const existing = '[test]\npreload = ["basis/testing/bun"]\n'
    expect(ensureTestPreloadConfig(existing)).toEqual({ changed: false, text: existing })
  })

  test('rejects a conflicting preload', () => {
    expect(() => ensureTestPreloadConfig('[test]\npreload = ["./other"]\n')).toThrow(/exactly/)
  })
})
