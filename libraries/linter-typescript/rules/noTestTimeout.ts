/**
 * Warns on every Bun test timeout override.
 *
 * Timeouts hide slow tests; the default budget should be enough. The separate
 * `no-long-test-timeout` rule raises the same calls to errors when the value is
 * over the limit or not a numeric literal.
 */

import type { Rule } from 'eslint'
import type * as ESTree from 'estree'
import { testTimeouts } from './testTimeouts'

export const noTestTimeout: Rule.RuleModule = {
  create(context: Rule.RuleContext): Rule.RuleListener {
    return {
      CallExpression(node: ESTree.CallExpression) {
        for (const timeout of testTimeouts(context, node)) {
          context.report({
            data: { value: timeout.value === null ? 'a dynamic value' : `${timeout.value}ms` },
            messageId: 'testTimeout',
            node: timeout.node,
          })
        }
      },
    }
  },
  meta: {
    docs: {
      description: 'Warn on every Bun test timeout override.',
    },
    messages: {
      testTimeout: [
        'Test timeout override ({{value}}).',
        ' Prefer the default timeout; if an override is unavoidable,',
        ' use a numeric literal of 5000ms or less.',
      ].join(''),
    },
    schema: [],
    type: 'suggestion',
  },
}
