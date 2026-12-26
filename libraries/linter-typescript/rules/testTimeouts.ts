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
// The timeout rules must reuse the canonical test-lane classifier.
// eslint-disable-next-line @basis/no-direct-testing-internals
import type { TestLane } from '../../testing/caller'
// eslint-disable-next-line @basis/no-direct-testing-internals
import { testLane } from '../../testing/caller'
import type { ResolvedReference } from './imports'
import { exportPath, fromGlobal, fromSource, literalString, resolveReference, unwrapExpression } from './imports'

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
 * Read the centrally owned timeout budget for one file's lane.
 * @param filename - The file ESLint is reporting against.
 * @returns The lane budget in milliseconds.
 */
export const timeoutBudget = (filename: string): number => (
  TEST_TIMEOUT_BUDGETS[testLane(filename) ?? 'unit']
)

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

// Read a property name, including a computed string literal key.
const staticPropertyName = (property: ESTree.Property): string | null => (
  property.computed ? literalString(property.key) : propertyName(property.key)
)

/** The last timeout an options object can apply, or a hidden override. */
interface ObjectTimeout {
  /** The property, spread, or value that carries the timeout. */
  node: ESTree.Node,
  /** The numeric value, or `null` when it cannot be established statically. */
  value: number | null,
}

/*
 * Resolve the last effective timeout in an options object.
 *
 * Properties are applied in source order, so a later spread or property can
 * override an earlier timeout. Object-literal spreads are inspected in place;
 * an opaque spread or computed key is reported as hidden because timeout
 * absence cannot be established without general dataflow inference.
 */
const objectTimeout = (
  object: ESTree.ObjectExpression,
  seen: Set<ESTree.ObjectExpression>,
): ObjectTimeout | null => {
  if (seen.has(object)) return null
  seen.add(object)

  let current: ObjectTimeout | null = null
  for (const property of object.properties) {
    if (property.type === 'SpreadElement') {
      const spread = unwrapExpression(property.argument) as ESTree.Node | null
      if (spread?.type === 'ObjectExpression') {
        const nested = objectTimeout(spread, seen)
        if (nested !== null) current = nested
        continue
      }
      current = { node: property, value: null }
      continue
    }
    if (property.type !== 'Property') continue
    const name = staticPropertyName(property)
    if (name === 'timeout') {
      current = {
        node: property.value as ESTree.Node,
        value: numericValue(property.value as ESTree.Node),
      }
      continue
    }
    if (property.computed && name === null) {
      const key = unwrapExpression(property.key) as ESTree.Node | null
      // A non-string literal key cannot evaluate to the "timeout" property.
      if (key?.type === 'Literal') continue
      current = { node: property, value: null }
    }
  }

  seen.delete(object)
  return current
}

// Record a timeout argument, treating a dynamic expression as a hidden value.
const timeout = (node: ESTree.Node | undefined, api: TimeoutApi): TestTimeout | null => (
  node === undefined ? null : { api, node, value: numericValue(node) }
)

// Read the timeout carried by a test options argument.
const optionTimeout = (node: ESTree.Node | undefined, api: TimeoutApi): TestTimeout | null => {
  if (node === undefined) return null
  const expression = unwrapExpression(node) as ESTree.Node | null
  if (expression?.type === 'Identifier' && expression.name === 'undefined') return null
  if (expression?.type === 'ObjectExpression') {
    const entry = objectTimeout(expression, new Set())
    return entry === null ? null : { api, node: entry.node, value: entry.value }
  }
  return timeout(node, api)
}

/*
 * `waitFor` owns its condition-wait budget. Any explicit timeout option is a
 * consumer override, even when the value is shorter than Basis's budget. An
 * opaque options object is still an override candidate because it can carry a
 * hidden timeout.
 */
const waitForTimeout = (node: ESTree.Node | undefined): TestTimeout | null => {
  if (node === undefined) return null
  const expression = unwrapExpression(node) as ESTree.Node | null
  if (expression === null) return null
  if (expression.type === 'Identifier' && expression.name === 'undefined') return null
  if (expression.type === 'ObjectExpression') {
    const entry = objectTimeout(expression, new Set())
    return entry === null ? null : { api: 'waitFor', node: entry.node, value: entry.value }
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
const analyzeTimeouts = (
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
    const entry = waitForTimeout(node.arguments[1])
    return entry === null ? [] : [entry]
  }
  if (api !== 'test') return []
  const entry = optionTimeout(node.arguments[2], 'test')
  return entry === null ? [] : [entry]
}

// ESLint shares each call node across the three rules in a single file.
const analyzed = new WeakMap<ESTree.CallExpression, readonly TestTimeout[]>()

/**
 * Reuse the same call analysis across independently enabled timeout rules.
 * @param context - The rule context.
 * @param node - The call expression to inspect.
 * @returns The timeout arguments for this call.
 */
export function testTimeouts(context: Rule.RuleContext, node: ESTree.CallExpression): readonly TestTimeout[] {
  const cached = analyzed.get(node)
  if (cached) return cached
  const entries = analyzeTimeouts(context, node)
  analyzed.set(node, entries)
  return entries
}

/**
 * Visit the timeout arguments owned by a rule under the file's lane budget.
 * @param context - The rule context.
 * @param kind - Test overrides or condition-wait overrides.
 * @param report - The rule's diagnostic for each relevant argument.
 * @returns The call visitor.
 */
export function timeoutVisitor(
  context: Rule.RuleContext,
  kind: 'test' | 'waitFor',
  report: (timeout: TestTimeout, limit: number) => void,
): Rule.RuleListener {
  const limit = timeoutBudget(context.physicalFilename || context.filename)
  return {
    CallExpression(node: ESTree.CallExpression) {
      for (const entry of testTimeouts(context, node)) {
        if ((entry.api === 'waitFor') === (kind === 'waitFor')) report(entry, limit)
      }
    },
  }
}
