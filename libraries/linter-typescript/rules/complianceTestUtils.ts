import { join } from 'node:path'
import { lintWithBun } from './testUtils'

/** The lint-message shape used by the compliance rule tests. */
export interface RuleTestMessage {
  /** Source position of this individual report. */
  location: string,
  /** The rendered message. */
  message: string,
  /** The rule's message id. */
  messageId: string,
}

/**
 * Lint one fixture with a single Basis compliance rule through Bun's linter.
 * @param ruleName - The rule module/export name.
 * @param code - The fixture source.
 * @param filename - The fixture path used for scoping and reporting.
 * @returns The lint messages.
 */
export const lintRule = (ruleName: string, code: string, filename = 'fixture.ts'): RuleTestMessage[] => {
  const output = lintWithBun({
    code,
    filename,
    ruleExport: ruleName,
    ruleName,
    rulePath: join(import.meta.dir, `${ruleName}.ts`),
  })
  return diagnostics(ruleName, output.report)
}

/**
 * Preserve each report and its position, including repeated diagnostics.
 * @param ruleName - Rule being exercised.
 * @param report - Bun's per-file output.
 * @returns Individual reports.
 */
function diagnostics(ruleName: string, report: string): RuleTestMessage[] {
  const messages: RuleTestMessage[] = []

  for (const line of report.split('\n')) {
    if (!line.includes(`test/${ruleName}`)) continue
    const match = /^\s*(\d+:\d+)\s+error\s+(.*?)\s+test\//.exec(line)
    if (match === null) continue
    const messageId = ruleName === 'noCustomTestServer' && match[2].includes('managed database')
      ? 'noCustomTestDatabase'
      : ruleName
    messages.push({ location: match[1], message: match[2], messageId })
  }

  return messages
}

/**
 * Run compatible cases in separate files within one Bun lint invocation.
 * @param ruleName - The rule module/export name.
 * @param filename - Reference filename, including its test lane suffix.
 * @param cases - Named fixture sources and expected diagnostic counts.
 * @returns Results keyed by the original test names.
 */
export function lintCases(
  ruleName: string,
  filename: string,
  cases: readonly { code: string, expected: number, name: string }[],
) {
  const files = cases.map(({ code }, index) => ({ code, filename: `case-${index}-${filename}` }))
  const [first, ...fixtures] = files
  if (!first) return []
  const { report } = lintWithBun({
    ...first,
    fixtures,
    ruleExport: ruleName,
    ruleName,
    rulePath: join(import.meta.dir, `${ruleName}.ts`),
  })
  const results = cases.map(item => ({ ...item, messages: [] as RuleTestMessage[] }))
  let current: typeof results[number] | undefined
  for (const line of report.split('\n')) {
    const header = /[/\\]case-(\d+)-[^/\\]+$/.exec(line)
    if (header) current = results[Number(header[1])]
    if (line.includes(`test/${ruleName}`)) {
      if (!current) throw new Error(`Unassigned ${ruleName} report: ${line}`)
      current.messages.push(...diagnostics(ruleName, line))
    }
  }
  return results
}
