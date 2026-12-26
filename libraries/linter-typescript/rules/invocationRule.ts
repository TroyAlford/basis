import type { Rule } from 'eslint'
import type * as ESTree from 'estree'
import type { ResolvedReference } from './imports'
import { resolveReference } from './imports'

interface InvocationPolicy {
  description: string,
  message: string,
  messageId: string,
  prohibited: (reference: ResolvedReference | null, node: ESTree.CallExpression | ESTree.NewExpression) => boolean,
}

/**
 * Check calls and constructors using one reference resolver.
 * @param policy - Rule diagnostics and prohibited invocations.
 * @returns The ESLint rule.
 */
export function invocationRule(policy: InvocationPolicy): Rule.RuleModule {
  return {
    create(context) {
      const check = (node: ESTree.CallExpression | ESTree.NewExpression): void => {
        if (policy.prohibited(resolveReference(context, node.callee), node)) {
          context.report({ messageId: policy.messageId, node })
        }
      }
      return { CallExpression: check, NewExpression: check }
    },
    meta: {
      docs: { description: policy.description },
      messages: { [policy.messageId]: policy.message },
      schema: [],
      type: 'problem',
    },
  }
}
