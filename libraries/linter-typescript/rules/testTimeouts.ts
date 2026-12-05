/**
 * Resolves timeout arguments for the Bun test surface.
 *
 * A timeout must be a numeric literal so its size is visible at the call site.
 * Shared constants and computed expressions are reported instead of trusted.
 */

import type { Rule } from 'eslint'
import type * as ESTree from 'estree'
import type { ResolvedReference } from './imports'
import { exportPath, fromGlobal, fromSource, resolveReference, unwrapExpression } from './imports'

/** The largest test timeout a call site may declare, in milliseconds. */
export const TIMEOUT_LIMIT = 5_000

/** The test APIs that accept a timeout argument. */
type TimeoutApi = 'expect' | 'hook' | 'setDefaultTimeout' | 'test'

/** One timeout argument found on a test call. */
export interface TestTimeout {
  /** The argument or object property carrying the timeout. */
  node: ESTree.Node,
  /** The numeric timeout, or `null` when the value is not a numeric literal. */
  value: number | null,
}

const TEST_HOOKS: ReadonlySet<string> = new Set([
  'afterAll',
  'afterEach',
  'beforeAll',
  'beforeEach',
])

const TEST_NAMES: ReadonlySet<string> = new Set(['it', 'test'])

const TEST_GLOBALS: readonly string[] = [
  'afterAll',
  'afterEach',
  'beforeAll',
  'beforeEach',
  'expect',
  'it',
  'setDefaultTimeout',
  'test',
]

// The root path for a module import or a test global.
const referencePath = (reference: ResolvedReference): string[] => (
  reference.origin.kind === 'global'
    ? [reference.origin.name, ...reference.path]
    : exportPath(reference)
)

// Whether a reference names one of the Bun test APIs.
const timeoutApi = (reference: ResolvedReference | null): TimeoutApi | null => {
  if (reference === null) return null
  if (!fromSource(reference, ['bun:test']) && !fromGlobal(reference, TEST_GLOBALS)) return null
  const path = referencePath(reference)
  const root = path[0]
  if (root === undefined) return null
  if (root === 'expect') return path.length === 1 ? 'expect' : null
  if (root === 'setDefaultTimeout') return path.length === 1 ? 'setDefaultTimeout' : null
  if (TEST_HOOKS.has(root)) return path.length === 1 ? 'hook' : null
  if (TEST_NAMES.has(root)) return 'test'
  return null
}

// Resolve a callee, unwrapping `test.each(table)` and `test.if(condition)` selectors.
const calleeApi = (context: Rule.RuleContext, callee: ESTree.Node): TimeoutApi | null => {
  const expression = unwrapExpression(callee) as ESTree.Node | null
  if (expression === null) return null
  if (expression.type === 'CallExpression') return calleeApi(context, expression.callee)
  return timeoutApi(resolveReference(context, expression))
}

// Read a numeric literal, including an explicitly signed one.
const numericValue = (node: ESTree.Node): number | null => {
  const expression = unwrapExpression(node) as ESTree.Node | null
  if (expression === null) return null
  if (expression.type === 'Literal') {
    return typeof expression.value === 'number' ? expression.value : null
  }
  if (expression.type === 'UnaryExpression') {
    if (expression.operator !== '+' && expression.operator !== '-') return null
    const value = numericValue(expression.argument)
    if (value === null) return null
    return expression.operator === '-' ? -value : value
  }
  return null
}

// Resolve a numeric literal through a local constant initializer.
const numericConstant = (
  context: Rule.RuleContext,
  node: ESTree.Node,
  seen: Set<unknown>,
): number | null => {
  const direct = numericValue(node)
  if (direct !== null) return direct
  const expression = unwrapExpression(node) as ESTree.Node | null
  if (expression?.type !== 'Identifier') return null
  const variable = context.sourceCode.getScope(expression).set.get(expression.name)
  if (variable === undefined || seen.has(variable)) return null
  seen.add(variable)
  for (const definition of variable.defs) {
    if (definition.type !== 'Variable') continue
    const initializer = (definition.node as ESTree.VariableDeclarator).init
    if (initializer === null || initializer === undefined) continue
    const value = numericConstant(context, initializer, seen)
    if (value !== null) return value
  }
  return null
}

// Read the static name of an object property key.
const propertyName = (key: ESTree.Property['key']): string | null => {
  if (key.type === 'Identifier') return key.name
  if (key.type === 'Literal' && typeof key.value === 'string') return key.value
  return null
}

// Find the `timeout` entry in a test options object.
const timeoutProperty = (object: ESTree.ObjectExpression): ESTree.Property | null => {
  for (const property of object.properties) {
    if (property.type !== 'Property' || property.computed) continue
    if (propertyName(property.key) === 'timeout') return property
  }
  return null
}

// Record a timeout argument, treating a dynamic expression as a hidden value.
const timeout = (node: ESTree.Node | undefined): TestTimeout | null => (
  node === undefined ? null : { node, value: numericValue(node) }
)

// Read the timeout carried by a test options argument.
const optionTimeout = (node: ESTree.Node | undefined): TestTimeout | null => {
  if (node === undefined) return null
  const expression = unwrapExpression(node) as ESTree.Node | null
  if (expression?.type === 'ObjectExpression') {
    const property = timeoutProperty(expression)
    return property === null ? null : timeout(property.value as ESTree.Node)
  }
  return timeout(node)
}

/*
 * `expect` overloads put the timeout last: with two arguments it is the second,
 * with three it is the third. A two-argument string or member expression is a
 * custom failure message; a three-argument timeout position is always strict.
 */
const expectTimeout = (
  context: Rule.RuleContext,
  args: readonly ESTree.Node[],
): TestTimeout | null => {
  const strict = args.length >= 3
  const node = strict ? args[2] : args[1]
  if (node === undefined) return null
  const expression = unwrapExpression(node) as ESTree.Node | null
  if (expression === null) return null
  const value = numericConstant(context, expression, new Set())
  if (value !== null) return { node: expression, value }
  if (strict) return { node: expression, value: null }
  if (expression.type === 'Identifier' && /timeout/i.test(expression.name)) {
    return { node: expression, value: null }
  }
  return null
}

/**
 * Collect the timeout arguments declared by a Bun test call.
 * @param context - The rule context.
 * @param node - The call expression to inspect.
 * @returns Every timeout argument carried by the call.
 */
export const testTimeouts = (
  context: Rule.RuleContext,
  node: ESTree.CallExpression,
): TestTimeout[] => {
  const api = calleeApi(context, node.callee)
  if (api === 'expect') {
    const entry = expectTimeout(context, node.arguments)
    return entry === null ? [] : [entry]
  }
  if (api === 'hook') {
    return [timeout(node.arguments[1])].filter((entry): entry is TestTimeout => entry !== null)
  }
  if (api === 'setDefaultTimeout') {
    return [timeout(node.arguments[0])].filter((entry): entry is TestTimeout => entry !== null)
  }
  if (api !== 'test') return []
  const entry = optionTimeout(node.arguments[2])
  return entry === null ? [] : [entry]
}
