import { match } from '../../utilities'
import { Operator as QueryOperator } from './Operator'

/** The kind of one query-language token. */
export enum TokenType {
  /** The current actor identity shorthand. */
  Actor = 'actor',
  /** Boolean literal. */
  Boolean = 'boolean',
  /** Object key/value separator. */
  Colon = 'colon',
  /** Argument separator. */
  Comma = 'comma',
  /** End of input. */
  EOF = 'eof',
  /** Rooted field path. */
  Field = 'field',
  /** Opening brace. */
  LeftBrace = 'leftBrace',
  /** Opening bracket. */
  LeftBracket = 'leftBracket',
  /** Opening grouping parenthesis. */
  LeftParen = 'leftParen',
  /** Null literal. */
  Null = 'null',
  /** Number literal, preserving its source spelling. */
  Number = 'number',
  /** Comparison or logical operator. */
  Operator = 'operator',
  /** Closing brace. */
  RightBrace = 'rightBrace',
  /** Closing bracket. */
  RightBracket = 'rightBracket',
  /** Closing grouping parenthesis. */
  RightParen = 'rightParen',
  /** Quoted string literal. */
  String = 'string',
  /** Unrecognized input. */
  Unknown = 'unknown',
}

/** A token produced by the query lexer. */
export interface Token {
  /** Exclusive source offset. */
  readonly end: number,
  /** Resolved operator identity for operator tokens. */
  readonly operator?: QueryOperator.Collection | QueryOperator.Comparison | QueryOperator.Logical,
  /** Original source text for the token. */
  readonly raw: string,
  /** Inclusive source offset. */
  readonly start: number,
  /** Token category. */
  readonly type: TokenType,
  /** Decoded token value; numbers retain their source spelling. */
  readonly value: string | boolean | null,
}

/** A lexer diagnostic with the affected source span. */
export interface QueryDiagnostic {
  /** Exclusive source offset. */
  readonly end: number,
  /** Human-readable problem description. */
  readonly message: string,
  /** Inclusive source offset. */
  readonly start: number,
}

/** The complete lexer result, including recoverable diagnostics. */
export interface LexResult {
  /** Problems found while tokenizing. */
  readonly diagnostics: readonly QueryDiagnostic[],
  /** Tokens in source order, ending with EOF. */
  readonly tokens: readonly Token[],
}

/** Recognized operator spellings, resolved once from the public enums. */
const OPERATORS = new Map<string, QueryOperator.Collection | QueryOperator.Comparison | QueryOperator.Logical>([
  ...Object.values(QueryOperator.Comparison).map(operator => [operator, operator] as const),
  ...Object.values(QueryOperator.Collection).map(operator => [operator, operator] as const),
  ...Object.values(QueryOperator.Logical).map(operator => [operator, operator] as const),
  ['=', QueryOperator.Comparison.Equal],
  ['>', QueryOperator.Comparison.GreaterThan],
  ['>=', QueryOperator.Comparison.GreaterThanOrEqual],
  ['<', QueryOperator.Comparison.LessThan],
  ['<=', QueryOperator.Comparison.LessThanOrEqual],
  ['!=', QueryOperator.Comparison.NotEqual],
  ['~=', QueryOperator.Comparison.Contains],
  ['==', QueryOperator.Comparison.Equal],
  ['===', QueryOperator.Comparison.SequenceEqual],
  ['<>', QueryOperator.Comparison.NotEqual],
  ['!', QueryOperator.Logical.Not],
])

/** Whether a character may begin an identifier. */
const IDENTIFIER_START = /[A-Za-z_]/
/** Whether a character may continue an identifier. */
const IDENTIFIER_PART = /[A-Za-z0-9_]/

/** The query-language lexer. */
export const QueryLexer = {
  /**
   * Tokenize query-language source without executing or parsing it.
   * @param source - Query expression source.
   * @returns Tokens and recoverable diagnostics.
   */
  tokenize(source: string): LexResult {
    const tokens: Token[] = []
    const diagnostics: QueryDiagnostic[] = []
    let index = 0

    while (index < source.length) {
      const character = source[index] as string

      if (/\s/.test(character)) {
        index += 1
        continue
      }

      if (character === '"' || character === "'") {
        const token = stringToken(source, index, diagnostics)
        tokens.push(token)
        index = token.end
        continue
      }

      if (character === '$') {
        if (source.startsWith('$me', index) && !IDENTIFIER_PART.test(source[index + 3] ?? '')) {
          tokens.push({
            end: index + 3,
            raw: '$me',
            start: index,
            type: TokenType.Actor,
            value: '$me',
          })
          index += 3
          continue
        }
        if (source.startsWith('$inserted', index) && !IDENTIFIER_PART.test(source[index + 9] ?? '')) {
          tokens.push({
            end: index + 9,
            raw: '$inserted',
            start: index,
            type: TokenType.Field,
            value: '$inserted',
          })
          index += 9
          continue
        }
        const token = operatorToken(source, index, diagnostics)
        tokens.push(token)
        index = token.end
        continue
      }

      if ('=<>!~'.includes(character)) {
        const token = symbolicOperatorToken(source, index, diagnostics)
        tokens.push(token)
        index = token.end
        continue
      }

      if ('[](),{}:'.includes(character)) {
        const type = match(character)
          .when('[').then(TokenType.LeftBracket)
          .when(']').then(TokenType.RightBracket)
          .when('{').then(TokenType.LeftBrace)
          .when('}').then(TokenType.RightBrace)
          .when('(').then(TokenType.LeftParen)
          .when(')').then(TokenType.RightParen)
          .when(':').then(TokenType.Colon)
          .else(TokenType.Comma)
        tokens.push({
          end: index + 1,
          raw: character,
          start: index,
          type,
          value: character,
        })
        index += 1
        continue
      }

      if (character === '-' || /[0-9]/.test(character)) {
        const token = numberToken(source, index, diagnostics)
        tokens.push(token)
        index = token.end
        continue
      }

      if (character === '@') {
        const token = scopedFieldToken(source, index, diagnostics)
        tokens.push(token)
        index = token.end
        continue
      }

      if (IDENTIFIER_START.test(character)) {
        const keyword = keywordOperatorToken(source, index)
        if (keyword) {
          tokens.push(keyword)
          index = keyword.end
          continue
        }
        const token = fieldToken(source, index, diagnostics)
        tokens.push(token)
        index = token.end
        continue
      }

      diagnostics.push({
        end: index + 1,
        message: `Unexpected character ${JSON.stringify(character)}`,
        start: index,
      })
      tokens.push({
        end: index + 1,
        raw: character,
        start: index,
        type: TokenType.Unknown,
        value: character,
      })
      index += 1
    }

    tokens.push({
      end: source.length,
      raw: '',
      start: source.length,
      type: TokenType.EOF,
      value: null,
    })

    return { diagnostics, tokens }
  },
}

/**
 * Read a quoted string token.
 * @param source - Query source.
 * @param start - Opening quote offset.
 * @param diagnostics - Diagnostic sink.
 * @returns The string token.
 */
function stringToken(source: string, start: number, diagnostics: QueryDiagnostic[]): Token {
  const quote = source[start]
  let value = ''
  let index = start + 1

  while (index < source.length) {
    const character = source[index] as string
    if (character === quote) {
      return { end: index + 1, raw: source.slice(start, index + 1), start, type: TokenType.String, value }
    }

    if (character === '\\') {
      const escaped = source[index + 1]
      if (escaped === undefined) break
      value += escape(escaped)
      index += 2
      continue
    }

    value += character
    index += 1
  }

  diagnostics.push({
    end: source.length,
    message: 'Unterminated string literal',
    start,
  })
  return { end: source.length, raw: source.slice(start), start, type: TokenType.String, value }
}

/**
 * Decode one backslash escape.
 * @param character - Escaped character.
 * @returns The decoded character.
 */
function escape(character: string): string {
  switch (character) {
    case 'n': return '\n'
    case 'r': return '\r'
    case 't': return '\t'
    default: return character
  }
}

/**
 * Read a case-insensitive logical keyword operator.
 * @param source - Query source.
 * @param start - Identifier offset.
 * @returns The operator token, or undefined when the identifier is not a logical keyword.
 */
function keywordOperatorToken(source: string, start: number): Token | undefined {
  let end = start
  while (end < source.length && IDENTIFIER_PART.test(source[end] as string)) end += 1
  const raw = source.slice(start, end)
  const operator = match(raw.toLowerCase())
    .when('and').then(QueryOperator.Logical.And)
    .when('or').then(QueryOperator.Logical.Or)
    .when('not').then(QueryOperator.Logical.Not)
    .else(undefined)
  if (operator === undefined) return undefined
  return { end, operator, raw, start, type: TokenType.Operator, value: raw }
}

/**
 * Read an operator token.
 * @param source - Query source.
 * @param start - Dollar-sign offset.
 * @param diagnostics - Diagnostic sink.
 * @returns The operator or unknown token.
 */
function operatorToken(source: string, start: number, diagnostics: QueryDiagnostic[]): Token {
  let end = start + 1
  while (end < source.length && /[A-Za-z]/.test(source[end] as string)) end += 1
  const raw = source.slice(start, end)
  const operator = OPERATORS.get(raw)

  if (operator) {
    return { end, operator, raw, start, type: TokenType.Operator, value: raw }
  }

  diagnostics.push({
    end,
    message: `Unknown operator ${JSON.stringify(raw)}`,
    start,
  })
  return { end, raw, start, type: TokenType.Unknown, value: raw }
}

/**
 * Read a number token.
 * @param source - Query source.
 * @param start - Number offset.
 * @param diagnostics - Diagnostic sink.
 * @returns The number or unknown token.
 */
function numberToken(source: string, start: number, diagnostics: QueryDiagnostic[]): Token {
  let end = start
  if (source[end] === '-') end += 1
  while (end < source.length && /[0-9]/.test(source[end] as string)) end += 1
  if (source[end] === '.') {
    end += 1
    while (end < source.length && /[0-9]/.test(source[end] as string)) end += 1
  }
  if (source[end] === 'e' || source[end] === 'E') {
    end += 1
    if (source[end] === '+' || source[end] === '-') end += 1
    while (end < source.length && /[0-9]/.test(source[end] as string)) end += 1
  }

  const raw = source.slice(start, end)
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(raw)) {
    return { end, raw, start, type: TokenType.Number, value: raw }
  }

  diagnostics.push({
    end,
    message: `Invalid number literal ${JSON.stringify(raw)}`,
    start,
  })
  return { end, raw, start, type: TokenType.Unknown, value: raw }
}

/**
 * Read a symbolic comparison operator token.
 * @param source - Query source.
 * @param start - Operator offset.
 * @param diagnostics - Diagnostic sink.
 * @returns The operator or unknown token.
 */
function symbolicOperatorToken(
  source: string,
  start: number,
  diagnostics: QueryDiagnostic[],
): Token {
  if (source[start] === '!') {
    if (source[start + 1] === '=') {
      const raw = '!='
      return {
        end: start + 2,
        operator: QueryOperator.Comparison.NotEqual,
        raw,
        start,
        type: TokenType.Operator,
        value: raw,
      }
    }
    return {
      end: start + 1,
      operator: QueryOperator.Logical.Not,
      raw: '!',
      start,
      type: TokenType.Operator,
      value: '!',
    }
  }

  let end = start + 1
  if (source[start] === '~') {
    if (source[start + 1] === '=') end = start + 2
  } else {
    while (end < source.length && /[=<>]/.test(source[end] as string)) end += 1
  }
  const raw = source.slice(start, end)
  const operator = OPERATORS.get(raw)

  if (operator) {
    return { end, operator, raw, start, type: TokenType.Operator, value: raw }
  }

  diagnostics.push({
    end,
    message: `Unsupported operator ${JSON.stringify(raw)}`,
    start,
  })
  return { end, raw, start, type: TokenType.Unknown, value: raw }
}

/**
 * Read a scoped member field token (`@` or `@.path`).
 * @param source - Query source.
 * @param start - At-sign offset.
 * @param diagnostics - Diagnostic sink.
 * @returns The scoped field token.
 */
function scopedFieldToken(
  source: string,
  start: number,
  diagnostics: QueryDiagnostic[],
): Token {
  let end = start + 1
  while (source[end] === '.') {
    if (!IDENTIFIER_START.test(source[end + 1] ?? '')) {
      diagnostics.push({
        end: end + 1,
        message: 'Expected a field name after "."',
        start: end,
      })
      break
    }
    end += 2
    while (end < source.length && IDENTIFIER_PART.test(source[end] as string)) end += 1
  }
  const raw = source.slice(start, end)
  return { end, raw, start, type: TokenType.Field, value: raw }
}

/**
 * Read a field path or keyword token.
 * @param source - Query source.
 * @param start - Identifier offset.
 * @param diagnostics - Diagnostic sink.
 * @returns The field or keyword token.
 */
function fieldToken(source: string, start: number, diagnostics: QueryDiagnostic[]): Token {
  let end = start + 1
  while (end < source.length && IDENTIFIER_PART.test(source[end] as string)) end += 1

  let dotted = false
  let filtered = false
  while (end < source.length) {
    if (source[end] === '[' || source[end] === '{') {
      const next = source[end] === '['
        ? collectionFilterEnd(source, end, diagnostics)
        : collectionOptionEnd(source, end, diagnostics)
      if (next === -1) {
        end = source.length
        break
      }
      if (!countSuffix(source, next)) break
      filtered = true
      end = next
      continue
    }
    if (source[end] !== '.') break
    const special = ['$total', '$matched', '$inserted'].find(candidate => (
      source.startsWith(candidate, end + 1)
      && !IDENTIFIER_PART.test(source[end + 1 + candidate.length] ?? '')
    ))
    if (special !== undefined) {
      dotted = true
      end += special.length + 1
      continue
    }
    if (!IDENTIFIER_START.test(source[end + 1] ?? '')) {
      diagnostics.push({
        end: end + 1,
        message: 'Expected a field name after "."',
        start: end,
      })
      break
    }
    dotted = true
    end += 2
    while (end < source.length && IDENTIFIER_PART.test(source[end] as string)) end += 1
  }

  const raw = source.slice(start, end)
  if (!dotted && !filtered) {
    if (raw === 'true' || raw === 'false') {
      return { end, raw, start, type: TokenType.Boolean, value: raw === 'true' }
    }
    if (raw === 'null') return { end, raw, start, type: TokenType.Null, value: null }
  }

  return { end, raw, start, type: TokenType.Field, value: raw }
}

/**
 * Whether a directive group is followed by a matched/total count suffix.
 * @param source - Query source.
 * @param start - Offset immediately after the directive group.
 * @returns True for `.$matched` or `.$total`.
 */
function countSuffix(source: string, start: number): boolean {
  if (source[start] !== '.') return false
  return ['$total', '$matched'].some(candidate => (
    source.startsWith(candidate, start + 1)
    && !IDENTIFIER_PART.test(source[start + 1 + candidate.length] ?? '')
  ))
}

/**
 * Read one balanced collection filter group.
 * @param source - Query source.
 * @param start - Opening bracket offset.
 * @param diagnostics - Diagnostic sink.
 * @returns Exclusive group end, or -1 when unbalanced.
 */
function collectionFilterEnd(
  source: string,
  start: number,
  diagnostics: QueryDiagnostic[],
): number {
  return balancedGroupEnd(source, start, '[', ']', diagnostics, 'Unterminated collection filter')
}

/**
 * Read one balanced collection options group.
 * @param source - Query source.
 * @param start - Opening brace offset.
 * @param diagnostics - Diagnostic sink.
 * @returns Exclusive group end, or -1 when unbalanced.
 */
function collectionOptionEnd(
  source: string,
  start: number,
  diagnostics: QueryDiagnostic[],
): number {
  return balancedGroupEnd(source, start, '{', '}', diagnostics, 'Unterminated collection options')
}

/**
 * Read one balanced directive group.
 * @param source - Query source.
 * @param start - Opening delimiter offset.
 * @param open - Opening delimiter.
 * @param close - Closing delimiter.
 * @param diagnostics - Diagnostic sink.
 * @param message - Unterminated diagnostic message.
 * @returns Exclusive group end, or -1 when unbalanced.
 */
function balancedGroupEnd(
  source: string,
  start: number,
  open: string,
  close: string,
  diagnostics: QueryDiagnostic[],
  message: string,
): number {
  let depth = 1
  let quote: string | null = null
  let index = start + 1
  while (index < source.length) {
    const character = source[index] as string
    if (quote !== null) {
      if (character === '\\') index += 1
      else if (character === quote) quote = null
    } else if (character === '"' || character === "'" || character === '`') {
      quote = character
    } else if (character === open) {
      depth += 1
    } else if (character === close) {
      depth -= 1
      if (depth === 0) return index + 1
    }
    index += 1
  }
  diagnostics.push({
    end: source.length,
    message,
    start,
  })
  return -1
}
