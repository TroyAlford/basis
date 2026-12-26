/**
 * Bans direct navigation in browser-backed consumer tests.
 *
 * The `e2e()` context exposes `browser.visit(path, fn)`; there is no second
 * application navigation API.
 */

import type { Rule, Scope } from 'eslint'
import type * as ESTree from 'estree'
import { findVariable, isObject, memberProperty, nodeType, patternPath, unwrapExpression } from './imports'

const NAVIGATION_METHODS: ReadonlySet<string> = new Set([
  'goBack',
  'goForward',
  'goto',
  'reload',
])

// Whether an expression refers to the `page` callback value or an alias of it.
const isPageLike = (
  context: Rule.RuleContext,
  node: unknown,
  seen: Set<Scope.Variable> = new Set(),
): boolean => {
  const expression = unwrapExpression(node)
  if (!isObject(expression) || nodeType(expression) !== 'Identifier') return false
  const name = expression.name
  if (typeof name !== 'string') return false
  if (name === 'page') return true

  const variable = findVariable(
    context.sourceCode.getScope(expression as unknown as ESTree.Node),
    name,
  )
  if (!variable || seen.has(variable)) return false
  seen.add(variable)

  for (const definition of variable.defs) {
    if (definition.type !== 'Variable') continue
    const declarator = definition.node
    if (!isObject(declarator) || declarator.init === null || declarator.init === undefined) continue
    return isPageLike(context, declarator.init, seen)
  }
  return false
}

// Resolve a call target to a navigation method, following page aliases.
const navigationMethod = (context: Rule.RuleContext, callee: unknown): string | null => {
  const expression = unwrapExpression(callee)
  if (!isObject(expression)) return null

  if (nodeType(expression) === 'MemberExpression') {
    const method = memberProperty(expression)
    if (method === null || !NAVIGATION_METHODS.has(method)) return null
    return isPageLike(context, expression.object) ? method : null
  }

  if (nodeType(expression) !== 'Identifier' || typeof expression.name !== 'string') return null
  const name = expression.name
  const variable = findVariable(
    context.sourceCode.getScope(expression as unknown as ESTree.Node),
    name,
  )
  if (!variable) return null

  for (const definition of variable.defs) {
    if (definition.type !== 'Variable') continue
    const declarator = definition.node
    if (!isObject(declarator) || declarator.init === null || declarator.init === undefined) continue
    const init = unwrapExpression(declarator.init)

    if (isObject(init) && nodeType(init) === 'MemberExpression') {
      const method = memberProperty(init)
      if (method !== null && NAVIGATION_METHODS.has(method) && isPageLike(context, init.object)) {
        return method
      }
    }

    const method = patternPath(declarator.id, name)?.[0] ?? null
    if (method !== null && NAVIGATION_METHODS.has(method) && isPageLike(context, declarator.init)) {
      return method
    }
  }
  return null
}

export const noDirectApplicationNavigation: Rule.RuleModule = {
  create(context: Rule.RuleContext): Rule.RuleListener {
    return {
      CallExpression(node: ESTree.CallExpression) {
        const method = navigationMethod(context, node.callee)
        if (method === null) return
        context.report({
          data: { method },
          messageId: 'noDirectApplicationNavigation',
          node,
        })
      },
    }
  },
  meta: {
    docs: {
      description: 'Require application visits instead of direct page navigation in tests.',
    },
    messages: {
      noDirectApplicationNavigation: [
        'Direct application navigation through `{{method}}()` is not allowed.',
        ' Use `browser.visit(path, fn)` from the canonical `e2e()` context.',
      ].join(''),
    },
    schema: [],
    type: 'problem',
  },
}
