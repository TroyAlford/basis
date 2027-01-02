import type { ChildNode, Container, Root, Rule } from 'postcss'
import selectorParser from 'postcss-selector-parser'
import stylelint from 'stylelint'

const { createPlugin, utils: { report, ruleMessages, validateOptions } } = stylelint

/** The Basis Stylelint rule name. */
export const ruleName = 'basis/indentation'

const messages = ruleMessages(ruleName, {
  expected: (spaces: number) => `Expected indentation of ${spaces} spaces`,
  selector: 'Expected selector continuation indentation to match its owning selector list',
})

const meta = {
  fixable: true,
  url: 'https://github.com/TroyAlford/basis/blob/main/libraries/linter-css/README.md',
}

/**
 * Align the trailing whitespace of a multiline segment without altering its
 * contents or changing an inline segment into a multiline one.
 * @param raw - The original whitespace segment.
 * @param depth - Expected indentation in spaces.
 * @returns The aligned segment.
 */
const alignLine = (raw: string, depth: number): string => raw.replace(/\n[ \t]*$/, '\n' + ' '.repeat(depth))

/**
 * Enforce two-space indentation for multiline CSS block contents and closing
 * braces. Inline rules stay inline, and whitespace inside values, comments and
 * TypeScript interpolations is never rewritten.
 * @param primary - Whether the rule is enabled.
 * @returns The Stylelint rule visitor.
 */
const visitor = (primary: boolean) => (root: Root, result: stylelint.PostcssResult): void => {
  if (!validateOptions(result, ruleName, { actual: primary, possible: [true] })) return
  const document = root.parent?.source?.input.css

  /**
   * Check the last line of a raw leading or trailing whitespace segment.
   * @param node - The node providing the whitespace.
   * @param key - The whitespace location relative to the node.
   * @param depth - Expected indentation in spaces.
   */
  const check = (node: ChildNode | Root, key: 'before' | 'after', depth: number): void => {
    const raw = node.raws[key]
    if (typeof raw !== 'string') return
    const fixed = alignLine(raw, depth)
    if (fixed === raw) return

    report({
      fix: () => { node.raws[key] = fixed },
      message: messages.expected(depth),
      node,
      result,
      ruleName,
    })
  }

  /**
   * Align multiline selector-list entries at their owner's indentation and
   * continued combinators one level deeper. The selector parser isolates CSS
   * whitespace from quoted attribute values and pseudo-class arguments.
   * @param node - The selector rule.
   * @param depth - Indentation of the selector's first line.
   */
  const checkSelector = (node: Rule, depth: number): void => {
    const raw = node.raws.selector?.value === node.selector ? node.raws.selector.raw : node.selector
    if (!raw.includes('\n')) return

    /*
     * TS expressions are opaque to the CSS selector parser. Mask the exact
     * interpolation spans from our custom syntax before parsing, then restore
     * their original bytes instead of interpreting their quotes or whitespace.
     */
    let selectorText = raw
    const expressions = new Map<string, string>()
    if (raw.includes('${')) {
      const start = node.source?.start?.offset
      if (start === undefined || document?.slice(start, start + raw.length) !== raw) return
      const ranges = root.raws.styledInterpolationRanges as { end: number, start: number }[] | undefined
      for (const range of (ranges ?? []).slice().reverse()) {
        if (range.start < start || range.end > start + raw.length) continue
        const marker = `basis-interpolation-${expressions.size}-placeholder`
        if (raw.includes(marker)) return
        const from = range.start - start
        const to = range.end - start
        expressions.set(marker, raw.slice(from, to))
        selectorText = selectorText.slice(0, from) + marker + selectorText.slice(to)
      }
      if (!expressions.size || selectorText.includes('${')) return
    }
    let parsed: selectorParser.Root
    try {
      parsed = selectorParser().astSync(selectorText)
    } catch {
      // Interpolated selectors that are not parseable until runtime are opaque.
      return
    }
    // Never rewrite syntax that the selector parser cannot round-trip losslessly.
    if (parsed.toString() !== selectorText) return
    /*
     * Restrict the recursive selector-parser types to the mutable whitespace
     * surface used here; Bun's checker otherwise expands the recursive node union.
     */
    const selectors = parsed.nodes as unknown as {
      nodes: { rawSpaceAfter: string, rawSpaceBefore: string, type: string, value?: string }[],
    }[]
    for (const selector of selectors) {
      for (let index = 0; index < selector.nodes.length; index += 1) {
        const part = selector.nodes[index]
        if (index && part.type !== 'combinator') continue
        const before = part.rawSpaceBefore
        // A descendant combinator emits its own single space after its raw prefix.
        const extra = part.type === 'combinator' && part.value === ' ' ? 1 : 0
        const fixed = alignLine(before, Math.max(0, depth + (index ? 2 : 0) - extra))
        if (fixed !== before) part.rawSpaceBefore = fixed
        if (part.type === 'combinator') {
          const after = part.rawSpaceAfter
          const fixedAfter = alignLine(after, depth + 2)
          if (fixedAfter !== after) part.rawSpaceAfter = fixedAfter
        }
      }
    }
    let fixed = parsed.toString()
    for (const [marker, expression] of expressions) fixed = fixed.replaceAll(marker, () => expression)
    if (fixed === raw) return
    report({
      fix: () => {
        node.selector = fixed
        delete node.raws.selector
      },
      message: messages.selector,
      node,
      result,
      ruleName,
    })
  }

  /**
   * Recurse through CSS containers, using the syntax tree rather than braces in
   * selectors, declaration values, comments or interpolation expressions.
   * @param container - A stylesheet or an enclosing block.
   * @param depth - Indentation of the immediate children.
   */
  const visit = (container: Container, depth: number): void => {
    for (const node of container.nodes ?? []) {
      check(node, 'before', depth)
      if (node.type === 'rule') checkSelector(node, depth)
      if (node.type === 'rule' || (node.type === 'atrule' && node.nodes)) {
        visit(node, depth + 2)
        check(node, 'after', depth)
      }
    }
  }

  /*
   * The custom syntax gives us the actual tagged template's source offset.
   * A nested css template is interpolated at the enclosing CSS indentation;
   * a standalone template begins one level inside its TypeScript line.
   */
  const offset = root.raws.styledSyntaxRangeStart
  const line = typeof document === 'string' && typeof offset === 'number'
    ? document.slice(0, offset).split('\n').at(-1) ?? ''
    : ''
  const base = /^[ \t]*/.exec(line)?.[0].length ?? 0
  const nested = root.raws.styledSyntaxIsComponent !== true
  visit(root, nested ? base : base + 2)
  if (!nested) check(root, 'after', base)
}

/** Enforces the structural CSS indentation convention in *.styles.ts. */
export const indentation = createPlugin(
  ruleName,
  Object.assign(visitor as stylelint.RuleBase, { messages, meta, ruleName }),
)
