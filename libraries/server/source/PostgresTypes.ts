import type { ScalarFieldType } from './EntityDefinitions'

/**
 * Resolve the canonical PostgreSQL scalar type for one authored field kind.
 *
 * This is the single PostgreSQL type boundary shared by physical DDL and
 * bound-query operands. TypeScript and JSON Schema formats remain separate
 * consumer concerns.
 * @param type - Scalar field kind.
 * @returns PostgreSQL type name.
 * @throws {Error} When the field kind is not a PostgreSQL scalar.
 */
export function postgresScalarType(type: ScalarFieldType): string {
  switch (type) {
    case 'Boolean': return 'boolean'
    case 'Date': return 'date'
    case 'ID': return 'text'
    case 'Number': return 'double precision'
    case 'String': return 'text'
    case 'Timestamp': return 'timestamptz'
    default: throw new Error(`Unsupported PostgreSQL scalar type: ${String(type)}`)
  }
}

/**
 * Quote one physical identifier, including literal dots.
 * @param identifier - One table, column, role or schema name.
 * @returns The quoted identifier.
 */
export function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`
}

/**
 * Quote each component of a qualified name.
 * @param identifier - Dot-separated identifier.
 * @returns The quoted qualified name.
 */
export function quoteQualifiedIdentifier(identifier: string): string {
  return identifier.split('.').map(quoteIdentifier).join('.')
}

/**
 * Quote one PostgreSQL string literal.
 * @param value - The literal value.
 * @returns The quoted literal.
 */
export function quoteLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}
