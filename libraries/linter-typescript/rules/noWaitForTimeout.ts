/**
 * Prohibits consumer-defined timeout overrides on `waitFor`.
 *
 * Basis owns the condition-wait budget. A consumer timeout, even a short one,
 * hides how long a condition may wait and can mask a slow or failing test. The
 * helper itself keeps the budget fixed and reports the declaring call site when
 * the condition times out.
 */

import type { Rule } from 'eslint'
import type * as ESTree from 'estree'
import { testTimeouts } from './testTimeouts'

export const noWaitForTimeout: Rule.RuleModule = {
  create(context: Rule.RuleContext): Rule.RuleListener {
    return {
      CallExpression(node: ESTree.CallExpression) {
        for (const timeout of testTimeouts(context, node)) {
          if (timeout.api !== 'waitFor') continue
          context.report({
            data: { value: timeout.value === null ? 'a dynamic value' : `${timeout.value}ms` },
            messageId: 'waitForTimeout',
            node: timeout.node,
          })
        }
      },
    }
  },
  meta: {
    docs: {
      description: 'Prohibit timeout overrides on the Basis waitFor helper.',
    },
    messages: {
      waitForTimeout: [
        'waitFor timeout override ({{value}}) is not allowed.',
        ' Basis owns the condition-wait budget;',
        ' remove the timeout and fix the condition or the test instead.',
      ].join(''),
    },
    schema: [],
    type: 'problem',
  },
}
