import type { Rule, Scope } from 'eslint'
import type * as ESTree from 'estree'

/**
 * Whether a callee is a recognized database or fixture transaction method.
 * @param callee - Call callee.
 * @returns `true` for recognized `.tx` calls.
 */
function isTransaction(callee: ESTree.Expression | ESTree.Super): boolean {
  if (callee.type !== 'MemberExpression' || callee.computed) return false
  const property = callee.property
  if (property.type !== 'Identifier' || property.name !== 'tx') return false
  const object = callee.object
  if (object.type === 'Identifier') return object.name === 'db' || object.name === 'database'
  if (object.type === 'MemberExpression' && !object.computed && object.property.type === 'Identifier') {
    return object.property.name === 'db'
  }
  return false
}

export const transactionSqlName: Rule.RuleModule = {
  create(context: Rule.RuleContext): Rule.RuleListener {
    return {
      CallExpression(node: ESTree.CallExpression): void {
        if (!isTransaction(node.callee)) return
        const callback = node.arguments[0]
        if (!callback) return
        if (callback.type !== 'ArrowFunctionExpression') {
          if (callback.type === 'FunctionExpression') {
            context.report({
              messageId: 'transactionSqlName',
              node: callback,
            })
          }
          return
        }
        const parameter = callback.params[0]
        if (!parameter || parameter.type !== 'Identifier') {
          context.report({ messageId: 'transactionSqlArrow', node: callback })
          return
        }
        const needsAsync = !callback.async
        const needsRename = parameter.name !== 'tx'
        if (!needsAsync && !needsRename) return

        const scope = context.sourceCode.getScope(callback)
        const variable = scope.variables.find(candidate => candidate.name === parameter.name)
        const text = context.sourceCode.getText(callback)
        const collides = needsRename && (
          scope.set.has('tx')
          || Boolean(scope.upper && hasOuterTx(scope.upper))
          || /\btx\b/.test(text)
        )
        const safe = !needsRename || (Boolean(variable) && !collides)

        let fix: ((fixer: Rule.RuleFixer) => Rule.Fix[]) | null = null
        if (safe) {
          fix = (fixer): Rule.Fix[] => {
            const fixes: Rule.Fix[] = []
            if (needsAsync) fixes.push(fixer.insertTextBefore(callback, 'async '))
            if (needsRename && variable) {
              fixes.push(fixer.replaceText(parameter, 'tx'))
              for (const reference of variable.references) {
                fixes.push(fixer.replaceText(reference.identifier as ESTree.Identifier, 'tx'))
              }
            }
            return fixes
          }
        }
        context.report({
          data: { name: parameter.name },
          fix,
          messageId: 'transactionSqlName',
          node: parameter,
        })
      },
    }
  },
  meta: {
    docs: {
      description: 'Require recognized database transaction callbacks to name their operational binding `tx`.',
    },
    fixable: 'code',
    messages: {
      transactionSqlArrow: "Use an async 'tx' arrow for this transaction callback.",
      transactionSqlName: "Use 'tx' for the transaction operation binding instead of '{{name}}'.",
    },
    schema: [],
    type: 'suggestion',
  },
}

/**
 * Whether an outer scope already binds `tx`.
 * @param scope - Scope to inspect.
 * @returns `true` when `tx` is already bound.
 */
function hasOuterTx(scope: Scope.Scope): boolean {
  let current: Scope.Scope | null = scope
  while (current) {
    if (current.set.has('tx')) return true
    current = current.upper
  }
  return false
}
