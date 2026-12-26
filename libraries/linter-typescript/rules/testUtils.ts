import { Logger } from 'basis/logger'
import { run } from 'basis/utilities'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** Options for a fixture lint run. */
export interface BunLintOptions {
  /** The fixture source. */
  code: string,
  /** The fixture path relative to the fixture root. */
  filename?: string,
  /** Whether to apply autofixes. */
  fix?: boolean,
  /** Additional sources using the same rule, configuration and file extension. */
  fixtures?: readonly { code: string, filename: string }[],
  /** The fixture root. Defaults to a disposable directory under `.basis/`. */
  root?: string,
  /** The exported rule name. */
  ruleExport: string,
  /** The rule id. */
  ruleName: string,
  /** Absolute path to the rule module. */
  rulePath: string,
}

/** The observable outcome of a fixture lint run. */
export interface BunLintResult {
  /** Whether the fixture changed. */
  fixed: boolean,
  /** The fixture source after the run. */
  output: string,
  /** The linter's combined output. */
  report: string,
}

/**
 * Lints a fixture through Bun's built-in linter.
 * @param options - The fixture, rule, and run options.
 * @returns The fixture output and the linter report.
 */
export const lintWithBun = (options: BunLintOptions): BunLintResult => {
  const silent = new Logger({ silent: true })
  const {
    code,
    filename = 'fixture.ts',
    fix = false,
    ruleExport,
    ruleName,
    rulePath,
  } = options
  const ownedRoot = options.root === undefined
  if (ownedRoot) mkdirSync(join(process.cwd(), '.basis'), { recursive: true })
  const root = options.root ?? mkdtempSync(join(process.cwd(), '.basis', 'lint-'))
  const fixture = join(root, filename)
  const config = join(root, 'eslint.config.mjs')
  const extension = filename.slice(filename.lastIndexOf('.') + 1)

  if (!existsSync(join(root, 'package.json'))) {
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'fixture', private: true, type: 'module' }))
  }
  mkdirSync(dirname(fixture), { recursive: true })
  writeFileSync(fixture, code)
  const files = [fixture]
  for (const item of options.fixtures ?? []) {
    const path = join(root, item.filename)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, item.code)
    files.push(path)
  }
  writeFileSync(config, [
    `import { ${ruleExport} } from '${rulePath}'`,
    '',
    'export default [{',
    `  files: ['**/*.${extension}'],`,
    '  languageOptions: {',
    "    parser: '@typescript-eslint/parser',",
    '    parserOptions: { ecmaFeatures: { jsx: true } },',
    '  },',
    '  plugins: {',
    '    test: {',
    `      rules: { '${ruleName}': ${ruleExport} },`,
    '    },',
    '  },',
    `  rules: { 'test/${ruleName}': 'error' },`,
    '}]',
    '',
  ].join('\n'))

  try {
    const result = run(process.execPath, [
      'lint',
      '--config',
      config,
      ...(fix ? ['--fix'] : []),
      ...files,
    ], { cwd: root, logger: silent })
    const output = readFileSync(fixture, 'utf8')

    return {
      fixed: output !== code,
      output,
      report: `${result.stdout.toString()}${result.stderr.toString()}`,
    }
  } finally {
    if (ownedRoot) rmSync(root, { force: true, recursive: true })
  }
}
