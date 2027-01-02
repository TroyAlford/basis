import type { ScalarFieldType } from '../../utilities/query/ScalarField'
import type { EffectiveFieldDefinition, FieldDefinition } from './EntityDefinitions'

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
 * Resolve the PostgreSQL array type for one array field.
 * @param items - Array element kind.
 * @returns The native PostgreSQL array type.
 */
export function postgresArrayType(items: ScalarFieldType): string {
  return `${postgresScalarType(items)}[]`
}

/**
 * @param items - Array element kind.
 * @returns An empty array with its required cast.
 */
export function postgresEmptyArray(items: ScalarFieldType): string {
  return `ARRAY[]::${postgresArrayType(items)}`
}

/**
 * Resolve the PostgreSQL type for a stored field.
 * @param field - Effective physical field definition.
 * @returns The PostgreSQL type name, or undefined for absent or navigation fields.
 */
export function postgresFieldType(field: EffectiveFieldDefinition): string
export function postgresFieldType(field: FieldDefinition | undefined): string | undefined
export function postgresFieldType(field: FieldDefinition | undefined): string | undefined {
  if (!field || field.type === 'Collection' || field.type === 'Inverse') return undefined
  if (field.type === 'Entity' || field.type === 'Enum') return 'text'
  if (field.type === 'Array') return postgresArrayType(field.items.type)
  if (field.type === 'JSON') return 'jsonb'
  return postgresScalarType(field.type)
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
