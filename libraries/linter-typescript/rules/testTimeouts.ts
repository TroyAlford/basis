/**
 * Resolves timeout arguments for the Bun test surface and Basis's public
 * testing helpers.
 *
 * A timeout must be a numeric literal so its size is visible at the call site.
 * Shared constants and computed expressions are reported instead of trusted.
 * Basis's own `test`, `it`, and `e2e` registrations are resolved through the
 * same import-aware machinery as Bun's native test surface, so aliased and
 * namespace imports cannot hide a timeout.
 */

import type { Rule } from 'eslint'
import type * as ESTree from 'estree'
import type { ResolvedReference } from './imports'
import { exportPath, fromGlobal, fromSource, resolveReference, unwrapExpression } from './imports'

/** The test lane a source file belongs to. */
export type TestLane = 'e2e' | 'screenshots' | 'unit'

/**
 * The largest test timeout a call site may declare, per lane, in milliseconds.
 *
 * The budget is deliberately central: a lane may not grow its own ceiling from
 * a test file. The unit lane keeps Bun's default 5000ms budget so fast,
 * parallel execution stays the default; the browser-backed lanes get the
 * larger ceiling their fixtures already carry centrally.
 */
export const TEST_TIMEOUT_BUDGETS: Readonly<Record<TestLane, number>> = {
  e2e: 30_000,
  screenshots: 30_000,
  unit: 5_000,
}

/** The unit-lane test timeout budget, kept as the canonical default export. */
export const TIMEOUT_LIMIT = TEST_TIMEOUT_BUDGETS.unit

/** The test-file suffix that identifies each lane. */
const TEST_FILE = /\.(test|screenshot|e2e)\.[cm]?[jt]sx?$/i

/** The test APIs that accept a timeout argument. */
export type TimeoutApi = 'expect' | 'hook' | 'setDefaultTimeout' | 'test' | 'waitFor'

/** One timeout argument found on a test call. */
export interface TestTimeout {
  /** The test surface that owns the argument. */
  api: TimeoutApi,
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

/** Basis `basis/testing` re-exports its own registration APIs. */
const BASIS_TEST_NAMES: ReadonlySet<string> = new Set(['e2e', 'it', 'test'])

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

/**
 * Resolve the lane owned by a test file.
 * @param filename - The file ESLint is reporting against.
 * @returns The lane; unknown or non-test paths use the fast unit budget.
 */
export const testLaneFor = (filename: string): TestLane => {
  const suffix = TEST_FILE.exec(filename)?.[1]?.toLowerCase()
  if (suffix === 'screenshot') return 'screenshots'
  if (suffix === 'e2e') return 'e2e'
  return 'unit'
}

/**
 * Read the centrally owned timeout budget for one file's lane.
 * @param filename - The file ESLint is reporting against.
 * @returns The lane budget in milliseconds.
 */
export const timeoutBudget = (filename: string): number => TEST_TIMEOUT_BUDGETS[testLaneFor(filename)]

// The root path for a module import or a test global.
const referencePath = (reference: ResolvedReference): string[] => (
  reference.origin.kind === 'global'
    ? [reference.origin.name, ...reference.path]
    : exportPath(reference)
)

// Whether a reference names one of the timeout-aware test APIs.
const timeoutApi = (reference: ResolvedReference | null): TimeoutApi | null => {
  if (reference === null) return null
  const path = referencePath(reference)
  const root = path[0]
  if (root === undefined) return null

  /*
   * Basis's public testing surface owns `test`, `it`, and `e2e` registration
   * (including their static modifiers) plus the `waitFor` condition helper.
   * Resolve the export, not the local identifier, so aliases and namespaces
   * cannot bypass the timeout rules.
   */
  if (fromSource(reference, ['basis/testing'])) {
    if (BASIS_TEST_NAMES.has(root)) return 'test'
    if (root === 'waitFor' && path.length === 1) return 'waitFor'
    return null
  }

  if (!fromSource(reference, ['bun:test']) && !fromGlobal(reference, TEST_GLOBALS)) return null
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
const timeout = (node: ESTree.Node | undefined, api: TimeoutApi): TestTimeout | null => (
  node === undefined ? null : { api, node, value: numericValue(node) }
)

// Read the timeout carried by a test options argument.
const optionTimeout = (node: ESTree.Node | undefined, api: TimeoutApi): TestTimeout | null => {
  if (node === undefined) return null
  const expression = unwrapExpression(node) as ESTree.Node | null
  if (expression?.type === 'ObjectExpression') {
    const property = timeoutProperty(expression)
    return property === null ? null : timeout(property.value as ESTree.Node, api)
  }
  return timeout(node, api)
}

// Resolve an options object through a local constant initializer.
const objectConstant = (
  context: Rule.RuleContext,
  node: ESTree.Node,
  seen: Set<unknown>,
): ESTree.ObjectExpression | null => {
  const expression = unwrapExpression(node) as ESTree.Node | null
  if (expression === null) return null
  if (expression.type === 'ObjectExpression') return expression
  if (expression.type !== 'Identifier') return null
  if (expression.name === 'undefined') return null
  const variable = context.sourceCode.getScope(expression).set.get(expression.name)
  if (variable === undefined || seen.has(variable)) return null
  seen.add(variable)
  for (const definition of variable.defs) {
    if (definition.type !== 'Variable') continue
    const initializer = (definition.node as ESTree.VariableDeclarator).init
    if (initializer === null || initializer === undefined) continue
    const object = objectConstant(context, initializer, seen)
    if (object !== null) return object
  }
  return null
}

/*
 * `waitFor` owns its condition-wait budget. Any explicit timeout option is a
 * consumer override, even when the value is shorter than Basis's budget. An
 * unresolvable options object is still an override candidate because it can
 * carry a hidden timeout.
 */
const waitForTimeout = (
  context: Rule.RuleContext,
  node: ESTree.Node | undefined,
): TestTimeout | null => {
  if (node === undefined) return null
  const expression = unwrapExpression(node) as ESTree.Node | null
  if (expression === null) return null
  if (expression.type === 'Identifier' && expression.name === 'undefined') return null
  const object = objectConstant(context, expression, new Set())
  if (object !== null) {
    const property = timeoutProperty(object)
    return property === null ? null : { api: 'waitFor', node: property.value as ESTree.Node, value: null }
  }
  return { api: 'waitFor', node: expression, value: null }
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
  if (value !== null) return { api: 'expect', node: expression, value }
  if (strict) return { api: 'expect', node: expression, value: null }
  if (expression.type === 'Identifier' && /timeout/i.test(expression.name)) {
    return { api: 'expect', node: expression, value: null }
  }
  return null
}

/**
 * Collect the timeout arguments declared by a Bun or Basis test call.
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
    return [timeout(node.arguments[1], 'hook')].filter((entry): entry is TestTimeout => entry !== null)
  }
  if (api === 'setDefaultTimeout') {
    return [timeout(node.arguments[0], 'setDefaultTimeout')]
      .filter((entry): entry is TestTimeout => entry !== null)
  }
  if (api === 'waitFor') {
    const entry = waitForTimeout(context, node.arguments[1])
    return entry === null ? [] : [entry]
  }
  if (api !== 'test') return []
  const entry = optionTimeout(node.arguments[2], 'test')
  return entry === null ? [] : [entry]
}
