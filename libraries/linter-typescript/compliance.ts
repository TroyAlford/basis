import type { Linter } from 'eslint'
import { IGNORE_PATTERNS } from './ignores'
import { plugins } from './plugins'

/**
 * Test-lane paths that receive the testing and infrastructure rules.
 *
 * These are the repository's established test naming and directory patterns.
 * Application source only receives the architecture and process rules.
 */
const TEST_FILES = [
  '**/*.{e2e,screenshot,test}.{js,jsx,ts,tsx}',
  '**/{__fixtures__,__tests__,fixtures,test,tests,testing}/**/*.{js,jsx,ts,tsx}',
]

/**
 * Builds the authoritative Basis paradigm policy used by `basis compliance`.
 *
 * Compliance runs the same style and typecheck surface as `basis lint`, plus
 * every architecture and infrastructure opinion: components are class-based,
 * process execution goes through the Basis runner, and consumer test
 * infrastructure uses the Basis fixtures. Formatting rules stay in `basis lint`;
 * this configuration is the paradigm gate.
 *
 * This factory is the shared policy and contains no repository-specific
 * exceptions. Basis's own implementation and lifecycle paths receive narrow,
 * per-rule exceptions in the repository's `eslint.compliance.config.mjs`, so a
 * new violation in an excepted file is still reported.
 * @returns A flat ESLint configuration array.
 */
export const createComplianceConfig = (): Linter.Config[] => ([
  { ignores: [...IGNORE_PATTERNS, 'libraries/linter-css/syntax/**'] },
  {
    files: ['**/*.js', '**/*.jsx', '**/*.ts', '**/*.tsx'],
    languageOptions: {
      ecmaVersion: 'latest',
      parser: '@typescript-eslint/parser',
      parserOptions: {
        ecmaFeatures: { jsx: true },
        ecmaVersion: 'latest',
        sourceType: 'module',
      },
      sourceType: 'module',
    },
    linterOptions: {
      reportUnusedDisableDirectives: 'off',
    },
    plugins: {
      ...plugins,
    },
    rules: {
      '@basis/component-architecture': 'error',
      '@basis/no-direct-process-spawn': 'error',
      '@basis/no-direct-testing-internals': 'error',
    },
  },
  {
    files: ['**/*.{e2e,screenshot,test}.{js,jsx,ts,tsx}'],
    plugins: {
      ...plugins,
    },
    rules: {
      '@basis/no-test-sleep': 'error',
    },
  },
  {
    files: TEST_FILES,
    plugins: {
      ...plugins,
    },
    rules: {
      '@basis/no-alternative-screenshots': 'error',
      '@basis/no-alternative-test-renderer': 'error',
      '@basis/no-committed-test-database-write': 'error',
      '@basis/no-custom-database-fixture': 'error',
      '@basis/no-custom-test-lifecycle': 'error',
      '@basis/no-custom-test-server': 'error',
      '@basis/no-custom-test-temp-root': 'error',
      '@basis/no-direct-application-navigation': 'error',
      '@basis/no-direct-browser-lifecycle': 'error',
      '@basis/no-long-test-timeout': 'error',
      '@basis/no-test-database-isolation-framework': 'error',
      '@basis/no-test-timeout': 'warn',
      '@basis/no-wait-for-timeout': 'error',
    },
  },
]) as unknown as Linter.Config[]
