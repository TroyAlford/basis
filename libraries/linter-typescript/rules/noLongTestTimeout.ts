/**
 * Requires Bun and Basis test timeouts to be numeric literals within the
 * centrally owned budget for the file's lane.
 *
 * A long timeout or a shared constant hides how long a test may run. Report
 * both so the override stays visible at the call site. The lane budget comes
 * from one central table; a test file cannot enlarge it.
 */

import type { Rule } from 'eslint'
import type * as ESTree from 'estree'
import { testTimeouts, timeoutBudget } from './testTimeouts'

export const noLongTestTimeout: Rule.RuleModule = {
  create(context: Rule.RuleContext): Rule.RuleListener {
    const limit = timeoutBudget(context.physicalFilename || context.filename)
    return {
      CallExpression(node: ESTree.CallExpression) {
        for (const timeout of testTimeouts(context, node)) {
          /*
           * `waitFor` is stricter than a numeric ceiling: the condition-wait
           * budget belongs to Basis and every explicit override is reported by
           * `no-wait-for-timeout`, not by this size rule.
           */
          if (timeout.api === 'waitFor') continue
          if (timeout.value === null) {
            context.report({
              data: { limit },
              messageId: 'nonNumeric',
              node: timeout.node,
            })
            continue
          }
          if (timeout.value > limit) {
            context.report({
              data: { limit, value: timeout.value },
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
      description: 'Require test timeouts to be numeric literals within the lane budget.',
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
