import { describe, expect, test } from 'bun:test'
import { CANONICAL_TEST_SCRIPTS, ensureTestScripts } from './test-scripts'

describe('canonical test scripts', () => {
  test('defines the four lane scripts', () => {
    expect(Object.keys(CANONICAL_TEST_SCRIPTS).sort()).toEqual([
      'test:all',
      'test:e2e',
      'test:screenshots',
      'test:unit',
    ])
  })

  test('selects matching files recursively from the project root', () => {
    for (const name of ['test:unit', 'test:screenshots', 'test:e2e']) {
      const command = CANONICAL_TEST_SCRIPTS[name]
      expect(command).toContain('find .')
      expect(command).toContain("'*/node_modules/*'")
      expect(command).toContain("'*/.git/*'")
      expect(command).toContain("'*/.basis/*'")
      expect(command).toContain('"$@"')
    }

    for (const suffix of ['.ts', '.tsx', '.js', '.jsx']) {
      expect(CANONICAL_TEST_SCRIPTS['test:unit']).toContain(`*.test${suffix}`)
      expect(CANONICAL_TEST_SCRIPTS['test:screenshots']).toContain(`*.screenshot${suffix}`)
      expect(CANONICAL_TEST_SCRIPTS['test:e2e']).toContain(`*.e2e${suffix}`)
    }
  })

  test('installs missing scripts without disturbing unrelated properties', () => {
    const result = ensureTestScripts({
      name: 'fixture',
      scripts: { build: 'bun build' },
    })

    expect(result.changed).toBe(true)
    expect(result.manifest).toMatchObject({
      name: 'fixture',
      scripts: {
        build: 'bun build',
        ...CANONICAL_TEST_SCRIPTS,
      },
    })
  })

  test('leaves canonical scripts unchanged', () => {
    const manifest = { scripts: { ...CANONICAL_TEST_SCRIPTS } }
    expect(ensureTestScripts(manifest)).toEqual({ changed: false, manifest })
  })

  test('rejects a conflicting definition and names the expected command', () => {
    const expected = JSON.stringify(CANONICAL_TEST_SCRIPTS['test:unit'])
    expect(() => ensureTestScripts({ scripts: { 'test:unit': 'bun test' } }))
      .toThrow(expected)
  })
})
