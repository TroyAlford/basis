/**
 * Bans real sleeping inside tests.
 *
 * A sleeping test is slow, timing-dependent, and usually hides a missing
 * signal. Wait for the actual event, inject a clock, or use fake timers to
 * exercise timer behavior.
 */

import type { Rule } from 'eslint'
import type * as ESTree from 'estree'
import type { ResolvedReference } from './imports'
import { exportPath, fromGlobal, fromSource, resolveReference } from './imports'

const TIMER_SOURCES: readonly string[] = [
  'timers',
  'timers/promises',
]

const TIMER_GLOBALS: readonly string[] = [
  'setInterval',
  'setTimeout',
]

const BUN_SLEEPS: ReadonlySet<string> = new Set(['sleep', 'sleepSync'])

// Whether a reference is a real delay or timer wait.
const isSleep = (reference: ResolvedReference | null): boolean => {
  if (reference === null) return false
  const path = exportPath(reference)
  const name = path.length > 0
    ? path[path.length - 1]
    : reference.origin.kind === 'global' ? reference.origin.name : undefined
  if (name === undefined) return false
  if (fromGlobal(reference, ['Bun'])) return BUN_SLEEPS.has(name)
  if (fromGlobal(reference, TIMER_GLOBALS)) return true
  return fromSource(reference, TIMER_SOURCES) && TIMER_GLOBALS.includes(name)
}

// Whether a file opts into fake timers, which makes timer calls instantaneous.
const usesFakeTimers = (text: string): boolean => /(?:jest|vi)\.useFakeTimers\s*\(/.test(text)

// Whether a reference is a real sleep that fake timers cannot replace.
const isRealSleep = (reference: ResolvedReference | null): boolean => {
  if (reference === null) return false
  const path = exportPath(reference)
  const name = path.length > 0 ? path[path.length - 1] : undefined
  return name !== undefined && fromGlobal(reference, ['Bun']) && BUN_SLEEPS.has(name)
}

export const noTestSleep: Rule.RuleModule = {
  create(context: Rule.RuleContext): Rule.RuleListener {
    const fakeTimers = usesFakeTimers(context.sourceCode.text)
    return {
      CallExpression(node: ESTree.CallExpression) {
        const reference = resolveReference(context, node.callee)
        if (isRealSleep(reference) || (!fakeTimers && isSleep(reference))) {
          context.report({ messageId: 'noTestSleep', node })
        }
      },
    }
  },
  meta: {
    docs: {
      description: 'Ban real sleeping and timer waits inside tests.',
    },
    messages: {
      noTestSleep: [
        'Tests must not sleep or wait on a timer.',
        ' Wait for the actual event, inject a clock, or use fake timers to test timer behavior.',
      ].join(''),
    },
    schema: [],
    type: 'problem',
  },
}
