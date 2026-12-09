/**
 * Requires Bun test timeouts to be numeric literals within the default budget.
 *
 * A long timeout or a shared constant hides how long a test may run. Report
 * both so the override stays visible at the call site.
 */

import type { Rule } from 'eslint'
import type * as ESTree from 'estree'
import { testTimeouts, TIMEOUT_LIMIT } from './testTimeouts'

export const noLongTestTimeout: Rule.RuleModule = {
  create(context: Rule.RuleContext): Rule.RuleListener {
    return {
      CallExpression(node: ESTree.CallExpression) {
        for (const timeout of testTimeouts(context, node)) {
          if (timeout.value === null) {
            context.report({
              data: { limit: TIMEOUT_LIMIT },
              messageId: 'nonNumeric',
              node: timeout.node,
            })
            continue
          }
          if (timeout.value > TIMEOUT_LIMIT) {
            context.report({
              data: { limit: TIMEOUT_LIMIT, value: timeout.value },
              messageId: 'tooLong',
              node: timeout.node,
            })
          }
        }
      },
    }
  },
  meta: {
    docs: {
      description: 'Require Bun test timeouts to be numeric literals within the default budget.',
    },
    messages: {
      nonNumeric: [
        'Test timeouts must be numeric literals of {{limit}}ms or less;',
        ' a shared constant or computed value hides the override.',
      ].join(''),
      tooLong: [
        'Test timeout {{value}}ms exceeds the {{limit}}ms limit.',
        ' Use the default timeout or a numeric literal of {{limit}}ms or less.',
      ].join(''),
    },
    schema: [],
    type: 'problem',
  },
}
