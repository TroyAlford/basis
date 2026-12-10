/**
 * Warns on every Bun and Basis test timeout override.
 *
 * Timeouts hide slow tests; the central lane budget should be enough. The
 * separate `no-long-test-timeout` rule raises the same calls to errors when the
 * value is over the lane budget or not a numeric literal. `waitFor` has its own
 * stricter rule because Basis owns the condition-wait budget.
 */

import type { Rule } from 'eslint'
import type * as ESTree from 'estree'
import { testTimeouts, timeoutBudget } from './testTimeouts'

export const noTestTimeout: Rule.RuleModule = {
  create(context: Rule.RuleContext): Rule.RuleListener {
    const limit = timeoutBudget(context.physicalFilename || context.filename)
    return {
      CallExpression(node: ESTree.CallExpression) {
        for (const timeout of testTimeouts(context, node)) {
          if (timeout.api === 'waitFor') continue
          context.report({
            data: {
              limit,
              value: timeout.value === null ? 'a dynamic value' : `${timeout.value}ms`,
            },
            messageId: 'testTimeout',
            node: timeout.node,
          })
        }
      },
    }
  },
  meta: {
    docs: {
      description: 'Warn on every test timeout override.',
    },
    messages: {
      testTimeout: [
        'Test timeout override ({{value}}).',
        ' Prefer the default timeout; if an override is unavoidable,',
        ' use a numeric literal of {{limit}}ms or less.',
      ].join(''),
    },
    schema: [],
    type: 'suggestion',
  },
}
