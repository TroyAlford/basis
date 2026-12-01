import type { DerivedCollectionDefinition, EffectiveFieldDefinition, EntityDefinition, EnumDefinition, FieldDefinition, Graph, RelationshipDefinition, ScalarFieldDefinition } from 'basis/server'
import { FieldType } from 'basis/server'
import type { EmittedFile } from '../emitter'
import { emitter } from '../emitter'

/**
 * Generate TypeScript entity types.
 * @param graph - Canonical application Graph.
 * @returns Deterministic TypeScript source.
 */
export function generateTypes(graph: Graph): string {
  const definitions = graph.definitions
  const entities = [...definitions.entities].sort((left, right) => left.name.localeCompare(right.name))
  const relationships = [...definitions.relationships].sort((left, right) => left.name.localeCompare(right.name))
  const enums = [...definitions.enums].sort((left, right) => left.name.localeCompare(right.name))
  const enumMembers = entities
    .map(entity => `${entity.name} = '${entity.name}',`)
    .join('\n')
  const blocks: string[] = [
    `/** Generated from the canonical Basis entity definitions. Do not edit by hand. */

import type { CollectionMutationTarget as $BasisCollectionMutationTarget, MutationRecord as $BasisMutationRecord } from 'basis/server'

export enum $BasisEntities {
${enumMembers}
}

export interface Reference {
readonly entity: $BasisEntities,
readonly id: string,
readonly name: string,
}

export interface Entity extends Reference {
readonly createdAt: string | null,
readonly createdBy: Reference | null,
readonly lastUpdatedAt: string | null,
readonly lastUpdatedBy: Reference | null,
}`,
  ]
  for (const enumeration of enums) blocks.push(enumBlock(enumeration))
  for (const entity of entities) blocks.push(entityBlock(entity, definitions))
  for (const entity of entities) blocks.push(mutationRecordBlock(entity, definitions))
  for (const relationship of relationships) blocks.push(relationshipBlock(relationship))
  blocks.push(mutationTargetsBlock(entities, relationships))
  return `${blocks.join('\n\n')}\n`
}

/**
 * Render one named Graph enum.
 * @param enumeration - Canonical enum definition.
 * @returns Generated TypeScript block.
 */
function enumBlock(enumeration: EnumDefinition): string {
  const members = enumeration.values.map(value => (
    `/** ${jsdoc(value.description)} */\n` +
    `${value.member} = '${value.value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}',`
  )).join('\n')
  return `export enum ${enumeration.name} {\n${members}\n}`
}

/**
 * Make one description safe inside a single-line JSDoc comment.
 * @param description - Authored description.
 * @returns Escaped description.
 */
function jsdoc(description: string): string {
  return description.replaceAll('*/', '*\\/').replaceAll(/\s+/gu, ' ').trim()
}

/**
 * Render one entity interface.
 * @param entity - Entity definition.
 * @param definitions - Canonical definitions.
 * @returns Generated TypeScript block.
 */
function entityBlock(entity: EntityDefinition, definitions: Graph['definitions']): string {
  const parent = entity.parent === 'Entity' ? 'Entity' : entity.parent
  const members = [
    { line: `readonly entity: ${discriminatorType(entity, definitions)},`, name: 'entity' },
    ...entity.fields
      .filter(field => (
        field.name !== 'id'
        && field.type !== FieldType.Collection
        && field.type !== FieldType.Inverse
      ))
      .map(field => ({
        line: `readonly ${field.name}: ${fieldType(field)},`,
        name: field.name,
      })),
  ].sort((left, right) => left.name.localeCompare(right.name))
  return `export interface ${entity.name} extends ${parent} {
${members.map(member => member.line).join('\n')}
}`
}

/**
 * Render one entity's discriminator union.
 * @param entity - Entity definition.
 * @param definitions - Canonical definitions.
 * @returns TypeScript discriminator type.
 */
function discriminatorType(
  entity: EntityDefinition,
  definitions: Graph['definitions'],
): string {
  const leaves = entity.abstract ? definitions.concreteDescendants(entity.name) : [entity]
  return leaves.map(leaf => `$BasisEntities.${leaf.name}`).join(' | ') || '$BasisEntities'
}

/**
 * Render one entity's mutation record with its declared Collection navigators.
 * @param entity - Entity definition.
 * @param definitions - Canonical definitions.
 * @returns Generated TypeScript block.
 */
function mutationRecordBlock(
  entity: EntityDefinition,
  definitions: Graph['definitions'],
): string {
  const collections = [...entity.collections]
    .sort((left, right) => left.name.localeCompare(right.name))
    .map(collection => (
      `readonly ${collection.name}: $BasisCollectionMutationTarget<${collectionItemType(collection, definitions)}>,`
    ))
  const name = mutationRecordName(entity)
  if (collections.length === 0) {
    return `export type ${name} = ${entity.name} & $BasisMutationRecord`
  }
  return `export type ${name} = ${entity.name} & $BasisMutationRecord & {
${collections.join('\n')}
}`
}

/**
 * Resolve the generated record type returned by one Collection mutation.
 * @param collection - Derived Collection definition.
 * @param definitions - Canonical definitions.
 * @returns Generated TypeScript type name.
 */
function collectionItemType(
  collection: DerivedCollectionDefinition,
  definitions: Graph['definitions'],
): string {
  if (collection.kind === 'inverse') {
    const target = definitions.entity(collection.target)
    return target === undefined ? '$BasisMutationRecord' : mutationRecordName(target)
  }
  return relationshipRecordName(collection.relationship)
}

/**
 * Build one collision-safe entity mutation record name.
 * @param entity - Entity definition.
 * @returns Generated type name.
 */
function mutationRecordName(entity: Pick<EntityDefinition, 'name'>): string {
  return `$BasisEntityMutation${entity.name}`
}

/**
 * Build one collision-safe relationship record name.
 * @param relationship - Relationship definition.
 * @returns Generated type name.
 */
function relationshipRecordName(relationship: Pick<RelationshipDefinition, 'name'>): string {
  return `$BasisRelationship${relationship.name}`
}

/**
 * Render one named relationship record interface.
 * @param relationship - Named relationship.
 * @returns Generated TypeScript block.
 */
function relationshipBlock(relationship: RelationshipDefinition): string {
  const members = [
    ...relationship.between.map(endpoint => ({
      line: `readonly ${endpoint.field}: string,`,
      name: endpoint.field,
    })),
    ...relationship.fields.map(field => ({
      line: `readonly ${field.name}: ${fieldType(field)},`,
      name: field.name,
    })),
    { line: 'readonly createdAt: string | null,', name: 'createdAt' },
    { line: 'readonly createdBy: Reference | null,', name: 'createdBy' },
    { line: 'readonly lastUpdatedAt: string | null,', name: 'lastUpdatedAt' },
    { line: 'readonly lastUpdatedBy: Reference | null,', name: 'lastUpdatedBy' },
  ].sort((left, right) => left.name.localeCompare(right.name))
  return `export interface ${relationshipRecordName(relationship)} extends $BasisMutationRecord {
${members.map(member => member.line).join('\n')}
}`
}

/**
 * Render the generated target-name to mutation-record map augmentation.
 * @param entities - Entity definitions.
 * @param relationships - Relationship definitions.
 * @returns Generated TypeScript block.
 */
function mutationTargetsBlock(
  entities: readonly EntityDefinition[],
  relationships: readonly RelationshipDefinition[],
): string {
  const targets = [
    ...entities.map(entity => `${entity.name}: ${mutationRecordName(entity)},`),
    ...relationships.map(relationship => (
      `${relationship.name}: ${relationshipRecordName(relationship)},`
    )),
  ].sort((left, right) => left.localeCompare(right))
  return `declare module 'basis/server' {
interface MutationTargets {
${targets.join('\n')}
}
}`
}

/**
 * Render one field's hydrated TypeScript type.
 * @param field - Effective or authored field.
 * @returns TypeScript type expression.
 */
function fieldType(field: EffectiveFieldDefinition | FieldDefinition): string {
  if (field.type === FieldType.Collection) return 'unknown'
  if (field.type === FieldType.Entity) {
    return field.nullable === false ? 'Reference' : 'Reference | null'
  }
  if (field.type === FieldType.Array) {
    const array = `readonly ${scalarType(field.items.type)}[]`
    return field.nullable === true ? `${array} | null` : array
  }
  if (field.type === FieldType.JSON) return 'unknown'
  if (field.type === FieldType.Inverse) return 'unknown'
  if (field.type === FieldType.Enum) {
    return field.nullable === true ? `${field.enum} | null` : field.enum
  }
  const scalar = scalarType(field.type)
  return field.nullable === true ? `${scalar} | null` : scalar
}

/**
 * Render one scalar TypeScript type.
 * @param type - Scalar field type.
 * @returns TypeScript type expression.
 */
function scalarType(type: ScalarFieldDefinition['type']): string {
  switch (type) {
    case FieldType.Boolean: return 'boolean'
    case FieldType.Number: return 'number'
    case FieldType.String:
    case FieldType.Date:
    case FieldType.ID:
    case FieldType.Timestamp: return 'string'
    default: return 'unknown'
  }
}

/**
 * Generate the TypeScript emitter file set.
 * @param graph - Canonical application Graph.
 * @returns One generated TypeScript file.
 */
export function typescriptOutput(graph: Graph): readonly EmittedFile[] {
  return [{ content: generateTypes(graph), name: 'index' }]
}

/** Independently owned TypeScript entity emitter. */
export const TypeScriptEmitter = emitter(
  { extension: 'ts', folder: 'typescript' },
  typescriptOutput,
)

// Emitter modules are discovered and invoked by their default export.
export default TypeScriptEmitter
