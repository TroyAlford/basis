import type { CollectionSqlRelation } from './CollectionSql'
import { collectionSqlRelation } from './CollectionSql'
import type { AssociationDefinition, DerivedCollectionDefinition, DerivedSingularDefinition, EffectiveFieldDefinition, EntityDefinition, EntityDefinitions, QueryFieldDefinition, RelationshipDefinition } from './EntityDefinitions'
import { collectionIdentity, collectionTarget, Constraint, FieldType, identityDefinition, logicalFieldContract, relationshipRecordFields, relationshipView } from './EntityDefinitions'
import { Operator } from './Operator'
import type { PathFailure, PhysicalPathVariant, ResolvedPredicatePath } from './PathResolution'
import { MAX_GRAPH_PATH_DEPTH, resolvePredicatePath } from './PathResolution'
import { parseCollectionDirectives, splitFieldPath } from './PathSyntax'
import type { Filter } from './Predicate'
import { arrayItemField, Predicate } from './Predicate'
import { PredicateEligibility } from './PredicateEligibility'
import { QueryNormalizer } from './QueryNormalizer'
import type { ArrayScope, BoundScalar, CollectionScope, CountScope, OrderBy, QueryScope, SqlFragment } from './SQL'
import { SQL, sqlConcat, sqlFragment, sqlText, sqlValue } from './SQL'

/** Options accepted by a polymorphic entity query. */
export interface PolymorphicQueryOptions {
  /** Internal unique alias prefix for correlated projected collections. */
  readonly aliasPrefix?: string,
  /** Effective scalar, scalar-array, JSON, collection, or singular-reference paths to project. */
  readonly fields: readonly string[],
  /** Maximum rows to return; defaults to 25, or `null` for unlimited. */
  readonly limit?: number | null,
  /** Rows to skip; defaults to 0. */
  readonly offset?: number,
  /** Explicit effective-field ordering, single or multi-level. */
  readonly orderBy?: OrderBy,
  /** Internal raw root condition used to correlate a projected collection. */
  readonly rawWhere?: SqlFragment,
  /** Internal CTE namespace for nested compiler scopes. */
  readonly relationPrefix?: string,
  /** Internal root alias used by correlated projected collections. */
  readonly rootAlias?: string,
  /** Effective-field predicate. */
  readonly where?: Filter | Readonly<Record<string, unknown>> | string,
}

/** A compiled polymorphic query and its row hydrator. */
export interface CompiledPolymorphicQuery {
  /** Convert one flat SQL row into the requested nested projection. */
  readonly hydrate: (row: Record<string, unknown>) => Record<string, unknown>,
  /** Complete SQL statement. */
  readonly sql: string,
  /** Values bound to `$1`, `$2`, … in order. */
  readonly values: readonly unknown[],
}

/** One selected scalar column. */
interface ScalarProjection {
  /** SQL column alias. */
  readonly alias: string,
  /** Output field name. */
  readonly name: string,
}

/** The default universal identity selected for one reference target. */
interface IdentityProjection {
  /** SQL column alias for the target ID. */
  readonly entity: string,
  /** SQL column alias for the target discriminator. */
  readonly id: string,
  /** SQL column alias for the target name. */
  readonly name: string,
}

/** One projected collection compiled as a correlated child query. */
interface ProjectedCollectionProjection {
  /** SQL column alias carrying the JSON item array. */
  readonly alias: string,
  /** Convert the JSON items into the `{ items, $matched, $total }` envelope. */
  readonly hydrate: (row: Record<string, unknown>) => {
    $matched: number,
    $total: number,
    items: unknown[],
  },
  /** SQL column alias carrying the filtered count. */
  readonly matchedAlias: string,
  /** Output field name. */
  readonly name: string,
  /** SQL column alias carrying the unfiltered count. */
  readonly totalAlias: string,
}

/** Requested paths below one collection navigation. */
interface ProjectedCollectionSpec {
  /** Collection navigation metadata. */
  readonly collection: DerivedCollectionDefinition,
  /** Navigational depth of the collection occurrence from the query root. */
  readonly depth: number,
  /** Whether this collection already received a directive path. */
  directivesSeen: boolean,
  /** Relationship-owned scalar fields requested on the item. */
  readonly edgeFields: Set<string>,
  /** Relative target fields requested below the collection. */
  readonly fields: Set<string>,
  /** Collection-context filters. */
  readonly filters: Set<string>,
  /** Requested page size; `null` means unlimited. */
  limit?: number | null,
  /** Requested page offset. */
  offset?: number,
  /** Requested item ordering. */
  orderBy?: OrderBy,
}

/** One nested singular reference. */
interface ReferenceProjection {
  /** Canonical association for each target node. */
  readonly associations: readonly (AssociationDefinition | undefined)[],
  /** Output reference field name. */
  readonly name: string,
  /** Variant target nodes; a normal reference has exactly one. */
  readonly nodes: readonly ProjectionNode[],
}

/** Path-local navigation state used for reciprocal backtracking checks. */
interface TraversalState {
  /** Reciprocal association entered by the previous step. */
  readonly association?: AssociationDefinition,
  /** Direction of the previous step. */
  readonly direction: 'forward' | 'inverse',
}

/** One entity occurrence in a projection tree. */
interface ProjectionNode {
  /** Effective-field and descendant metadata for this occurrence. */
  readonly context: EntityContext,
  /** Field names already selected at this node. */
  readonly fieldNames: Set<string>,
  /** Non-identity scalar fields selected at this node. */
  readonly fields: ScalarProjection[],
  /** Whether identity fields have been selected for a reference node. */
  identity?: IdentityProjection,
  /** Joins required to reach this occurrence from the selected root. */
  readonly joins: readonly SqlFragment[],
  /** Reference identity expression available from the parent row. */
  parentIdentity?: {
    /** Parent row alias exposing the reference column. */
    readonly alias: string,
    /** Reference column expression carrying the target identity. */
    readonly expression: string,
  },
  /** Reference path from the query root. */
  readonly path: readonly string[],
  /** Projected collection output descriptors. */
  readonly projectedCollections: ProjectedCollectionProjection[],
  /** Projected collection specifications by collection name. */
  readonly projectedSpecs: Map<string, ProjectedCollectionSpec>,
  /** Singular references by name. */
  readonly referenceNames: Map<string, ReferenceProjection>,
  /** Singular references selected at this node. */
  readonly references: ReferenceProjection[],
}

/** Local join sink used by root filters or a correlated collection scope. */
interface FilterJoinScope {
  /** Allocate a unique SQL alias. */
  alias(prefix: string): string,
  /** Reference-target contexts shared within this sink. */
  readonly cache: Map<string, EntityContext>,
  /** Append one SQL join to the active relation. */
  join(sql: SqlFragment | string): void,
}

/** One canonical physical path branch with its SQL occurrence aliases. */
interface CanonicalFilterBranch {
  /** Occurrence owning the terminal field or collection. */
  readonly context: EntityContext,
  /** Physical occurrences keyed by logical reference prefix. */
  readonly occurrences: ReadonlyMap<string, string>,
  /** Canonical physical sequence and restrictions. */
  readonly variant: PhysicalPathVariant,
}

/** One descendant-only field declaration group. */
interface DescendantField {
  /** Distinct canonical type/format/reference-target contracts. */
  readonly contracts: ReadonlySet<string>,
  /** Field name. */
  readonly name: string,
  /** Canonical field type shared by compatible declarations. */
  readonly type: FieldType,
  /** Owner/leaf variants that declare the field. */
  readonly variants: readonly DescendantVariant[],
}

/** One owner/contract group for a descendant-only field. */
interface DescendantVariant {
  /** Effective field declaration. */
  readonly field: EffectiveFieldDefinition,
  /** Concrete leaves that expose this declaration. */
  readonly leaves: readonly string[],
  /** Physical owner table. */
  readonly owner: string,
}

/** Effective-field metadata for one entity occurrence. */
interface EntityContext {
  /** Base table holding the entity row. */
  readonly baseAlias: string,
  /** Derived collection navigations exposed by this occurrence. */
  readonly collections: ReadonlyMap<string, DerivedCollectionDefinition>,
  /** Entity definition for this occurrence. */
  readonly definition: EntityDefinition,
  /** Descendant-only fields keyed by logical name. */
  readonly descendants: ReadonlyMap<string, DescendantField>,
  /** Effective fields keyed by logical name. */
  readonly effective: ReadonlyMap<string, EffectiveFieldDefinition>,
  /** Whether this occurrence is a reference target rather than the root. */
  readonly isTarget: boolean,
  /** Field-owner aliases already joined for this occurrence. */
  readonly ownerAliases: Map<string, string>,
  /** Universal identity root alias. */
  readonly rootAlias: string,
  /** Whether the root table alias has already been joined. */
  rootJoined: boolean,
  /** Whether this occurrence is the universal `Entity` root itself. */
  readonly rootOnly: boolean,
  /** Effective singular inverse navigations exposed by this occurrence. */
  readonly singularNavigations: ReadonlyMap<string, DerivedSingularDefinition>,
}

/** SQL for one collection occurrence and the Graph definitions used to compile it. */
interface CollectionRelationPlan extends CollectionSqlRelation {
  /** Resolved Graph navigation. */
  readonly collection: DerivedCollectionDefinition,
  /** Alias of the owning occurrence. */
  readonly parentAlias: string,
  /** Projection scope for the target fields. */
  readonly target: EntityDefinition,
}

/** One physical member query for a collection projection. */
interface CollectionMemberQuery extends SqlFragment {
  /** Hydrate one selected member row. */
  readonly hydrate: (row: Record<string, unknown>) => Record<string, unknown>,
}

/** One physical adapter for collection member rows. */
interface CollectionMemberAdapter {
  /** Compile one member query, optionally filtered. */
  readonly compile: (filter?: string) => CollectionMemberQuery,
  /** Output aliases available for ordering. */
  readonly orderable: ReadonlySet<string>,
}

/** One field required from an authorized entity relation. */
interface AuthorizedField {
  /** Stable output alias used by the outer query. */
  readonly alias: string,
  /** Effective field metadata. */
  readonly field: EffectiveFieldDefinition,
}

/** One selected reachable identity source for an authorized relation. */
interface AuthorizedRestriction {
  /** Reference column carrying the reachable identity. */
  readonly column: string,
  /** Relation exposing the selected identity column. */
  readonly relation: string,
}

/** One reachable restricted relation and its selected identity source. */
interface AuthorizedReachableGroup {
  /** Restricted CTE name for the requested entity or abstract union. */
  readonly cte: string,
  /** Whether the group has been emitted. */
  emitted: boolean,
  /** Restricted CTE names for concrete descendants of an abstract target. */
  readonly leaves: ReadonlyMap<string, string>,
  /** Requested entity name. */
  readonly name: string,
  /** Selected identity source. */
  readonly source: AuthorizedRestriction,
}

/**
 * Plan leaf-rooted authorized relations from Graph field requirements.
 *
 * Requirements are registered while the existing resolver walks fields,
 * references, filters and collections. SQL is emitted only after all
 * requirements are known; no finished statement is parsed or rewritten.
 */
class AuthorizedRelations {
  /** Concrete and abstract entity relations keyed by entity name. */
  readonly #relations = new Map<string, Map<string, AuthorizedField | null>>()
  /** Canonical entity definitions. */
  readonly #entities: EntityDefinitions
  /** Prefix that prevents nested compiler CTEs from shadowing outer relations. */
  readonly #prefix: string
  /** Whether set-oriented flat plans materialize concrete relations. */
  #materialized = false
  /** Root relations that must remain inline so filters can narrow them. */
  readonly #excluded = new Set<string>()
  /** Reachable identity groups keyed by target and selected source. */
  readonly #groups = new Map<string, AuthorizedReachableGroup>()
  /** Monotonic suffix for reachable CTE names. */
  #groupIndex = 0
  /** Root reference identities keyed by entity name. */
  readonly #reachable = new Map<string, Map<string, AuthorizedRestriction>>()
  /** Base relations already emitted with a shared reachable restriction. */
  readonly #emittedBase = new Set<string>()
  /** Relations referenced without a reachable identity restriction. */
  readonly #baseUsed = new Set<string>()
  /** CTE relations available before the current emission point. */
  readonly #available = new Set<string>()
  /** Raw table relations registered as query roots. */
  readonly #raw = new Map<string, string>()

  /**
   * Create one relation planner for a query compilation.
   * @param entities - Canonical entity definitions.
   * @param prefix - Nested compiler CTE prefix.
   */
  constructor(entities: EntityDefinitions, prefix = '') {
    this.#entities = entities
    this.#prefix = prefix
  }

  /**
   * Materialize concrete authorized relations for a flat set plan.
   * @param exclude - Relations that must remain inline for early filtering.
   */
  materialize(exclude?: string | readonly string[]): void {
    this.#materialized = true
    const names = typeof exclude === 'string' ? [exclude] : exclude ?? []
    for (const name of names) this.#excluded.add(name)
  }

  /**
   * Keep one relation inline because a collection projects it directly.
   * @param name - Entity name.
   */
  exclude(name: string): void {
    this.#excluded.add(name)
  }

  /**
   * Report whether flat planning has enabled materialized relations.
   * @returns Whether projections should use reachable identity inputs.
   */
  get materialized(): boolean {
    return this.#materialized
  }

  /**
   * Report whether one relation is projected directly by a collection.
   * @param name - Entity name.
   * @returns Whether the relation must remain inline.
   */
  isExcluded(name: string): boolean {
    return this.#excluded.has(name)
  }

  /**
   * Create or reuse one reachable restricted relation.
   *
   * Each selected identity source gets its own CTE so a later reference from a
   * different row set cannot silently reuse an earlier, narrower identity set.
   * Multiple references from the same source still share one CTE.
   * @param name - Entity name being projected.
   * @param relation - Relation exposing the selected reference identities.
   * @param column - Reference column carrying the reachable identity.
   * @returns Quoted restricted CTE name.
   */
  reachable(name: string, relation: string, column: string): string {
    if (name === 'Entity' || this.#excluded.has(name) || !this.#materialized) {
      return this.relation(name)
    }
    const definition = this.#entities.entity(name)
    if (definition === undefined) return this.relation(name)
    const key = `${name}\u0000${relation}\u0000${column}`
    const existing = this.#groups.get(key)
    if (existing) return quote(existing.cte)
    const index = this.#groupIndex
    this.#groupIndex += 1
    const cte = `reachable_${this.#prefix}${name}_${index}`
    const leaves = new Map<string, string>()
    if (definition.abstract) {
      for (const leaf of this.#entities.concreteDescendants(name)) {
        leaves.set(leaf.name, `reachable_${this.#prefix}${leaf.name}_${index}`)
      }
    }
    this.#groups.set(key, {
      cte,
      emitted: false,
      leaves,
      name,
      source: { column, relation },
    })
    return quote(cte)
  }

  /**
   * Register one selected identity source for the shared base relation.
   *
   * Root projections materialize their selected rows once, so a root
   * reference can share one restriction across every root row. Nested
   * references use their own per-source restricted relation instead.
   * @param name - Entity name being projected.
   * @param relation - Relation exposing the selected reference identities.
   * @param column - Reference column carrying the reachable identity.
   */
  baseReachable(name: string, relation: string, column: string): void {
    if (name === 'Entity' || !this.#materialized) return
    const definition = this.#entities.entity(name)
    if (definition === undefined) return
    const key = `${relation}\u0000${column}`
    if (definition.abstract) {
      if (!this.#reachable.has(name)) this.#reachable.set(name, new Map())
      for (const leaf of this.#entities.concreteDescendants(name)) {
        const fields = this.#reachable.get(leaf.name) ?? new Map<string, AuthorizedRestriction>()
        fields.set(key, { column, relation })
        this.#reachable.set(leaf.name, fields)
      }
      return
    }
    const fields = this.#reachable.get(name) ?? new Map<string, AuthorizedRestriction>()
    fields.set(key, { column, relation })
    this.#reachable.set(name, fields)
  }

  /**
   * Record a CTE relation that later reachable restrictions may reference.
   * @param name - Unquoted CTE name.
   */
  markAvailable(name: string): void {
    this.#available.add(name)
  }

  /**
   * Emit reachable restrictions whose identity sources are now available.
   *
   * Reference-to-reference chains are emitted in dependency order. Once a
   * group is emitted its CTE name becomes available to dependent groups.
   * @returns Ordered restricted CTE definitions.
   */
  flush(): string[] {
    const definitions: string[] = []
    let progressed = true
    while (progressed) {
      progressed = false
      for (const name of this.#orderedNames()) {
        if (this.#emittedBase.has(name) || !this.#hasBaseSources(name)) continue
        const definition = name === 'Entity' ? identityDefinition() : this.#entities.entity(name)
        if (definition === undefined) continue
        if (definition.abstract) {
          const leaves = this.#entities.concreteDescendants(name)
          if (!leaves.every(leaf => !this.#hasBaseSources(leaf.name) || this.#emittedBase.has(leaf.name))) continue
          definitions.push(this.#abstractDefinition(name))
          this.#emittedBase.add(name)
          this.#available.add(name)
          progressed = true
          continue
        }
        const sources = this.#baseSources(name)
        if (!sources.every(source => this.#sourceAvailable(source.relation))) continue
        definitions.push(this.#leafDefinition(
          definition,
          this.#relations.get(name) ?? new Map(),
          sources,
        ))
        this.#emittedBase.add(name)
        this.#available.add(name)
        progressed = true
      }
      for (const group of this.#groups.values()) {
        if (group.emitted || !this.#sourceAvailable(group.source.relation)) continue
        const name = group.name
        const definition = name === 'Entity' ? identityDefinition() : this.#entities.entity(name)
        if (definition === undefined) continue
        if (definition.abstract) {
          const aliases = [...(this.#relations.get(name) ?? new Map()).keys()]
          for (const leaf of this.#entities.concreteDescendants(name)) {
            const leafCte = group.leaves.get(leaf.name)
            if (leafCte === undefined) continue
            definitions.push(this.#leafDefinition(
              leaf,
              this.#relations.get(leaf.name) ?? new Map(),
              [group.source],
              leafCte,
            ))
            this.#available.add(leafCte)
          }
          definitions.push(this.#abstractUnion(name, group.cte, group.leaves, aliases))
        } else {
          definitions.push(this.#leafDefinition(
            definition,
            this.#relations.get(name) ?? new Map(),
            [group.source],
            group.cte,
          ))
        }
        group.emitted = true
        this.#available.add(group.cte)
        progressed = true
      }
    }
    return definitions
  }

  /**
   * Report whether one base relation has selected identity sources.
   * @param name - Entity name.
   * @returns Whether the base relation needs a reachable restriction.
   */
  #hasBaseSources(name: string): boolean {
    if ((this.#reachable.get(name)?.size ?? 0) > 0) return true
    const definition = name === 'Entity' ? identityDefinition() : this.#entities.entity(name)
    if (definition?.abstract !== true) return false
    return this.#entities.concreteDescendants(name)
      .some(leaf => (this.#reachable.get(leaf.name)?.size ?? 0) > 0)
  }

  /**
   * List the selected identity sources for one base relation.
   * @param name - Entity name.
   * @returns Selected restriction sources.
   */
  #baseSources(name: string): AuthorizedRestriction[] {
    return [...(this.#reachable.get(name)?.values() ?? [])]
  }

  /**
   * Report whether one dependency relation is available at this point.
   * @param relation - Unquoted relation name.
   * @returns Whether the source can be referenced now.
   */
  #sourceAvailable(relation: string): boolean {
    if (this.#available.has(relation)) return true
    const definition = this.#entities.entity(relation)
    if (definition !== undefined || relation === 'Entity') {
      return !this.#hasBaseSources(relation)
    }
    return true
  }

  /**
   * List planned relation names in dependency order.
   * @returns Concrete names followed by abstract names.
   */
  #orderedNames(): string[] {
    const names = [...this.#relations.keys()]
    const concrete = names.filter(name => {
      if (name === 'Entity') return false
      const definition = this.#entities.entity(name)
      return definition !== undefined && !definition.abstract
    })
    return [...concrete, ...names.filter(name => !concrete.includes(name))]
  }

  /**
   * Require one entity relation and return its stable SQL name.
   * @param name - Entity name.
   * @returns Quoted authorized relation name.
   */
  relation(name: string): string {
    const raw = this.#raw.get(name)
    if (raw !== undefined) return raw
    this.#ensure(name)
    this.#markBase(name)
    return quote(this.relationName(name))
  }

  /**
   * Resolve one authorized relation identifier without quoting.
   * @param name - Entity name.
   * @returns Stable relation identifier.
   */
  relationName(name: string): string {
    this.#ensure(name)
    this.#markBase(name)
    return `authorized_${this.#prefix}${name}`
  }

  /**
   * Record one relation and its abstract descendants as base-relation users.
   * @param name - Entity name.
   */
  #markBase(name: string): void {
    this.#baseUsed.add(name)
    const definition = name === 'Entity' ? identityDefinition() : this.#entities.entity(name)
    if (definition?.abstract !== true) return
    for (const leaf of this.#entities.concreteDescendants(name)) this.#baseUsed.add(leaf.name)
  }

  /**
   * Register one effective field required from an entity relation.
   * @param definition - Entity occurrence definition.
   * @param field - Effective field accessed by the compiler.
   */
  register(definition: EntityDefinition, field: EffectiveFieldDefinition): void {
    const alias = fieldAlias(field)
    const fields = this.#ensure(definition.name)
    fields.set(alias, { alias, field })
    if (definition.abstract) {
      for (const leaf of this.#entities.concreteDescendants(definition.name)) {
        const leafFields = this.#ensure(leaf.name)
        const available = leaf.effectiveFields.find(candidate => fieldAlias(candidate) === alias)
        leafFields.set(alias, available === undefined
          ? null
          : { alias, field: available })
      }
    }
  }

  /**
   * Register an output alias without an already resolved field.
   * @param name - Entity name.
   * @param alias - Required output alias.
   */
  registerAlias(name: string, alias: string): void {
    const definition = name === 'Entity' ? identityDefinition() : this.#entities.entity(name)
    if (!definition) throw new Error(`Unknown entity "${name}"`)
    const field = definition.effectiveFields.find(candidate => fieldAlias(candidate) === alias)
    if (field !== undefined) {
      this.register(definition, field)
      return
    }
    this.#ensure(name).set(alias, null)
    if (definition.abstract) {
      for (const leaf of this.#entities.concreteDescendants(name)) {
        const leafField = leaf.effectiveFields.find(candidate => fieldAlias(candidate) === alias)
        this.#ensure(leaf.name).set(alias, leafField === undefined ? null : { alias, field: leafField })
      }
    }
  }

  /**
   * Require the universal identity columns for one occurrence.
   * @param definition - Entity occurrence definition.
   */
  registerIdentity(definition: EntityDefinition): void {
    for (const alias of ['id', 'name', 'entity']) this.registerAlias(definition.name, alias)
  }

  /**
   * Emit reusable CTE definitions in dependency order.
   * @returns Quoted CTE definitions, or an empty array.
   */
  definitions(): string[] {
    for (const [name, required] of [...this.#relations]) {
      const definition = name === 'Entity' ? identityDefinition() : this.#entities.entity(name)
      if (!definition || (name !== 'Entity' && !definition.abstract)) continue
      for (const leaf of this.#entities.concreteDescendants(name)) {
        const leafFields = this.#ensure(leaf.name)
        for (const alias of required.keys()) {
          if (leafFields.has(alias)) continue
          const field = leaf.effectiveFields.find(candidate => fieldAlias(candidate) === alias)
          leafFields.set(alias, field === undefined ? null : { alias, field })
        }
      }
    }
    const grouped = new Set<string>()
    for (const group of this.#groups.values()) {
      grouped.add(group.name)
      for (const leaf of group.leaves.keys()) grouped.add(leaf)
    }
    return this.#orderedNames()
      .filter(name => !this.#emittedBase.has(name))
      .filter(name => this.#baseUsed.has(name) || !grouped.has(name) || this.#hasBaseSources(name))
      .map(name => (
        name !== 'Entity' && this.#entities.entity(name)?.abstract === false
          ? this.#concreteDefinition(name)
          : this.#abstractDefinition(name)
      ))
      .filter(definition => definition !== '')
  }

  /**
   * Ensure one relation requirement bucket exists.
   * @param name - Entity name.
   * @returns Mutable requirement map.
   */
  #ensure(name: string): Map<string, AuthorizedField | null> {
    let fields = this.#relations.get(name)
    if (fields) return fields
    const definition = name === 'Entity' ? identityDefinition() : this.#entities.entity(name)
    if (!definition && !this.#raw.has(name)) throw new Error(`Unknown entity "${name}"`)
    fields = new Map()
    this.#relations.set(name, fields)
    return fields
  }

  /**
   * Register one raw table relation as a query root.
   * @param definition - Synthetic definition owning the relation.
   * @param relation - Quoted physical relation.
   */
  registerRaw(definition: EntityDefinition, relation: string): void {
    this.#raw.set(definition.name, relation)
    if (!this.#relations.has(definition.name)) this.#relations.set(definition.name, new Map())
  }

  /**
   * Emit one concrete leaf relation.
   * @param name - Concrete entity name.
   * @returns CTE definition.
   */
  #concreteDefinition(name: string): string {
    const definition = this.#entities.entity(name)
    if (!definition) return ''
    return this.#leafDefinition(definition, this.#relations.get(name) ?? new Map())
  }

  /**
   * Emit one abstract relation as a UNION ALL of concrete leaf relations.
   * @param name - Abstract entity name, including `Entity`.
   * @returns CTE definition.
   */
  #abstractDefinition(name: string): string {
    const definition = name === 'Entity' ? identityDefinition() : this.#entities.entity(name)
    if (!definition) return ''
    const leaves = this.#entities.concreteDescendants(name)
    const required = this.#relations.get(name) ?? new Map()
    const aliases = [...required.keys()].sort()
    if (aliases.length === 0) aliases.push('id')
    const selects = leaves.map(leaf => {
      const leafFields = this.#relations.get(leaf.name) ?? new Map()
      for (const alias of aliases) {
        if (!leafFields.has(alias)) {
          const field = leaf.effectiveFields.find(candidate => fieldAlias(candidate) === alias)
          leafFields.set(alias, field === undefined ? null : { alias, field })
        }
      }
      return `SELECT ${aliases.map(alias => quote(alias)).join(', ')} ` +
        `FROM ${quote(`authorized_${this.#prefix}${leaf.name}`)}`
    })
    const cte = quote(`authorized_${this.#prefix}${name}`)
    if (selects.length === 0) {
      return `${cte} AS NOT MATERIALIZED (` +
        `SELECT ${aliases.map(alias => `NULL AS ${quote(alias)}`).join(', ')} WHERE FALSE)`
    }
    return `${cte} AS NOT MATERIALIZED (${selects.join(' UNION ALL ')})`
  }

  /**
   * Emit one reachable abstract union over restricted concrete relations.
   * @param name - Abstract entity name.
   * @param cte - Union CTE name.
   * @param leaves - Restricted CTE name by concrete leaf.
   * @param aliases - Projected output aliases.
   * @returns CTE definition.
   */
  #abstractUnion(
    name: string,
    cte: string,
    leaves: ReadonlyMap<string, string>,
    aliases: readonly string[],
  ): string {
    const output = aliases.length === 0 ? ['id'] : [...aliases].sort()
    const selects = [...leaves].map(([, leafCte]) => (
      `SELECT ${output.map(alias => quote(alias)).join(', ')} FROM ${quote(leafCte)}`
    ))
    if (selects.length === 0) {
      return `${quote(cte)} AS NOT MATERIALIZED (` +
        `SELECT ${output.map(alias => `NULL AS ${quote(alias)}`).join(', ')} WHERE FALSE)`
    }
    return `${quote(cte)} AS MATERIALIZED (${selects.join(' UNION ALL ')})`
  }

  /**
   * Project one concrete leaf with explicit output aliases.
   * @param definition - Concrete entity.
   * @param requirements - Required aliases and optional field metadata.
   * @param sources - Optional selected reachable identity sources.
   * @param cte - Optional reachable CTE name.
   * @returns CTE definition.
   */
  #leafDefinition(
    definition: EntityDefinition,
    requirements: ReadonlyMap<string, AuthorizedField | null>,
    sources: readonly AuthorizedRestriction[] = [],
    cte?: string,
  ): string {
    const aliases = [...requirements.keys()].sort()
    if (aliases.length === 0) aliases.push('id')
    const owners = new Map<string, string>([[definition.name, 'leaf']])
    const joins: string[] = []
    const projection = aliases.map(alias => {
      const required = requirements.get(alias)
      if (required === null || required === undefined) return `NULL AS ${quote(alias)}`
      const owner = required.field.owner
      let ownerAlias = owners.get(owner)
      if (ownerAlias === undefined) {
        ownerAlias = owner === 'Entity' ? 'root' : `owner_${owner}`
        owners.set(owner, ownerAlias)
        joins.push(
          `JOIN ${quote(owner)} ${quote(ownerAlias)} ` +
          `ON ${quote(ownerAlias)}.${quote('id')} = ${quote('leaf')}.${quote('id')}`,
        )
      }
      return `${quote(ownerAlias)}.${quote(alias)} AS ${quote(alias)}`
    })
    const name = definition.name
    const target = cte ?? `authorized_${this.#prefix}${name}`
    const mode = cte !== undefined
      ? 'MATERIALIZED'
      : this.#materialized && !this.#excluded.has(name)
        ? 'MATERIALIZED'
        : 'NOT MATERIALIZED'
    if (sources.length > 0 && mode === 'MATERIALIZED') {
      const reachable = sources.map(source => (
        `SELECT ${quote(source.column)} FROM ${quote(source.relation)} ` +
        `WHERE ${quote(source.column)} IS NOT NULL`
      )).join(' UNION ')
      return `${quote(target)} AS ${mode} (` +
        `SELECT ${projection.join(', ')} FROM ${quote(name)} ${quote('leaf')} ${joins.join(' ')} ` +
        `WHERE ${quote('leaf')}.${quote('id')} IN (${reachable}))`
    }
    return `${quote(target)} AS ${mode} (` +
      `SELECT ${projection.join(', ')} FROM ${quote(name)} ${quote('leaf')} ${joins.join(' ')})`
  }
}

/**
 * Resolve the stable output alias for one effective field.
 * @param field - Effective field.
 * @returns Physical reference column or logical scalar name.
 */
function fieldAlias(field: EffectiveFieldDefinition): string {
  return 'column' in field ? field.column : field.name
}

/**
 * Shared state for one statement's collection plan.
 *
 * Every nested item projection participates in the same statement, so alias,
 * CTE, and authorized-relation allocation must be shared. Otherwise a nested
 * projection could shadow an outer name or emit a duplicate target scan.
 */
interface ProjectionShared {
  /** Shared table-alias counter. */
  alias: number,
  /** CTE relation backing each alias used by reachable reference projections. */
  readonly aliasSources: Map<string, string>,
  /** Shared CTE-name counter. */
  cte: number,
  /** Ordered collection CTE definitions for the complete statement. */
  readonly definitions: SqlFragment[],
  /** Root reference identities waiting for the selected root relation. */
  readonly pendingBase: { readonly column: string, readonly name: string }[],
  /** Authorized relations and their shared CTE requirements. */
  readonly relations: AuthorizedRelations,
  /** Shared relationship-edge sources keyed by parent/source identity. */
  readonly sources: Map<string, string>,
}

/**
 * Build one entity-scoped projection tree and its SQL relation set.
 *
 * The compiler reuses canonical effective-field ownership, while adding
 * nullable descendant projections and singular reference joins. It never
 * performs per-row lookups; hydration only reshapes the single returned row.
 */
class QueryProjection {
  /** Selected SQL column expressions. */
  readonly columns: SqlFragment[] = []
  /** Additional joins required by the projection. */
  readonly joins: SqlFragment[] = []
  /** Root query occurrence. */
  readonly root: EntityContext
  /** Canonical entity definitions. */
  readonly #entities: EntityDefinitions
  /** Authorized relation requirements and their CTE definitions. */
  readonly #relations: AuthorizedRelations
  /** Statement-wide alias, CTE and authorized-relation scope. */
  readonly #shared: ProjectionShared
  /** Batched collection CTE definitions emitted after authorized relations. */
  readonly #batchDefinitions: SqlFragment[]
  /** Root predicate used to scope batched collection roots. */
  #rootPredicate?: SqlFragment
  /** Shared selected-root CTE used by every batch plan in this scope. */
  #batchRootSelection?: string
  /** Parent identity selections keyed by reference path. */
  readonly #batchParentSelections = new Map<string, string>()
  /**
   * Materialized identity rows for a nested item projection.
   *
   * When present, this projection is a flat child scope: the CTE already holds
   * the parent identity and target columns, so collection roots select from it
   * directly instead of rescanning the authorized target relation.
   */
  readonly #rootBase?: string
  /** Materialized selected-root rows shared by the final projection and children. */
  #rootRows?: string
  /** Root joins, predicate, ordering and pagination captured for the shared rows. */
  #rootConfig?: {
    readonly joins: readonly SqlFragment[],
    readonly ordering: string,
    readonly pagination: SqlFragment,
    readonly where: SqlFragment,
  }
  /** Filter-only expression overrides keyed by logical path. */
  readonly #filterExpressions = new Map<string, string>()
  /** Predicate-only renderers that bind filtered collection count values. */
  readonly #filterRenders = new Map<string, (bind: (value: BoundScalar) => SqlFragment) => SqlFragment | string>()
  /** Filter-only resolved fields keyed by logical path. */
  readonly #filterFields = new Map<string, QueryFieldDefinition>()
  /** Reusable collection relation plans keyed by logical collection path. */
  readonly #collectionPlans = new Map<string, CollectionRelationPlan>()
  /** Collection predicate scopes keyed by root navigation name. */
  readonly #collectionScopes = new Map<string, CollectionScope>()
  /** Count expressions and existence forms keyed by logical count path. */
  readonly #countFields = new Map<string, CountScope>()
  /** Count CTE definitions keyed by physical count path. */
  readonly #countScopes = new Map<string, CountScope>()
  /** Stable filter/projection reference contexts keyed by logical path. */
  readonly #filterContexts = new Map<string, EntityContext>()
  /** Filter paths that resolve to reference identities. */
  readonly #filterIdentities = new Set<string>()
  /** Values bound by collection subqueries. */
  readonly values: unknown[] = []
  /** Prefix that keeps nested compiler aliases unique. */
  readonly #aliasPrefix: string
  /** Namespace for CTE definitions in this compiler scope. */
  readonly #relationPrefix: string
  /** Navigational depth of this compiler's root occurrence. */
  readonly #baseDepth: number

  /**
   * Create the root occurrence for one query.
   * @param entities - Canonical definitions.
   * @param definition - Root entity being queried.
   * @param rootAlias - Root table alias for this query.
   * @param aliasPrefix - Prefix for nested compiler aliases.
   * @param relationPrefix - Prefix for nested relation CTE names.
   * @param shared - Statement-wide scope shared with nested flat projections.
   * @param rootBase - Materialized identity rows for a nested item projection.
   * @param context - Root occurrence for a nested item projection.
   * @param baseDepth - Navigational depth of the root occurrence.
   */
  constructor(
    entities: EntityDefinitions,
    definition: EntityDefinition,
    rootAlias = 't',
    aliasPrefix = '',
    relationPrefix = '',
    shared?: ProjectionShared,
    rootBase?: string,
    context?: EntityContext,
    baseDepth = 0,
  ) {
    this.#entities = entities
    this.#shared = shared ?? {
      alias: 0,
      aliasSources: new Map(),
      cte: 0,
      definitions: [],
      pendingBase: [],
      relations: new AuthorizedRelations(entities, relationPrefix),
      sources: new Map(),
    }
    this.#relations = this.#shared.relations
    this.#batchDefinitions = this.#shared.definitions
    this.#rootBase = rootBase
    this.#aliasPrefix = aliasPrefix
    this.#relationPrefix = relationPrefix
    this.#baseDepth = baseDepth
    this.root = context ?? {
      baseAlias: rootAlias,
      collections: contextCollections(entities, definition),
      definition,
      descendants: descendantFields(entities, definition),
      effective: new Map(definition.effectiveFields.map(field => [field.name, field])),
      isTarget: false,
      ownerAliases: new Map([[definition.name, rootAlias]]),
      rootAlias: 'r',
      rootJoined: false,
      rootOnly: false,
      singularNavigations: new Map(
        definition.singularNavigations.map(navigation => [navigation.name, navigation]),
      ),
    }
    if (rootBase !== undefined) this.#registerAliasSource(this.root.baseAlias, rootBase)
  }

  /**
   * Exclude one collection target and every collection target reachable from
   * its requested field paths, before any reference relation is materialized.
   * @param context - Occurrence owning the collection.
   * @param collection - Collection navigation.
   * @param fields - Relative field paths requested below the collection.
   */
  #excludeCollectionTarget(
    context: EntityContext,
    collection: DerivedCollectionDefinition,
    fields: ReadonlySet<string>,
  ): void {
    if (collection.persistence.kind === 'record') return
    const target = collectionTarget(collection, value => this.#entities.entity(value))
    this.#relations.exclude(target.name)
    this.#excludeNestedTargets(
      targetContext(this.#entities, target, 'target', 'target'),
      fields,
    )
  }

  /**
   * Walk relative field paths and exclude nested collection targets.
   * @param context - Occurrence whose fields are being inspected.
   * @param fields - Relative field paths.
   */
  #excludeNestedTargets(context: EntityContext, fields: ReadonlySet<string>): void {
    for (const field of fields) {
      let current = context
      for (const raw of splitFieldPath(field)) {
        const name = parseCollectionDirectives(raw).name
        const collection = current.collections.get(name)
        if (collection) {
          if (collection.persistence.kind === 'record') break
          const target = collectionTarget(collection, value => this.#entities.entity(value))
          this.#relations.exclude(target.name)
          current = targetContext(this.#entities, target, 'target', 'target')
          continue
        }
        const singular = current.singularNavigations.get(name)
        if (singular) {
          const target = singular.target === 'Entity'
            ? identityDefinition()
            : this.#entities.entity(singular.target)
          if (target === undefined) break
          current = targetContext(this.#entities, target, 'target', 'target')
          continue
        }
        const effective = current.effective.get(name)
        if (effective?.type === FieldType.Entity) {
          const target = effective.target === 'Entity'
            ? identityDefinition()
            : this.#entities.entity(effective.target)
          if (target === undefined) break
          current = targetContext(this.#entities, target, 'target', 'target')
          continue
        }
        break
      }
    }
  }

  /**
   * Build the requested projection paths.
   * @param fields - Effective scalar names or dotted singular-reference paths.
   * @param _valueStart - Retained value-start compatibility argument.
   * @param rootPredicate - Root predicate used to scope batched roots.
   * @returns A row hydrator for the requested nested shape.
   * @throws {Error} When a path is invalid or an expansion is not supported.
   */
  build(
    fields: readonly string[],
    _valueStart: number,
    rootPredicate?: SqlFragment,
  ): (row: Record<string, unknown>) => Record<string, unknown> {
    void _valueStart
    this.#rootPredicate = rootPredicate
    if (fields.length === 0) throw new Error('Query fields must be a non-empty array')
    const root = this.#node(this.root, [])
    for (const field of fields) {
      this.#addPath(root, splitFieldPath(field), undefined, this.#baseDepth)
    }
    const nodes: ProjectionNode[] = [root]
    for (const node of nodes) {
      for (const reference of node.references) nodes.push(...reference.nodes)
    }
    /*
     * Collection targets stay inline so their parent scope can narrow them.
     * Record every target before a reference projection can materialize a
     * relation that a later sibling collection reads directly, including
     * collections nested behind reference paths.
     */
    for (const node of nodes) {
      for (const spec of node.projectedSpecs.values()) {
        this.#excludeCollectionTarget(node.context, spec.collection, spec.fields)
      }
    }
    for (const node of nodes) {
      for (const spec of node.projectedSpecs.values()) {
        this.#validateCollectionProjection(spec)
        const key = collectionKey(node.path, spec.collection.name)
        const plan = this.#collectionPlan(spec.collection, node.context.baseAlias, key)
        const options = collectionOptions(spec)
        const { limit, offset, orderBy } = options
        if (limit !== null && (!Number.isInteger(limit) || limit < 0)) {
          throw new Error(`Collection "${key}" $limit must be a non-negative integer or null`)
        }
        if (!Number.isInteger(offset) || offset < 0) {
          throw new Error(`Collection "${key}" $offset must be a non-negative integer`)
        }
        if (orderBy !== undefined || !this.#addFlatCollection(node, spec, plan, options)) {
          this.#addProjectedCollection(node, spec, plan, key, options)
        }
      }
    }
    return row => hydrateRoot(row, root)
  }

  /**
   * Build the root filter join sink.
   * @returns A sink backed by the outer projection joins.
   */
  #outerFilterScope(): FilterJoinScope {
    return {
      alias: prefix => this.#nextAlias(prefix),
      cache: this.#filterContexts,
      join: sql => this.joins.push(typeof sql === 'string' ? sqlText(sql) : sql),
    }
  }

  /**
   * Build one unique batch CTE name for this compiler scope.
   * @param kind - Short CTE family name.
   * @returns Quoted CTE identifier.
   */
  #nextBatchCte(kind: string): string {
    const name = quote(`batch_${kind}_${this.#relationPrefix}${this.#shared.cte}`)
    this.#shared.cte += 1
    return name
  }

  /**
   * Materialize one relationship source once per parent identity scope.
   * @param plan - Relationship-backed collection plan.
   * @param parentSource - Parent identity relation.
   * @param parentAlias - Parent identity alias.
   * @returns Quoted source CTE identifier.
   */
  #ensureFlatSource(
    plan: CollectionRelationPlan,
    parentSource: SqlFragment | string,
    parentAlias: string,
  ): string {
    const relationshipAlias = plan.relationshipAlias
    if (plan.collection.kind === 'inverse' || relationshipAlias === undefined || plan.ownerId === undefined) {
      throw new Error(`Collection "${plan.collection.name}" has no relationship source`)
    }
    const sourceSql = typeof parentSource === 'string' ? parentSource : parentSource.sql
    const collection = plan.collection
    const { ownerField, persistedTarget } = collection.persistence
    const key = JSON.stringify([sourceSql, persistedTarget, ownerField, plan.predicate])
    const cached = this.#shared.sources.get(key)
    if (cached !== undefined) return cached
    const name = this.#nextBatchCte('source')
    this.#shared.sources.set(key, name)
    this.#batchDefinitions.push(sqlConcat([
      sqlText(`${name} AS MATERIALIZED (`),
      sqlText(`SELECT ${plan.ownerId} AS ${quote('__parent_id')}, ` +
        `${quote(relationshipAlias)}.* `),
      sqlText(`FROM ${quote(persistedTarget)} ${quote(relationshipAlias)} `),
      sqlText(`JOIN ${parentSource} ${quote(parentAlias)} ON TRUE `),
      sqlText(`WHERE ${plan.condition}`),
      plan.predicate === undefined
        ? undefined
        : sqlConcat([' AND (', plan.predicate as SqlFragment, ')']),
      sqlText(')'),
    ], ''))
    this.#markAvailable(name)
    return name
  }

  /**
   * Materialize the selected root rows once for the final projection and every
   * nested collection scope.
   * @returns Quoted shared root-row CTE identifier.
   */
  #ensureRootRows(): string {
    if (this.#rootRows !== undefined) return this.#rootRows
    const name = this.#nextBatchCte('selected_rows')
    this.#rootRows = name
    const config = this.#rootConfig
    this.#batchDefinitions.push(sqlConcat([
      sqlText(`${name} AS MATERIALIZED (`),
      sqlText(`SELECT ${quote(this.root.baseAlias)}.* FROM ` +
        `${this.relation(this.root.definition.name)} ${quote(this.root.baseAlias)} `),
      ...(config?.joins ?? []),
      config?.where ??
        (this.#rootPredicate === undefined
          ? undefined
          : sqlConcat([' WHERE ', this.#rootPredicate], '')),
      sqlText(config?.ordering ?? ''),
      config?.pagination,
      sqlText(')'),
    ]))
    this.#markAvailable(name)
    this.#registerAliasSource(this.root.baseAlias, name)
    return name
  }

  /**
   * Materialize the selected root identities once for all batch plans.
   * @returns Quoted selected-root CTE identifier.
   */
  #ensureBatchRootSelection(): string {
    if (this.#batchRootSelection !== undefined) return this.#batchRootSelection
    if (this.#rootBase !== undefined) {
      const name = this.#nextBatchCte('child_roots')
      this.#batchRootSelection = name
      this.#batchDefinitions.push(sqlConcat([
        sqlText(`${name} AS MATERIALIZED (`),
        sqlText(`SELECT DISTINCT ${quote('id')} FROM ${this.#rootBase})`),
      ], ''))
      this.#markAvailable(name)
      return name
    }
    const rows = this.#ensureRootRows()
    const name = this.#nextBatchCte('selected_roots')
    this.#batchRootSelection = name
    this.#batchDefinitions.push(sqlConcat([
      sqlText(`${name} AS MATERIALIZED (`),
      sqlText(`SELECT ${quote(this.root.baseAlias)}.${quote('id')} AS ${quote('id')} `),
      sqlText(`FROM ${rows} ${quote(this.root.baseAlias)}`),
      sqlText(')'),
    ]))
    this.#markAvailable(name)
    return name
  }

  /**
   * Materialize identities reachable to one reference occurrence from the
   * selected roots. The shared root selection is evaluated once, then this
   * CTE narrows the parent domain before any nested child is projected.
   * @param node - Reference occurrence owning the nested collection.
   * @param roots - Shared selected-root CTE identifier.
   * @returns Quoted parent identity CTE identifier.
   */
  #ensureBatchParentSelection(node: ProjectionNode, roots: string): string {
    const key = node.path.join('.')
    const cached = this.#batchParentSelections.get(key)
    if (cached !== undefined) return cached
    const name = this.#nextBatchCte('parent')
    const selectedRoot = quote('__selected_root')
    const parentId = `${quote(node.context.baseAlias)}.${quote('id')}`
    const identity = node.parentIdentity?.alias === this.root.baseAlias
      ? node.parentIdentity.expression
      : undefined
    const joins = identity === undefined ? node.joins : []
    let parentSource: SqlFragment
    if (identity !== undefined && this.#rootRows !== undefined) {
      parentSource = sqlConcat([
        sqlText(`FROM ${this.#rootRows} ${quote(this.root.baseAlias)} `),
      ])
    } else if (this.#rootBase === undefined) {
      const rootRelation = this.#rootRows ?? this.relation(this.root.definition.name)
      parentSource = sqlConcat([
        sqlText(`FROM ${roots} ${selectedRoot} `),
        sqlText(`JOIN ${rootRelation} ${quote(this.root.baseAlias)} ` +
          `ON ${quote(this.root.baseAlias)}.${quote('id')} = ${selectedRoot}.${quote('id')} `),
        ...joins,
      ], '')
    } else {
      parentSource = sqlConcat([
        sqlText(`FROM ${this.#rootBase as string} ${quote(this.root.baseAlias)} `),
        ...joins,
      ], '')
    }
    this.#batchDefinitions.push(sqlConcat([
      sqlText(`${name} AS MATERIALIZED (`),
      sqlText(`SELECT DISTINCT ${identity ?? parentId} AS ${quote('id')} `),
      parentSource,
      sqlText(')'),
    ], ''))
    this.#markAvailable(name)
    this.#batchParentSelections.set(key, name)
    return name
  }

  /**
   * Register one raw table relation as this projection's query root.
   * @param definition - Synthetic root definition.
   * @param relation - Quoted physical relation.
   */
  registerRawRoot(definition: EntityDefinition, relation: string): void {
    this.#relations.registerRaw(definition, relation)
  }

  /**
   * Ensure the root table is joined for the root occurrence.
   * @returns The root alias.
   */
  ensureRoot(): string {
    return this.#ensureRoot(this.root)
  }

  /**
   * Resolve one authorized entity relation name.
   * @param name - Entity name.
   * @returns Quoted CTE relation name.
   */
  relation(name: string): string {
    return this.#relations.relation(name)
  }

  /**
   * Register the CTE relation backing one SQL alias.
   * @param alias - SQL alias exposed by the relation.
   * @param relation - Quoted CTE name.
   */
  #registerAliasSource(alias: string, relation: string): void {
    this.#shared.aliasSources.set(alias, unquoteIdentifier(relation))
  }

  /**
   * Emit reachable restrictions whose identity sources are now available.
   */
  #flushReachable(): void {
    if (this.#shared.pendingBase.length > 0) {
      const source = this.#shared.aliasSources.get(this.root.baseAlias)
      if (source !== undefined) {
        for (const pending of this.#shared.pendingBase) {
          this.#relations.baseReachable(pending.name, source, pending.column)
        }
        this.#shared.pendingBase.splice(0)
      }
    }
    const definitions = this.#relations.flush()
    if (definitions.length > 0) this.#batchDefinitions.push(...definitions.map(definition => sqlText(definition)))
  }

  /**
   * Mark one emitted CTE as available to reachable identity restrictions.
   * @param relation - Quoted CTE name.
   */
  #markAvailable(relation: string): void {
    this.#relations.markAvailable(unquoteIdentifier(relation))
  }

  /**
   * Emit the planned authorized CTE definitions.
   * @returns Ordered CTE definitions.
   */
  relationDefinitions(): string[] {
    return this.#relations.definitions()
  }

  /**
   * Store the selected-root joins, predicate, ordering and pagination.
   * @param config - Root joins, predicate, ordering and pagination reused by the shared row base.
   * @param config.joins - Root predicate joins absorbed by the shared row base.
   * @param config.ordering - Root ordering SQL.
   * @param config.pagination - Root limit/offset SQL.
   * @param config.where - Root predicate including filters and raw correlation.
   */
  setRootSelection(config: {
    readonly joins: readonly SqlFragment[],
    readonly ordering: string,
    readonly pagination: SqlFragment,
    readonly where: SqlFragment,
  }): void {
    this.#rootConfig = config
  }

  /**
   * Report the shared root rows, when the flat planner materialized them.
   * @returns The selected-root relation, or undefined when it was not materialized.
   */
  rootBasePlan(): string | undefined {
    if (this.#rootRows === undefined || this.#rootConfig === undefined) return undefined
    return this.#rootRows
  }

  /**
   * Emit batched collection CTE definitions.
   * @returns Ordered batch CTE definitions.
   */
  batchDefinitions(): SqlFragment[] {
    return [...this.#batchDefinitions]
  }

  /**
   * Render one root effective scalar field for predicates and ordering.
   * @param field - Effective scalar field.
   * @param bind - Optional predicate value binder for filtered counts.
   * @returns Physical SQL expression.
   */
  expression(field: QueryFieldDefinition, bind?: (value: BoundScalar) => SqlFragment): SqlFragment | string {
    const render = this.#filterRenders.get(field.name)
    if (render) {
      if (!bind) throw new Error(`Collection $matched field "${field.name}" is only valid in a predicate`)
      return render(bind)
    }
    const count = this.#countFields.get(field.name)
    if (count) {
      if (bind !== undefined && count.render !== undefined) return count.render(bind)
      if (count.expression === '') {
        throw new Error(`Collection count field "${field.name}" requires a value binder`)
      }
      return count.expression
    }
    const filtered = this.#filterExpressions.get(field.name)
    if (filtered) return filtered
    const effective = this.root.effective.get(field.name)
    if (!effective) throw new Error(`Unknown field "${this.root.definition.name}.${field.name}"`)
    return this.#expression(this.root, effective, false)
  }

  /**
   * Resolve one predicate path and its SQL expression through canonical metadata.
   * @param context - Occurrence where the predicate path starts.
   * @param name - Full logical predicate path.
   * @param sink - Local SQL join sink for this resolution scope.
   * @returns The SQL expression, scalar field, identity classification, or count metadata.
   * @throws {Error} When canonical path resolution fails or a physical variant cannot compile.
   */
  #resolveFilterPath(
    context: EntityContext,
    name: string,
    sink: FilterJoinScope = this.#outerFilterScope(),
  ): {
    count?: CountScope,
    expression: string,
    field: QueryFieldDefinition,
    identity: boolean,
    render?: (bind: (value: BoundScalar) => SqlFragment) => SqlFragment | string,
  } {
    const resolved = resolvePredicatePath(context.definition, name, {
      definitions: this.#entities,
    })
    if ('kind' in resolved) throw this.#pathError(context, name, resolved)
    const terminal = resolved.terminal
    if (!('kind' in terminal)
      && terminal.type === FieldType.Number
      && (name.endsWith('.$total') || name.endsWith('.$matched'))) {
      return this.#resolveCanonicalCount(context, name, resolved, sink)
    }
    if ('kind' in terminal) {
      throw new Error(`Filter path "${name}" is a collection navigation, not a scalar path`)
    }
    return this.#resolveCanonicalScalar(context, name, resolved, sink)
  }

  /**
   * Translate one canonical path failure into the predicate compiler's error contract.
   * @param context - Occurrence where resolution started.
   * @param name - Full logical predicate path.
   * @param failure - Canonical path failure.
   * @returns The equivalent compiler error.
   */
  #pathError(context: EntityContext, name: string, failure: PathFailure): Error {
    if (failure.kind === 'depth') {
      return new Error(`Reference path "${name}" exceeds the maximum depth of ${MAX_GRAPH_PATH_DEPTH}`)
    }
    if (failure.kind === 'non-reference') {
      return new Error(`Filter path "${name}" traverses non-reference field "${failure.segment}"`)
    }
    if (failure.kind === 'invalid-count') {
      return new Error(`Query count path "${name}" requires a collection or native array field`)
    }
    if (failure.kind === 'ambiguous') {
      return new Error(
        `Descendant field "${context.definition.name}.${name}" has incompatible declarations`,
      )
    }
    return new Error(`Unknown field "${context.definition.name}.${name}"`)
  }

  /**
   * Build SQL occurrences for every canonical physical path variant.
   * @param context - Occurrence where the predicate path starts.
   * @param name - Full logical predicate path.
   * @param resolved - Canonical path resolution.
   * @param sink - Local SQL join sink for this resolution scope.
   * @returns One branch per canonical physical variant.
   * @throws {Error} When a canonical variant cannot be compiled.
   */
  #canonicalBranches(
    context: EntityContext,
    name: string,
    resolved: ResolvedPredicatePath,
    sink: FilterJoinScope,
  ): readonly CanonicalFilterBranch[] {
    if (resolved.variants.length === 0) {
      throw new Error(`Predicate path "${name}" resolved without physical variants`)
    }
    return resolved.variants.map(variant => {
      if (variant.fields.length === 0) {
        throw new Error(`Predicate path "${name}" resolved without a physical terminal`)
      }
      let current = context
      let prefix = ''
      const occurrences = new Map<string, string>([['', context.rootAlias]])
      for (let fieldIndex = 0; fieldIndex < variant.fields.length - 1; fieldIndex += 1) {
        const field = variant.fields[fieldIndex]
        if (!field || 'kind' in field) {
          throw new Error(
            `Predicate path "${name}" contains a collection before its physical terminal`,
          )
        }
        if (field.type !== FieldType.Entity) {
          throw new Error(
            `Predicate path "${name}" traverses non-reference field "${field.name}"`,
          )
        }
        const sourceAlias = this.#ownerAlias(current, field.owner, true, sink)
        const nextPrefix = prefix === '' ? field.name : `${prefix}.${field.name}`
        current = this.#filterTarget(
          field,
          sourceAlias,
          this.#filterJoinKey(current, nextPrefix, field, sourceAlias, resolved.variants.length),
          current.definition,
          sink,
        )
        prefix = nextPrefix
        occurrences.set(prefix, current.rootAlias)
      }
      return { context: current, occurrences, variant }
    })
  }

  /**
   * Build a stable shared-join key for one physical reference occurrence.
   * @param context - Occurrence owning the reference column.
   * @param prefix - Logical reference prefix.
   * @param field - Reference field being traversed.
   * @param sourceAlias - Alias of the table holding the reference column.
   * @param variantCount - Number of canonical physical variants for the path.
   * @returns Stable join-cache key.
   */
  #filterJoinKey(
    context: EntityContext,
    prefix: string,
    field: EffectiveFieldDefinition,
    sourceAlias: string,
    variantCount: number,
  ): string {
    const declared = context.effective.get(field.name)
    const column = 'column' in field ? field.column : ''
    if (variantCount === 1
      && declared?.owner === field.owner
      && declared !== undefined
      && 'column' in declared
      && declared.column === column) {
      return prefix
    }
    return `${prefix}\u0000${field.owner}\u0000${field.name}\u0000${column}\u0000${sourceAlias}`
  }

  /**
   * Render the discriminator guard for one canonical physical variant.
   * @param context - Occurrence where the predicate path starts.
   * @param name - Full logical predicate path.
   * @param branch - Canonical physical branch.
   * @param sink - Local SQL join sink for this resolution scope.
   * @returns SQL guard, or `TRUE` when the variant is unrestricted.
   * @throws {Error} When a restriction has no physical occurrence.
   */
  #canonicalBranchGuard(
    context: EntityContext,
    name: string,
    branch: CanonicalFilterBranch,
    sink: FilterJoinScope,
  ): string {
    const guards = branch.variant.restrictions.map(restriction => {
      const prefixName = restriction.path === 'entity'
        ? ''
        : restriction.path.slice(0, -'.entity'.length)
      const alias = prefixName === ''
        ? this.#ensureRoot(context, sink)
        : branch.occurrences.get(prefixName)
      if (alias === undefined) {
        throw new Error(
          `Predicate path "${name}" restriction "${restriction.path}" has no physical occurrence`,
        )
      }
      return `${alias}.${quote('entity')} IN (` +
        `${restriction.entityTypes.map(quoteLiteral).join(', ')})`
    })
    return guards.length === 0 ? 'TRUE' : guards.join(' AND ')
  }

  /**
   * Render one canonical scalar or reference-identity predicate path.
   * @param context - Occurrence where the predicate path starts.
   * @param name - Full logical predicate path.
   * @param resolved - Canonical path resolution.
   * @param sink - Local SQL join sink for this resolution scope.
   * @returns The SQL expression and field metadata.
   * @throws {Error} When physical variants disagree about identity.
   */
  #resolveCanonicalScalar(
    context: EntityContext,
    name: string,
    resolved: ResolvedPredicatePath,
    sink: FilterJoinScope,
  ): {
    expression: string,
    field: QueryFieldDefinition,
    identity: boolean,
  } {
    const branches = this.#canonicalBranches(context, name, resolved, sink).map(branch => {
      const terminal = branch.variant.fields.at(-1)
      if (!terminal || 'kind' in terminal) {
        throw new Error(`Predicate path "${name}" has no scalar physical terminal`)
      }
      const previous = branch.variant.fields.at(-2)
      const referenceTerminal = terminal.type === FieldType.Entity
      const identity = referenceTerminal
        || (terminal.name === 'id'
          && previous !== undefined
          && !('kind' in previous)
          && previous.type === FieldType.Entity)
      this.#registerField(branch.context.definition, terminal)
      const expression = referenceTerminal
        ? `${this.#ownerAlias(branch.context, terminal.owner, true, sink)}.${quote(terminal.column)}`
        : this.#expression(branch.context, terminal, true, false, sink)
      return {
        expression,
        guard: this.#canonicalBranchGuard(context, name, branch, sink),
        identity,
        previous,
        terminal,
      }
    })
    const first = branches[0]
    if (!first) throw new Error(`Predicate path "${name}" has no compilable physical variant`)
    if (branches.some(branch => branch.identity !== first.identity)) {
      throw new Error(`Predicate path "${name}" has incompatible descendant declarations`)
    }
    let field = resolved.terminal as QueryFieldDefinition
    if (first.identity) {
      const reference = first.terminal.type === FieldType.Entity
        ? first.terminal
        : first.previous
      if (reference !== undefined && !('kind' in reference) && reference.type === FieldType.Entity) {
        const target = reference.target === 'Entity'
          ? identityDefinition()
          : this.#entities.entity(reference.target)
        if (target?.idFormat !== undefined) {
          field = { ...field, format: target.idFormat } as unknown as QueryFieldDefinition
        }
      }
    }
    if (branches.length === 1 && first.guard === 'TRUE') {
      return { expression: first.expression, field, identity: first.identity }
    }
    const cases = branches.map(branch => (
      `WHEN ${branch.guard} THEN ${branch.expression}`
    )).join(' ')
    return {
      expression: `CASE ${cases} ELSE NULL END`,
      field,
      identity: first.identity,
    }
  }

  /**
   * Resolve one canonical count path into bind-aware count metadata.
   * @param context - Occurrence where the count path starts.
   * @param name - Full logical count path.
   * @param resolved - Canonical path resolution.
   * @param sink - Local SQL join sink for this resolution scope.
   * @returns Count forms or a filtered `$matched` renderer.
   * @throws {Error} When the terminal is not a collection or native array.
   */
  #resolveCanonicalCount(
    context: EntityContext,
    name: string,
    resolved: ResolvedPredicatePath,
    sink: FilterJoinScope,
  ): {
    count?: CountScope,
    expression: string,
    field: QueryFieldDefinition,
    identity: boolean,
    render?: (bind: (value: BoundScalar) => SqlFragment) => SqlFragment | string,
  } {
    const segments = splitFieldPath(name)
    const ownerSegment = segments[segments.length - 2]
    if (ownerSegment === undefined) throw new Error(`Invalid count path "${name}"`)
    const directives = parseCollectionDirectives(ownerSegment)
    if (directives.limit !== undefined
      || directives.offset !== undefined
      || directives.orderBy !== undefined) {
      const suffix = name.endsWith('.$matched') ? '$matched' : '$total'
      throw new Error(
        `Collection ${suffix} does not accept limit, offset, or orderBy directives`,
      )
    }
    const filter = name.endsWith('.$matched') ? directives.filter : undefined
    const branches = this.#canonicalBranches(context, name, resolved, sink)
    const parts = branches.map((branch, index) => {
      const terminal = branch.variant.fields.at(-1)
      if (!terminal) {
        throw new Error(`Predicate path "${name}" has no count terminal`)
      }
      const guard = this.#canonicalBranchGuard(context, name, branch, sink)
      if ('kind' in terminal) {
        const key = `${name}\u0000${index}`
        const plan = this.#collectionPlan(terminal, branch.context.baseAlias, key)
        if (filter !== undefined) {
          return {
            count: undefined,
            guard,
            render: this.#collectionMatchedRenderer(plan, filter),
          }
        }
        const count = this.#collectionCountExpression(plan, key)
        const fragmentRender = (_bind: (value: BoundScalar) => SqlFragment): SqlFragment => {
          void _bind
          return sqlFragment`(${count.fragment as SqlFragment})`
        }
        const render = count.render ?? (count.fragment === undefined ? undefined : fragmentRender)
        return { count, expression: count.expression, guard, render }
      }
      if (terminal.type !== FieldType.Array) {
        throw new Error(`Query count path "${name}" requires a collection or native array field`)
      }
      const expression = `COALESCE(cardinality(${this.#expression(branch.context, terminal, true, false, sink)}), 0)`
      return {
        count: {
          empty: `${expression} = 0`,
          exists: `${expression} > 0`,
          expression,
        },
        expression,
        guard,
      }
    })
    const field: QueryFieldDefinition = { name, type: FieldType.Number }
    if (parts.length === 1 && parts[0]?.guard === 'TRUE') {
      const part = parts[0]
      if (filter !== undefined && part.render !== undefined) {
        return { expression: '', field, identity: false, render: part.render }
      }
      if (part.count !== undefined) {
        return { count: part.count, expression: '', field, identity: false }
      }
      const expression = part.expression as string
      return {
        count: {
          empty: `COALESCE((${expression}), 0) = 0`,
          exists: `COALESCE((${expression}), 0) > 0`,
          expression,
        },
        expression: '',
        field,
        identity: false,
      }
    }
    const render = (bind: (value: BoundScalar) => SqlFragment): SqlFragment => (
      sqlFragment`CASE ${sqlConcat(parts.map(part => {
        const value = part.render === undefined ? sqlText(part.expression as string) : part.render(bind)
        return sqlFragment`WHEN ${sqlText(part.guard)} THEN (${value})`
      }), ' ')} ELSE 0 END`
    )
    if (filter !== undefined) {
      return { expression: '', field, identity: false, render }
    }
    if (parts.some(part => part.render !== undefined)) {
      return {
        count: {
          empty: bind => sqlFragment`COALESCE((${render(bind)}), 0) = 0`,
          exists: bind => sqlFragment`COALESCE((${render(bind)}), 0) > 0`,
          expression: '',
          render,
        },
        expression: '',
        field,
        identity: false,
      }
    }
    const expression = render(() => sqlText('')).sql
    return {
      count: {
        empty: `COALESCE((${expression}), 0) = 0`,
        exists: `COALESCE((${expression}), 0) > 0`,
        expression,
      },
      expression: '',
      field,
      identity: false,
    }
  }

  /**
   * Build or reuse one collection relation plan.
   * @param collection - Collection navigation.
   * @param parentAlias - Alias of the occurrence owning the collection.
   * @param key - Stable logical collection path.
   * @returns The reusable relation plan.
   */
  #collectionPlan(
    collection: DerivedCollectionDefinition,
    parentAlias: string,
    key: string,
  ): CollectionRelationPlan {
    const planKey = `${key}\u0000${parentAlias}`
    const cached = this.#collectionPlans.get(planKey)
    if (cached) return cached
    const { persistence } = collection
    const target = collectionTarget(collection, value => this.#entities.entity(value))
    const targetName = persistence.kind === 'record' ? undefined : target.name
    const targetAlias = targetName !== undefined && targetName !== 'Entity'
      ? this.#nextAlias('ct')
      : undefined
    const rootAlias = targetName === undefined ? undefined : this.#nextAlias('cr')
    const relationshipAlias = persistence.kind === 'reference' ? undefined : this.#nextAlias('cj')
    const relationName = targetName === undefined ? undefined : this.#relations.relationName(targetName)
    if (targetName !== undefined) {
      this.#relations.registerAlias(targetName, 'id')
      if (collection.kind === 'inverse') this.#relations.registerAlias(targetName, collection.reference.column)
    }
    const sql = collectionSqlRelation(
      this.#entities,
      collection,
      `"${parentAlias}".${quote('id')}`,
      {
        authorized: true,
        relationship: relationshipAlias ?? '',
        root: rootAlias ?? '',
        target: targetAlias ?? '',
        ...(relationName === undefined ? {} : {
          [targetName === 'Entity' ? 'rootRelation' : 'targetRelation']: relationName,
        }),
      },
    )
    const plan = { ...sql, collection, parentAlias, target }
    this.#collectionPlans.set(planKey, plan)
    return plan
  }

  /**
   * Correlate one child query to a collection relation plan.
   * @param plan - Collection relation plan.
   * @param alias - Child target alias.
   * @returns Correlated existence condition.
   */
  #collectionCorrelation(plan: CollectionRelationPlan, alias: string): SqlFragment {
    const predicate = plan.predicate === undefined
      ? undefined
      : sqlConcat([' AND (', plan.predicate as SqlFragment, ')'])
    const rootAlias = plan.rootAlias
    if (rootAlias === undefined) {
      throw new Error(`Entity collection "${plan.collection.name}" has no identity root`)
    }
    return sqlConcat([
      'EXISTS (SELECT 1 FROM ', plan.relation, ' WHERE ', plan.condition, predicate,
      ' AND ', `${quote(rootAlias)}.${quote('id')} = ${quote(alias)}.${quote('id')}`, ')',
    ])
  }

  /**
   * Correlate one child query to qualifying source edges for a member filter.
   *
   * The filter is compiled against the collection relation joined to its
   * target, so target and relationship predicates must match the same edge.
   * @param plan - Collection relation plan.
   * @param key - Stable logical collection path.
   * @param filter - Collection member predicate.
   * @param alias - Child target alias.
   * @returns Correlated existence condition with the filter and bound values.
   */
  #filteredCollectionCorrelation(
    plan: CollectionRelationPlan,
    key: string,
    filter: string,
    alias: string,
  ): SqlFragment {
    const scope = this.#scopeForCollection(plan, key)
    const filterFragment = this.#collectionFilterPredicate(plan, filter, scope)
    const identity = scope.expression(scope.field('id'))
    return sqlConcat([
      'EXISTS (SELECT 1 FROM ', scope.relation, ' WHERE ', scope.condition,
      scope.predicate === undefined ? undefined : sqlConcat([' AND (', scope.predicate, ')']),
      filterFragment === undefined ? undefined : sqlConcat([' AND (', filterFragment, ')']),
      ' AND ', identity, ' = ', `${quote(alias)}.${quote('id')}`, ')',
    ])
  }

  /**
   * Lower one member filter against the aliases of the current collection scope.
   * @param plan - Collection relation plan.
   * @param filter - Collection member predicate.
   * @param scope - Physical aliases and field resolvers.
   * @returns Filter SQL fragment, or undefined when the filter is empty.
   */
  #collectionFilterPredicate(
    plan: CollectionRelationPlan,
    filter: string,
    scope: CollectionScope,
  ): SqlFragment | undefined {
    const normalized = QueryNormalizer.normalize(
      plan.target,
      filter,
      scope.field,
      scope.collection,
      scope.array,
    ) ?? undefined
    const relationship = plan.collection.kind === 'inverse' ? undefined : plan.collection.relationship
    const relationshipPrefix = relationship === undefined
      ? undefined
      : `${lowerFirst(relationship.name)}.`
    let lowered: Filter | undefined
    if (normalized !== undefined) {
      lowered = PredicateEligibility.lowerMember(
        this.#entities,
        plan.target,
        normalized,
        relationshipPrefix,
        relationship?.fields.map(field => field.name),
      )
    }
    if (lowered === undefined) return undefined
    const predicate = SQL.whereFilter(this.#entities, plan.target.name, lowered, scope)
    return predicate.sql === '' ? undefined : predicate as SqlFragment
  }

  /**
   * @param plan - Collection occurrence.
   * @param key - Physical collection path.
   * @param filter - Optional member filter.
   * @returns Only the authorized identities needed for counts and existence checks.
   */
  #collectionCountMember(plan: CollectionRelationPlan, key: string, filter?: string): CollectionMemberQuery {
    const spec: ProjectedCollectionSpec = {
      collection: plan.collection,
      depth: 0,
      directivesSeen: true,
      edgeFields: new Set(),
      fields: new Set(),
      filters: new Set(),
    }
    const adapter = plan.collection.persistence.kind === 'record'
      ? this.#recordMember(plan, spec, true)
      : this.#entityMember(plan, spec, key, true)
    return adapter.compile(filter)
  }

  /**
   * Render the authorized count of collection members matching one filter.
   * @param plan - Collection relation plan.
   * @param filter - Collection member predicate.
   * @returns Renderer that binds filter values into the outer predicate.
   */
  #collectionMatchedRenderer(
    plan: CollectionRelationPlan,
    filter: string,
  ): (bind: (value: BoundScalar) => SqlFragment) => SqlFragment {
    const member = this.#collectionCountMember(plan, plan.collection.name, filter)
    const count = collectionIdentityCount(member)
    return _bind => {
      void _bind
      return sqlFragment`(${count})`
    }
  }

  /**
   * Build the predicate scope for one relationship-record collection.
   * @param plan - Record collection relation plan.
   * @returns A query scope resolving record endpoint and property fields.
   */
  #recordScope(plan: CollectionRelationPlan): QueryScope {
    const definition = plan.target
    const relationship = plan.collection.kind === 'inverse' ? undefined : plan.collection.relationship
    const alias = plan.relationshipAlias
    if (relationship === undefined || alias === undefined) {
      throw new Error(`Record collection "${plan.collection.name}" has no relationship source`)
    }
    const endpoints = new Map(relationship.between.map(endpoint => [endpoint.field, endpoint]))
    const fields = new Map<string, QueryFieldDefinition>(
      definition.effectiveFields.map(field => [field.name, field as QueryFieldDefinition]),
    )
    return {
      definition,
      expression: field => {
        const endpoint = endpoints.get(field.name)
        return `${quote(alias)}.${quote(
          endpoint === undefined ? field.name : `${endpoint.field}.id`,
        )}`
      },
      field: name => {
        const endpoint = endpoints.get(name)
        if (endpoint !== undefined) return { name, type: FieldType.ID }
        const field = fields.get(name)
        if (!field) throw new Error(`Unknown collection record field "${name}"`)
        return field
      },
    }
  }

  /**
   * Lower one record-collection member predicate.
   * @param plan - Record collection relation plan.
   * @param filter - Collection member predicate, when present.
   * @returns The normalized SQL predicate.
   */
  #recordPredicate(plan: CollectionRelationPlan, filter?: string): ReturnType<typeof SQL.where> {
    if (filter === undefined) return { predicate: '', sql: '', values: [] }
    const scope = this.#recordScope(plan)
    const normalized = QueryNormalizer.normalize(
      plan.target,
      filter,
      scope.field,
      scope.collection,
      scope.array,
    ) ?? undefined
    return normalized === undefined
      ? { predicate: '', sql: '', values: [] }
      : SQL.whereFilter(this.#entities, plan.target.name, normalized, scope)
  }

  /**
   * Build the correlated scope used by one collection comparison.
   * @param name - Root collection navigation name.
   * @returns Collection scope, or undefined when the name is not a collection.
   */
  collectionScope(name: string): CollectionScope | undefined {
    const cached = this.#collectionScopes.get(name)
    if (cached) return cached
    const canonical = this.#canonicalCollectionScope(this.root, name, this.#outerFilterScope())
    if (canonical) this.#collectionScopes.set(name, canonical)
    return canonical
  }

  /**
   * Build collection scopes from canonical variants at any occurrence.
   * @param context - Occurrence where the collection path starts.
   * @param name - Logical collection path.
   * @param sink - Local join sink for reference traversal.
   * @returns Variant-aware scope, or undefined when the path is not a collection.
   * @throws {Error} When a canonical variant cannot be compiled as a collection.
   */
  #canonicalCollectionScope(
    context: EntityContext,
    name: string,
    sink: FilterJoinScope,
  ): CollectionScope | undefined {
    const resolved = resolvePredicatePath(context.definition, name, {
      definitions: this.#entities,
    })
    if ('kind' in resolved || !('kind' in resolved.terminal)) return undefined
    const scopes = this.#canonicalBranches(context, name, resolved, sink).map((branch, index) => {
      const terminal = branch.variant.fields.at(-1)
      if (!terminal || !('kind' in terminal)) {
        throw new Error(`Predicate path "${name}" resolved without a collection terminal`)
      }
      return {
        guard: this.#canonicalBranchGuard(context, name, branch, sink),
        scope: this.#scopeForCollection(
          { collection: terminal, parentAlias: branch.context.baseAlias },
          `${name}\u0000${index}`,
        ),
      }
    })
    const [first] = scopes
    if (!first) {
      throw new Error(`Predicate path "${name}" resolved without compilable collection variants`)
    }
    return { ...first.scope, variants: scopes }
  }

  /**
   * Build the correlated scope used by one resolved collection.
   * @param resolved - Resolved collection and its owning occurrence.
   * @param resolved.collection - Collection navigation.
   * @param resolved.parentAlias - Alias of the occurrence owning the collection.
   * @param name - Stable logical collection path.
   * @returns The collection scope.
   */
  #scopeForCollection(
    resolved: { collection: DerivedCollectionDefinition, parentAlias: string },
    name: string,
  ): CollectionScope {
    const plan = this.#collectionPlan(resolved.collection, resolved.parentAlias, name)
    const relationship = plan.collection.kind === 'inverse' ? undefined : plan.collection.relationship
    const relationshipAlias = plan.relationshipAlias
    const condition = plan.condition
    if (plan.collection.persistence.kind === 'record') {
      const recordScope = this.#recordScope(plan)
      const endpoints = new Set(collectionIdentity(plan.collection))
      return {
        array: nested => {
          const field = recordScope.field(nested)
          if (field.type !== FieldType.Array) return undefined
          return {
            expression: recordScope.expression(field),
            field,
            member: arrayItemField(field),
          }
        },
        collection: () => undefined,
        condition,
        definition: plan.target,
        expression: field => recordScope.expression(field),
        field: fieldName => recordScope.field(fieldName),
        filterKind: path => (endpoints.has(path) ? 'identity' : undefined),
        predicate: plan.predicate as SqlFragment,
        relation: plan.relation,
      }
    }
    const rootAlias = plan.rootAlias
    if (rootAlias === undefined) {
      throw new Error(`Entity collection "${plan.collection.name}" has no identity root`)
    }
    const context: EntityContext = plan.targetAlias === undefined
      ? rootContext(this.#entities, rootAlias)
      : targetContext(this.#entities, plan.target, plan.targetAlias, rootAlias)
    const counts = new Map<string, CountScope>()
    const expressions = new Map<string, string>()
    const identities = new Set<string>()
    const renders = new Map<string, (bind: (value: BoundScalar) => SqlFragment) => SqlFragment | string>()
    const resolvedFields = new Map<string, QueryFieldDefinition>()
    const joins: SqlFragment[] = []
    const sink: FilterJoinScope = {
      alias: prefix => this.#nextAlias(prefix),
      cache: new Map(),
      join: sql => joins.push(typeof sql === 'string' ? sqlText(sql) : sql),
    }
    const resolve = (path: string): QueryFieldDefinition => {
      const normalized = path === '@' ? 'id' : path.startsWith('@.') ? path.slice(2) : path
      const cachedField = resolvedFields.get(normalized)
      if (cachedField) return cachedField
      path = normalized
      if (relationshipAlias !== undefined && relationship) {
        const prefix = `${lowerFirst(relationship.name)}.`
        if (path.startsWith(prefix)) {
          const fieldName = path.slice(prefix.length)
          const endpoint = relationship.between.find(candidate => candidate.field === fieldName)
          if (endpoint !== undefined) {
            const field: QueryFieldDefinition = { name: path, type: FieldType.ID }
            resolvedFields.set(path, field)
            expressions.set(path, `"${relationshipAlias}".${quote(`${endpoint.field}.id`)}`)
            identities.add(path)
            return field
          }
          const property = relationship.fields.find(candidate => candidate.name === fieldName)
          if (!property) {
            throw new Error(`Unknown relationship field "${relationship.name}.${fieldName}"`)
          }
          if (property.type === FieldType.Array || property.type === FieldType.JSON) {
            throw new Error(
              `Relationship field "${relationship.name}.${fieldName}" is not a scalar property`,
            )
          }
          const field: QueryFieldDefinition = { ...property, name: path }
          resolvedFields.set(path, field)
          expressions.set(path, `"${relationshipAlias}".${quote(property.name)}`)
          return field
        }
        if (!path.includes('.')) {
          const property = relationship.fields.find(candidate => candidate.name === path)
          if (property !== undefined) {
            if (context.effective.has(path)) {
              throw new Error(
                `Ambiguous collection field "${path}": target and relationship both declare it`,
              )
            }
            if (property.type === FieldType.Array || property.type === FieldType.JSON) {
              throw new Error(`Relationship field "${relationship.name}.${path}" is not a scalar property`)
            }
            const field: QueryFieldDefinition = { ...property, name: path }
            resolvedFields.set(path, field)
            expressions.set(path, `"${relationshipAlias}".${quote(path)}`)
            return field
          }
        }
      }
      const segments = path.split('.')
      if (segments.some(segment => segment.length === 0)) throw new Error(`Invalid filter path "${path}"`)
      const result = this.#resolveFilterPath(context, path, sink)
      resolvedFields.set(path, result.field)
      expressions.set(path, result.expression)
      if (result.count) counts.set(path, result.count)
      if (result.render) renders.set(path, result.render)
      if (result.identity) identities.add(path)
      return result.field
    }
    const scope: CollectionScope = {
      array: nested => this.#arrayScopeFor(context, nested, sink),
      collection: nested => this.#canonicalCollectionScope(context, nested, sink),
      condition,
      definition: plan.target,
      expression: (field, bind) => {
        const render = renders.get(field.name)
        if (render) {
          if (!bind) throw new Error(`Collection count field "${field.name}" requires a value binder`)
          return render(bind)
        }
        const count = counts.get(field.name)
        if (count) {
          if (bind && count.render) return count.render(bind)
          if (count.expression === '') {
            throw new Error(`Collection count field "${field.name}" requires a value binder`)
          }
          return count.expression
        }
        const expression = expressions.get(field.name)
        if (!expression) throw new Error(`Unresolved collection field "${field.name}"`)
        return expression
      },
      field: resolve,
      filterCount: path => counts.get(path),
      filterKind: path => (identities.has(path) ? 'identity' : undefined),
      ...(plan.ownerId === undefined ? {} : {
        parentId: `${quote(resolved.parentAlias)}.${quote('id')}`,
        selectParents: (member, predicate) => sqlConcat([
          sqlText(`SELECT DISTINCT ${plan.ownerId} FROM ` +
            `${sqlConcat([plan.relation, ...joins]).sql} WHERE TRUE`),
          predicate,
          sqlText(' AND ('),
          member,
          sqlText(')'),
        ]),
      }),
      predicate: plan.predicate as SqlFragment,
      get relation() { return sqlConcat([plan.relation, ...joins]).sql },
    }
    return scope
  }

  /**
   * Build count SQL metadata for one collection plan.
   * @param plan - Reusable collection relation plan.
   * @param key - Stable physical count path.
   * @returns Count expression and canonical existence forms.
   */
  #collectionCountExpression(plan: CollectionRelationPlan, key: string): CountScope {
    const cacheKey = `${key}\u0000${plan.parentAlias}`
    const cached = this.#countScopes.get(cacheKey)
    if (cached) return cached
    const member = this.#collectionCountMember(plan, key)
    const count = collectionIdentityCount(member)
    const exists = sqlConcat(['EXISTS (SELECT 1 FROM (', member, ') AS "__member")'])
    const empty = sqlConcat(['NOT EXISTS (SELECT 1 FROM (', member, ') AS "__member")'])
    const scope: CountScope = {
      empty: _bind => {
        void _bind
        return empty
      },
      exists: _bind => {
        void _bind
        return exists
      },
      expression: count.values.length === 0 ? `(${count.sql})` : '',
      fragment: count,
      render: _bind => {
        void _bind
        return sqlFragment`(${count})`
      },
    }
    this.#countScopes.set(cacheKey, scope)
    return scope
  }

  /**
   * Build the scoped native-array relation used by one member predicate.
   * @param name - Logical array field or dotted reference path.
   * @returns Array scope, or undefined when the name is not an array.
   */
  arrayScope(name: string): ArrayScope | undefined {
    return this.#arrayScopeFor(this.root, name, this.#outerFilterScope())
  }

  /**
   * Build one native-array member scope relative to an occurrence.
   * @param context - Occurrence where the path starts.
   * @param name - Logical array field or dotted reference path.
   * @param sink - Local join sink for reference traversal.
   * @returns Array scope, or undefined when the name is not an array.
   */
  #arrayScopeFor(
    context: EntityContext,
    name: string,
    sink: FilterJoinScope,
  ): ArrayScope | undefined {
    if (context.collections.has(name)) return undefined
    try {
      const segments = name.split('.')
      if (segments.some(segment => segment.length === 0)) return undefined
      const result = this.#resolveFilterPath(context, name, sink)
      if (result.field.type !== FieldType.Array) return undefined
      return {
        expression: result.expression,
        field: result.field,
        member: arrayItemField(result.field),
      }
    } catch {
      return undefined
    }
  }

  /**
   * Resolve one filter count path.
   * @param name - Logical count path.
   * @returns Count expression forms, or undefined for ordinary fields.
   */
  filterCount(name: string): CountScope | undefined {
    return this.#countFields.get(name)
  }

  /**
   * Resolve a root scalar or collection count path for ordering.
   * @param name - Root field or count path.
   * @returns The scalar field.
   */
  orderField(name: string): QueryFieldDefinition {
    if (name.endsWith('.$total')) return this.filterField(name)
    const field = this.root.effective.get(name)
    if (!field) throw new Error(`Unknown field "${this.root.definition.name}.${name}"`)
    if (field.type === FieldType.Entity) {
      throw new Error(
        `Query field "${this.root.definition.name}.${name}" is an entity reference; ` +
        'references cannot be used in predicates or ordering',
      )
    }
    return field
  }

  /**
   * Resolve one filter path, adding required reference joins.
   * @param name - Logical root field or dotted singular-reference path.
   * @returns The effective scalar or identity field.
   */
  filterField(name: string): QueryFieldDefinition {
    const cached = this.#filterFields.get(name)
    if (cached) return cached
    const segments = splitFieldPath(name)
    if (segments.some(segment => segment.length === 0)) {
      throw new Error(`Invalid filter path "${name}"`)
    }
    const resolved = this.#resolveFilterPath(this.root, name)
    if (resolved.render) this.#filterRenders.set(name, resolved.render)
    else if (resolved.count) this.#countFields.set(name, resolved.count)
    else this.#filterExpressions.set(name, resolved.expression)
    this.#filterFields.set(name, resolved.field)
    if (resolved.identity) this.#filterIdentities.add(name)
    return resolved.field
  }

  /**
   * Resolve whether a filter path is a reference identity.
   * @param name - Logical filter path.
   * @returns `identity` for reference endpoints, otherwise undefined.
   */
  filterKind(name: string): 'identity' | undefined {
    return this.#filterIdentities.has(name) ? 'identity' : undefined
  }

  /**
   * Add one projection path below an occurrence.
   * @param node - Current occurrence.
   * @param segments - Remaining path segments.
   * @param traversal - Reciprocal association state from the previous step.
   * @param depth - Number of reference hops already traversed.
   */
  #addPath(
    node: ProjectionNode,
    segments: readonly string[],
    traversal: TraversalState | undefined,
    depth: number,
  ): void {
    const rawName = segments[0]
    if (rawName === undefined) throw new Error('Query field path cannot be empty')
    const directives = parseCollectionDirectives(rawName)
    const name = directives.name
    const rest = segments.slice(1)
    const path = [
      ...node.path,
      name,
      ...rest.map(segment => parseCollectionDirectives(segment).name),
    ].join('.')
    const hasDirectives = directives.filter !== undefined || directives.limit !== undefined
      || directives.offset !== undefined || directives.orderBy !== undefined
    if (hasDirectives && rest.length > 0) {
      throw new Error(`Collection directives must end the path "${rawName}"; use separate child paths`)
    }
    if (rest.length === 1 && rest[0] === '$total') {
      const collection = node.context.collections.get(name)
      if (collection) {
        if (depth >= MAX_GRAPH_PATH_DEPTH) {
          throw new Error(`Reference path "${path}" exceeds the maximum depth of ${MAX_GRAPH_PATH_DEPTH}`)
        }
        const key = collectionKey(node.path, collection.name)
        const plan = this.#collectionPlan(collection, node.context.baseAlias, key)
        const count = this.#collectionCountExpression(plan, `${path}\u0000${node.context.baseAlias}`)
        if (count.fragment === undefined) {
          this.#addComputedScalar(node, `${name}.$total`, count.expression)
        } else {
          this.#addComputedFragment(node, `${name}.$total`, count.fragment)
        }
        return
      }
      const field = node.context.effective.get(name)
      if (field?.type === FieldType.Array) {
        const expression = this.#expression(node.context, field, false)
        this.#addComputedScalar(node, `${name}.$total`, `COALESCE(cardinality(${expression}), 0)`)
        return
      }
      throw new Error(`Query count path "${path}" requires a collection or native array field`)
    }
    const singular = node.context.singularNavigations.get(name)
    if (singular) {
      if (traversal?.direction === 'forward' && traversal.association === singular.association) {
        throw new Error(`Reciprocal reference backtracking "${path}"`)
      }
      if (depth >= MAX_GRAPH_PATH_DEPTH) {
        throw new Error(`Reference path "${path}" exceeds the maximum depth of ${MAX_GRAPH_PATH_DEPTH}`)
      }
      let reference = node.referenceNames.get(name)
      if (!reference) {
        reference = {
          associations: [singular.association],
          name,
          nodes: [this.#inverseTarget(node, singular, [...node.path, name])],
        }
        node.referenceNames.set(name, reference)
        node.references.push(reference)
      }
      if (rest.length > 0) {
        for (const child of reference.nodes) {
          this.#addPath(child, rest, {
            association: singular.association,
            direction: 'inverse',
          }, depth + 1)
        }
      }
      return
    }
    const collection = node.context.collections.get(name)
    if (collection) {
      if (depth >= MAX_GRAPH_PATH_DEPTH) {
        throw new Error(`Reference path "${path}" exceeds the maximum depth of ${MAX_GRAPH_PATH_DEPTH}`)
      }
      if (rest.length > 0
        && collection.kind === 'inverse'
        && rest[0] === collection.association.forward.name) {
        throw new Error(`Reciprocal reference backtracking "${path}"`)
      }
      const key = collectionKey(node.path, collection.name)
      let spec = node.projectedSpecs.get(collection.name)
      if (spec === undefined) {
        spec = {
          collection,
          depth: depth + 1,
          directivesSeen: false,
          edgeFields: new Set(),
          fields: new Set(),
          filters: new Set(),
        }
        node.projectedSpecs.set(collection.name, spec)
      }
      if (hasDirectives) {
        if (spec.directivesSeen) {
          throw new Error(`Collection "${key}" receives more than one directive path`)
        }
        spec.directivesSeen = true
        if (directives.filter !== undefined) spec.filters.add(directives.filter)
        if (directives.limit !== undefined) spec.limit = directives.limit
        if (directives.offset !== undefined) spec.offset = directives.offset
        if (directives.orderBy !== undefined) spec.orderBy = directives.orderBy
      }
      if (rest.length === 0) return
      if (collection.kind === 'relationship' || collection.kind === 'explicit') {
        const edge = relationshipProperty(this.#entities, collection, rest[0], path)
        if (edge !== undefined) {
          if (rest.length > 1) {
            throw new Error(`Cannot traverse relationship property "${path}"`)
          }
          if (edge.type === FieldType.Array || edge.type === FieldType.JSON) {
            throw new Error(`Relationship property "${path}" is not a scalar field`)
          }
          spec.edgeFields.add(edge.name)
          return
        }
      }
      spec.fields.add(rest.join('.'))
      return
    }
    if (hasDirectives) {
      throw new Error(`Collection directive "${rawName}" is not a collection navigation`)
    }

    const effective = node.context.effective.get(name)

    if (effective) {
      if (effective.type === FieldType.Entity) {
        const association = this.#entities.association(effective.owner, effective.name)
        if (traversal?.direction === 'inverse' && traversal.association === association) {
          throw new Error(`Reciprocal reference backtracking "${path}"`)
        }
        if (depth >= MAX_GRAPH_PATH_DEPTH) {
          throw new Error(`Reference path "${path}" exceeds the maximum depth of ${MAX_GRAPH_PATH_DEPTH}`)
        }
        let reference = node.referenceNames.get(name)
        if (!reference) {
          reference = { associations: [association], name, nodes: [this.#reference(node, effective)] }
          node.referenceNames.set(name, reference)
          node.references.push(reference)
        }
        if (rest.length > 0) {
          for (const [index, child] of reference.nodes.entries()) {
            const referenceAssociation = reference.associations[index]
            this.#addPath(
              child,
              rest,
              referenceAssociation
                ? { association: referenceAssociation, direction: 'forward' }
                : undefined,
              depth + 1,
            )
          }
        }
        return
      }
      if (rest.length > 0) {
        throw new Error(`Cannot traverse scalar field "${node.context.definition.name}.${segments.join('.')}"`)
      }
      this.#addScalar(node, name)
      return
    }

    const descendant = node.context.descendants.get(name)
    if (descendant) {
      if (descendant.contracts.size > 1) {
        throw new Error(
          `Descendant field "${node.context.definition.name}.${name}" has incompatible declarations`,
        )
      }
      if (descendant.type === FieldType.Entity) {
        if (depth >= MAX_GRAPH_PATH_DEPTH) {
          throw new Error(`Reference path "${path}" exceeds the maximum depth of ${MAX_GRAPH_PATH_DEPTH}`)
        }
        let reference = node.referenceNames.get(name)
        if (!reference) {
          const selected = descendant.variants
            .map(variant => ({
              association: this.#entities.association(variant.field.owner, variant.field.name),
              variant,
            }))
            .filter(({ association }) => !(
              traversal?.direction === 'inverse' && association === traversal.association
            ))
          if (selected.length === 0) {
            throw new Error(`Reciprocal reference backtracking "${path}"`)
          }
          const nodes = selected.map(({ variant }, index) => {
            const sourceAlias = this.#ownerAlias(node.context, variant.owner, true)
            return this.#target(
              variant.field,
              [...node.path, `${name}__v${index}`],
              sourceAlias,
              node.context.definition,
            )
          })
          reference = {
            associations: selected.map(({ association }) => association),
            name,
            nodes,
          }
          node.referenceNames.set(name, reference)
          node.references.push(reference)
        }
        if (rest.length > 0) {
          for (const [index, child] of reference.nodes.entries()) {
            const referenceAssociation = reference.associations[index]
            this.#addPath(
              child,
              rest,
              referenceAssociation
                ? { association: referenceAssociation, direction: 'forward' }
                : undefined,
              depth + 1,
            )
          }
        }
        return
      }
      if (rest.length > 0) {
        throw new Error(`Cannot traverse scalar field "${node.context.definition.name}.${segments.join('.')}"`)
      }
      this.#addDescendantScalar(node, descendant)
      return
    }

    throw new Error(`Unknown field "${node.context.definition.name}.${segments.join('.')}"`)
  }

  /**
   * Create one singular-reference projection node.
   * @param source - Source occurrence containing the reference column.
   * @param field - Effective reference field.
   * @returns The child projection node.
   */
  #reference(source: ProjectionNode, field: EffectiveFieldDefinition): ProjectionNode {
    if (field.type !== FieldType.Entity) throw new Error(`Field "${field.name}" is not a reference`)
    const sourceAlias = this.#ownerAlias(source.context, field.owner, false)
    return this.#target(field, [...source.path, field.name], sourceAlias, source.context.definition)
  }

  /**
   * Join one singular inverse target and create its projection node.
   * @param source - Source occurrence exposing the inverse navigation.
   * @param navigation - Derived singular inverse navigation.
   * @param path - Internal projection path for target aliases.
   * @returns The target projection node.
   */
  #inverseTarget(
    source: ProjectionNode,
    navigation: DerivedSingularDefinition,
    path: readonly string[],
  ): ProjectionNode {
    this.#relations.registerIdentity(source.context.definition)
    if (navigation.target === 'Entity') {
      const alias = this.#nextAlias('r')
      this.#relations.registerAlias('Entity', 'id')
      this.joins.push(sqlText(
        `LEFT JOIN ${this.#relations.relation('Entity')} ${quote(alias)} ON ` +
        `${quote(alias)}.${quote('id')} = "${source.context.baseAlias}"."id"`,
      ))
      const child = this.#node(rootContext(this.#entities, alias), path)
      this.#identity(child)
      return child
    }
    const target = this.#entities.entity(navigation.target)
    if (!target) throw new Error(`Unknown target entity "${navigation.target}"`)
    const alias = this.#nextAlias('b')
    this.#relations.registerAlias(target.name, navigation.reference.column)
    this.joins.push(sqlText(
      `LEFT JOIN ${this.#relations.relation(target.name)} ${quote(alias)} ON ` +
      `${quote(alias)}.${quote(navigation.reference.column)} = ` +
      `"${source.context.baseAlias}"."id"`,
    ))
    const child = this.#node(targetContext(this.#entities, target, alias, alias), path)
    this.#identity(child)
    return child
  }

  /**
   * Join one reference target and create its projection node.
   * @param field - Effective reference field.
   * @param path - Internal projection path for target aliases.
   * @param sourceAlias - Source table alias containing the reference column.
   * @param source - Source entity definition owning the reference field.
   * @returns The target projection node.
   */
  #target(
    field: EffectiveFieldDefinition,
    path: readonly string[],
    sourceAlias: string,
    source: EntityDefinition,
  ): ProjectionNode {
    if (field.type !== FieldType.Entity) throw new Error(`Field "${field.name}" is not a reference`)
    this.#registerField(source, field)
    const key = path.some(segment => /__v\d+$/u.test(segment))
      ? path.join('.')
      : this.#filterPathKey(path)
    let context = this.#filterContexts.get(key)
    if (!context) {
      context = this.#joinTarget(field, sourceAlias, undefined, true)
      this.#filterContexts.set(key, context)
    }
    const child = this.#node(context, path)
    child.parentIdentity = {
      alias: sourceAlias,
      expression: `${sourceAlias}.${quote(field.column)}`,
    }
    this.#identity(child)
    return child
  }

  /**
   * Join one reference target without creating hydratable identity columns.
   * @param field - Effective reference field.
   * @param sourceAlias - Source table alias containing the reference column.
   * @param scope - Local SQL join sink for this resolution scope.
   * @param reachable - Whether projected identities must be selected first.
   * @returns The target occurrence.
   */
  #joinTarget(
    field: EffectiveFieldDefinition,
    sourceAlias: string,
    scope: FilterJoinScope = this.#outerFilterScope(),
    reachable = false,
  ): EntityContext {
    if (field.type !== FieldType.Entity) throw new Error(`Field "${field.name}" is not a reference`)
    if (field.target === 'Entity') {
      const alias = scope.alias('r')
      this.#relations.registerAlias('Entity', 'id')
      const relation = this.#referenceRelation('Entity', sourceAlias, field.column, reachable)
      scope.join(
        `LEFT JOIN ${relation} ${quote(alias)} ON ` +
        `${quote(alias)}.${quote('id')} = ${sourceAlias}.${quote(field.column)}`,
      )
      this.#registerAliasSource(alias, relation)
      return rootContext(this.#entities, alias)
    }
    const target = this.#entities.entity(field.target)
    if (!target) throw new Error(`Unknown target entity "${field.target}"`)
    const alias = scope.alias('b')
    this.#relations.registerAlias(target.name, 'id')
    const relation = this.#referenceRelation(target.name, sourceAlias, field.column, reachable)
    scope.join(
      `LEFT JOIN ${relation} ${quote(alias)} ON ` +
      `${quote(alias)}.${quote('id')} = ${sourceAlias}.${quote(field.column)}`,
    )
    this.#registerAliasSource(alias, relation)
    return targetContext(this.#entities, target, alias, alias)
  }

  /**
   * Resolve one projected reference target relation.
   * @param name - Target entity name.
   * @param sourceAlias - Alias exposing the reference column.
   * @param column - Reference column carrying the target identity.
   * @param reachable - Whether the join is a projection reference.
   * @returns Quoted target relation name.
   */
  #referenceRelation(name: string, sourceAlias: string, column: string, reachable: boolean): string {
    if (!reachable) return this.#relations.relation(name)
    if (this.#rootBase === undefined && sourceAlias === this.root.baseAlias) {
      this.#shared.pendingBase.push({ column, name })
      return this.#relations.relation(name)
    }
    if (!this.#relations.materialized) return this.#relations.relation(name)
    const source = this.#shared.aliasSources.get(sourceAlias)
    if (source === undefined) return this.#relations.relation(name)
    return this.#relations.reachable(name, source, column)
  }

  /**
   * Resolve or create a filter-only reference context.
   * @param field - Effective reference field.
   * @param sourceAlias - Source table alias.
   * @param key - Stable logical prefix key.
   * @param source - Source entity definition owning the reference field.
   * @param scope - Local SQL join sink for this resolution scope.
   * @returns The target occurrence.
   */
  #filterTarget(
    field: EffectiveFieldDefinition,
    sourceAlias: string,
    key: string,
    source: EntityDefinition,
    scope: FilterJoinScope = this.#outerFilterScope(),
  ): EntityContext {
    this.#registerField(source, field)
    const cached = scope.cache.get(key)
    if (cached) return cached
    const context = this.#joinTarget(field, sourceAlias, scope)
    scope.cache.set(key, context)
    return context
  }

  /**
   * Build a stable key for one logical reference path.
   * @param path - Internal or logical path segments.
   * @returns Dotted logical path without variant suffixes.
   */
  #filterPathKey(path: readonly string[]): string {
    return path.map(segment => segment.replace(/__v\d+$/u, '')).join('.')
  }

  /**
   * Validate relationship-owned projection before choosing physical SQL.
   * @param spec - Requested collection projection.
   * @throws {Error} When an ambiguous edge property is projected.
   */
  #validateCollectionProjection(spec: ProjectedCollectionSpec): void {
    const collection = spec.collection
    if (collection.kind !== 'explicit') return
    const target = collection.persistence.kind === 'record'
      ? undefined
      : this.#entities.entity(collection.persistence.projectedTarget)
    if (target !== undefined) {
      for (const field of spec.fields) {
        const name = splitFieldPath(field)[0]
        if (name === undefined) continue
        if (target.effectiveFields.some(candidate => candidate.name === name)
          && collection.relationship.fields.some(candidate => candidate.name === name)) {
          throw new Error(`Ambiguous collection field "${collection.name}.${name}"`)
        }
      }
    }
    const prefix = `${lowerFirst(collection.relationship.name)}.`
    const targetField = [...spec.fields].find(name => name.startsWith(prefix))
    const edgeField = targetField === undefined ? [...spec.edgeFields][0] : undefined
    if (targetField === undefined && edgeField === undefined) return
    if (this.#edgeProjectionAllowedCollection(collection)) return
    const name = targetField ?? `${prefix}${edgeField as string}`
    throw new Error(
      `Entity collection "${collection.name}" cannot project relationship-owned field ` +
      `"${name}"; one Entity may map to multiple edges`,
    )
  }

  /**
   * Whether one explicit collection has an unambiguous target/edge pair.
   * @param collection - Explicit collection navigation.
   * @returns `true` when relationship-owned projection is safe.
   */
  #edgeProjectionAllowedCollection(collection: DerivedCollectionDefinition): boolean {
    if (collection.kind !== 'explicit') return true
    const relationship = collection.relationship
    if (relationship.between.length === 2) return true
    const persistence = collection.persistence
    if (persistence.kind !== 'relationship') return false
    const target = persistence.remote
    return relationship.constraints.some(constraint => (
      constraint.type === Constraint.Structural
      && constraint.fields.length === 2
      && constraint.fields.includes(collection.ownerEndpoint.field)
      && constraint.fields.includes(target.field)
    ))
  }

  /**
   * Add one collection as a flattened base/aggregate CTE chain.
   *
   * The collection relation is materialized once per selected parent identity.
   * Its item projection, singular references, and nested collections then read
   * that base instead of rescanning the authorized target relation. This keeps
   * sibling and nested collections on one shared identity graph.
   * @param node - Projection occurrence owning the collection.
   * @param spec - Requested target fields.
   * @param plan - SQL relation for the collection occurrence.
   * @param options - Effective collection directives.
   * @returns Whether the flattened plan was emitted.
   */
  #addFlatCollection(
    node: ProjectionNode,
    spec: ProjectedCollectionSpec,
    plan: CollectionRelationPlan,
    options: ReturnType<typeof collectionOptions>,
  ): boolean {
    const record = plan.collection.persistence.kind === 'record'
    if (plan.ownerId === undefined) return false
    if (record) {
      if (plan.collection.kind !== 'explicit' || plan.relationshipAlias === undefined || spec.edgeFields.size > 0) {
        return false
      }
    } else if (plan.targetAlias === undefined || plan.target.abstract || plan.target.name === 'Entity'
      || (spec.edgeFields.size > 0 && (plan.collection.kind !== 'explicit'
        || !this.#edgeProjectionAllowedCollection(plan.collection)))) {
      return false
    }
    const { filter, limit, offset } = options
    let filterPredicate: SqlFragment | undefined
    let fields: readonly string[]
    let edge: SqlFragment | undefined
    try {
      if (record) {
        fields = recordFields(plan, spec.fields)
        if (filter !== undefined) {
          const predicate = this.#recordPredicate(plan, filter)
          if (predicate.sql !== '') filterPredicate = predicate as SqlFragment
        }
      } else {
        fields = [...new Set(['id', 'name', 'entity', ...spec.fields])]
        if (filter !== undefined) {
          const scope = this.#scopeForCollection(plan, collectionKey(node.path, spec.collection.name))
          filterPredicate = this.#collectionFilterPredicate(plan, filter, scope)
        }
        if (spec.edgeFields.size > 0 && plan.targetAlias !== undefined) {
          edge = this.#edgeProjection(plan, [...spec.edgeFields], quote(plan.targetAlias))
        }
      }
    } catch {
      return false
    }
    this.#relations.materialize([this.root.definition.name, plan.target.name])
    const roots = this.#ensureBatchRootSelection()
    this.#flushReachable()
    const parentSource = node.path.length === 0
      ? roots
      : this.#ensureBatchParentSelection(node, roots)
    this.#flushReachable()
    const suffix = this.#nextAlias(record ? 'fr' : 'fb')
    const baseCte = quote(`flat_base_${suffix}`)
    const itemsCte = quote(`flat_items_${suffix}`)
    const parentAlias = node.context.baseAlias
    const parentId = plan.ownerId
    const collectionPredicate = plan.predicate === undefined
      ? undefined
      : sqlConcat([' AND (', plan.predicate as SqlFragment, ')'])
    const filterColumn = record ? '__batch_filter' : '__raw_filter'
    const filterExpression = sqlText(`) THEN TRUE ELSE FALSE END) AS ${quote(filterColumn)}`)
    const filterProjection = filterPredicate === undefined
      ? undefined
      : sqlConcat([sqlText(', (CASE WHEN ('), filterPredicate, filterExpression], '')
    const edgeProjection = edge === undefined
      ? undefined
      : sqlConcat([sqlText(', '), edge, sqlText(` AS ${quote('__edge')}`)], '')
    const relationshipAlias = plan.relationshipAlias
    const remote = plan.collection.persistence.kind === 'relationship' ? plan.collection.persistence.remote : undefined
    let baseQuery: SqlFragment
    if (record) {
      if (relationshipAlias === undefined) return false
      const sourceCte = this.#ensureFlatSource(plan, parentSource, parentAlias)
      const selected = [...new Set([...fields, ...collectionIdentity(plan.collection)])]
        .map(name => `${recordColumn(plan, name)} AS ${quote(name)}`)
        .join(', ')
      baseQuery = sqlConcat([
        sqlText(`SELECT ${quote('__parent_id')}, ${selected}`),
        filterProjection,
        sqlText(` FROM ${sourceCte} AS ${quote(relationshipAlias)}`),
      ], '')
    } else if (
      relationshipAlias !== undefined && remote !== undefined && plan.targetAlias !== undefined
      && spec.edgeFields.size === 0
      && (filterPredicate === undefined || !filterPredicate.sql.includes(quote(relationshipAlias)))
    ) {
      /*
       * Materialize the owned edges once, then authorize each distinct target
       * once. A many-to-one edge set (for example, many rows pointing at one
       * shared target) otherwise evaluates the target's row policy once per
       * edge instead of once per identity.
       */
      const sourceCte = this.#ensureFlatSource(plan, parentSource, parentAlias)
      const targetsCte = quote(`flat_targets_${suffix}`)
      const targetAlias = quote(plan.targetAlias)
      const remoteId = `${quote('__edge_row')}.${quote(`${remote.field}.id`)}`
      this.#batchDefinitions.push(sqlConcat([
        sqlText(`${targetsCte} AS MATERIALIZED (`),
        sqlText(`SELECT ${targetAlias}.* FROM ${this.relation(plan.target.name)} ${targetAlias} `),
        sqlText(`WHERE ${targetAlias}.${quote('id')} IN ` +
          `(SELECT ${remoteId} FROM ${sourceCte} AS ${quote('__edge_row')}))`),
      ], ''))
      this.#markAvailable(targetsCte)
      baseQuery = sqlConcat([
        sqlText(`SELECT ${quote('__edge_row')}.${quote('__parent_id')}, `),
        sqlText(`${targetAlias}.${quote('id')} AS ${quote('__item_id')}, `),
        sqlText(`${targetAlias}.*`),
        filterProjection,
        sqlText(` FROM ${sourceCte} AS ${quote('__edge_row')} `),
        sqlText(`JOIN ${targetsCte} ${targetAlias} ` +
          `ON ${targetAlias}.${quote('id')} = ${quote('__edge_row')}.${quote(`${remote.field}.id`)}`),
      ], '')
    } else {
      const targetAlias = plan.targetAlias
      if (targetAlias === undefined) return false
      baseQuery = sqlConcat([
        sqlText(`SELECT ${parentId} AS ${quote('__parent_id')}, `),
        sqlText(`${quote(targetAlias)}.${quote('id')} AS ${quote('__item_id')}, `),
        sqlText(`${quote(targetAlias)}.*`),
        edgeProjection,
        filterProjection,
        sqlText(` FROM ${plan.relation} `),
        sqlText(`JOIN ${parentSource} ${quote(parentAlias)} ON TRUE `),
        sqlText(`WHERE ${plan.condition}`),
        collectionPredicate,
      ], '')
    }
    const filtered = filterPredicate !== undefined
    const selectedPath = filtered || limit !== null || offset > 0
    const population = selectedPath && !record ? quote(`flat_unique_${suffix}`) : baseCte
    this.#batchDefinitions.push(selectedPath && !record
      ? this.#dedupeRowsDefinition(population, baseQuery, filtered)
      : sqlConcat([sqlText(`${population} AS MATERIALIZED (`), baseQuery, sqlText(')')], ''))
    this.#markAvailable(population)
    this.#flushReachable()

    const itemOrder = record ? parseCollectionOrder(plan) : [{ direction: 'ASC' as const, name: '__item_id' }]
    const eligible = sqlText(`SELECT * FROM ${population}` +
      (filtered ? ` WHERE ${quote('__batch_filter')} IS TRUE` : ''))
    const page = collectionIdentityPage(eligible, itemOrder, limit, offset, '__parent_id')
    const countSource = selectedPath ? population : undefined
    if (record) {
      const itemFields = fields.map(name => `${quoteLiteral(name)}, ${quote('__item')}.${quote(name)}`).join(', ')
      const builder = `json_build_object(${itemFields})`
      const aggregate = this.#flatAggregateDefinitions(itemsCte, page, itemOrder, countSource, filtered, builder)
      this.#batchDefinitions.push(aggregate)
      this.#projectFlatEnvelope(node, spec, itemsCte)
      return true
    }
    const selectedBase = selectedPath ? quote(`flat_selected_${suffix}`) : population
    if (selectedPath) {
      this.#batchDefinitions.push(sqlConcat([sqlText(`${selectedBase} AS MATERIALIZED (`), page, sqlText(')')], ''))
      this.#markAvailable(selectedBase)
    }
    const childRoot = this.#nextAlias('fi')
    const child = new QueryProjection(
      this.#entities,
      plan.target,
      childRoot,
      `${childRoot}_`,
      `${this.#relationPrefix}flat_`,
      this.#shared,
      selectedBase,
      targetContext(this.#entities, plan.target, childRoot, childRoot),
      spec.depth,
    )
    const hydrateItem = child.build(fields, 0, undefined)
    this.#flushReachable()
    const rowColumns = sqlConcat([
      sqlText(`${quote(childRoot)}.${quote('__parent_id')}, ${quote(childRoot)}.${quote('__item_id')}, `),
      sqlConcat(child.columns, ', '),
      edge === undefined ? undefined : sqlText(`, ${quote(childRoot)}.${quote('__edge')}`),
    ], '')
    const itemQuery = sqlConcat([
      selectedPath
        ? sqlText('SELECT ')
        : sqlText(`SELECT DISTINCT ON (${quote(childRoot)}.${quote('__parent_id')}, ` +
          `${quote(childRoot)}.${quote('__item_id')}) `),
      rowColumns,
      sqlText(` FROM ${selectedBase} ${quote(childRoot)} `),
      ...child.joins,
    ])
    const aggregate = this.#flatAggregateDefinitions(itemsCte, itemQuery, itemOrder, countSource, filtered)
    this.#batchDefinitions.push(aggregate)
    this.#projectFlatEnvelope(node, spec, itemsCte, hydrateItem)
    return true
  }

  /**
   * Aggregate one item page per parent. A filtered or paged collection counts
   * its complete identity population in one pass, including parents with no items.
   * @param itemsCte - Output relation.
   * @param items - Selected item projection.
   * @param orderings - Stable identity order.
   * @param population - Complete population when the items are a subset.
   * @param filtered - Whether the population carries a match flag.
   * @param builder - Record projection excluding ordering-only endpoints.
   * @returns Materialized collection envelope.
   */
  #flatAggregateDefinitions(
    itemsCte: string,
    items: SqlFragment,
    orderings: readonly CollectionOrdering[],
    population: string | undefined,
    filtered: boolean,
    builder = 'row_to_json("__item")',
  ): SqlFragment {
    const parent = quote('__parent_id')
    const itemGroup = quote('__item_group')
    const counts = quote('__counts')
    const aggregate = collectionItems(orderings, builder)
    const group = sqlConcat([
      sqlText(`${itemGroup} AS MATERIALIZED (SELECT ${parent}, `),
      aggregate,
      population === undefined ? sqlText(', count(*)::int AS "__total", count(*)::int AS "__matched"') : undefined,
      sqlText(' FROM ('),
      items,
      sqlText(`) AS "__item" GROUP BY ${parent})`),
    ])
    if (population === undefined) {
      return sqlConcat([
        sqlText(`${itemsCte} AS MATERIALIZED (WITH `), group,
        sqlText(` SELECT ${parent}, "__items", "__matched", "__total" FROM ${itemGroup})`),
      ])
    }
    const matched = filtered ? 'count(*) FILTER (WHERE "__batch_filter" IS TRUE)::int' : 'count(*)::int'
    return sqlConcat([
      sqlText(`${itemsCte} AS MATERIALIZED (WITH ${counts} AS MATERIALIZED (` +
        `SELECT ${parent}, count(*)::int AS "__total", ${matched} AS "__matched" ` +
        `FROM ${population} GROUP BY ${parent}), `),
      group,
      sqlText(` SELECT ${counts}.${parent}, COALESCE(${itemGroup}."__items", '[]'::json) AS "__items", ` +
        `${counts}."__matched", ${counts}."__total" FROM ${counts} LEFT JOIN ${itemGroup} USING (${parent}))`),
    ])
  }

  /**
   * Emit the canonical distinct member relation for a batched collection.
   *
   * `source` must expose `__parent_id`, `__item_id`, and the member columns.
   * Collapse duplicate edges after evaluating the filter so any matching
   * edge makes the entity eligible for both the matched count and the page.
   * @param name - CTE name.
   * @param source - Raw member row query.
   * @param filtered - Whether the member filter is present.
   * @returns The deduplicated member CTE definition.
   */
  #dedupeRowsDefinition(name: string, source: SqlFragment, filtered: boolean): SqlFragment {
    const parent = quote('__parent_id')
    const item = quote('__item_id')
    const partition = `${parent}, ${item}`
    return sqlConcat([
      sqlText(`${name} AS MATERIALIZED (SELECT DISTINCT ON (${partition}) *`),
      filtered
        ? sqlText(`, bool_or(${quote('__raw_filter')}) OVER (PARTITION BY ${partition}) ` +
          `AS ${quote('__batch_filter')}`)
        : undefined,
      sqlText(' FROM ('),
      source,
      sqlText(`) AS ${quote('__base')} ORDER BY ${partition})`),
    ])
  }

  /**
   * Add one flat collection envelope to the owning projection.
   * @param node - Projection occurrence owning the collection.
   * @param spec - Requested collection projection.
   * @param itemsCte - JSON item CTE name.
   * @param hydrateItem - Hydrate one selected item row.
   */
  #projectFlatEnvelope(
    node: ProjectionNode,
    spec: ProjectedCollectionSpec,
    itemsCte: string,
    hydrateItem?: (row: Record<string, unknown>) => Record<string, unknown>,
  ): void {
    const alias = columnAlias(node.path, spec.collection.name)
    const matchedAlias = `${alias}__matched`
    const totalAlias = `${alias}__total`
    const joinAlias = this.#nextAlias('bc')
    const ownerAlias = quote(node.context.baseAlias)
    this.joins.push(sqlText(
      `LEFT JOIN ${itemsCte} ${quote(joinAlias)} ` +
      `ON ${quote(joinAlias)}.${quote('__parent_id')} = ${ownerAlias}.${quote('id')}`,
    ))
    this.columns.push(sqlText(
      `COALESCE(${quote(joinAlias)}.${quote('__items')}, '[]'::json) AS ${quote(alias)}`,
    ))
    this.columns.push(sqlText(
      `COALESCE(${quote(joinAlias)}.${quote('__matched')}, 0) AS ${quote(matchedAlias)}`,
    ))
    this.columns.push(sqlText(
      `COALESCE(${quote(joinAlias)}.${quote('__total')}, 0) AS ${quote(totalAlias)}`,
    ))
    this.#projectCollection(node, spec, alias, matchedAlias, totalAlias, hydrateItem)
  }

  /**
   * Hydrate the same logical collection envelope from either physical plan.
   * @param node - Owning projection.
   * @param spec - Collection being projected.
   * @param alias - Item array column.
   * @param matchedAlias - Unpaginated matched count column.
   * @param totalAlias - Unfiltered count column.
   * @param hydrateItem - Item hydration for projected fields.
   */
  #projectCollection(
    node: ProjectionNode,
    spec: ProjectedCollectionSpec,
    alias: string,
    matchedAlias: string,
    totalAlias: string,
    hydrateItem?: (row: Record<string, unknown>) => Record<string, unknown>,
  ): void {
    node.projectedCollections.push({
      alias,
      hydrate: row => {
        const raw = row[alias]
        const entries = Array.isArray(raw)
          ? raw
          : typeof raw === 'string' ? JSON.parse(raw) as unknown[] : []
        const matched = Number(row[matchedAlias] ?? 0)
        return {
          $matched: matched,
          $total: Number(row[totalAlias] ?? matched),
          items: entries.map(entry => {
            const record = entry as Record<string, unknown>
            if (hydrateItem === undefined) return record
            const hydrated = hydrateItem(record)
            const edge = record.__edge
            if (edge !== undefined && edge !== null && typeof edge === 'object') {
              Object.assign(hydrated, edge)
            }
            return hydrated
          }),
        }
      },
      matchedAlias,
      name: spec.collection.name,
      totalAlias,
    })
  }

  /**
   * Add one projected collection as a correlated child query.
   *
   * Entity-projected and relationship-record collections share the same
   * identity selection, filtering, counting, ordering, paging and envelope
   * assembly. Adapters own only physical row retrieval and hydration.
   * @param node - Projection occurrence owning the collection.
   * @param spec - Requested target and record fields.
   * @param plan - SQL relation for the collection occurrence.
   * @param key - Collection path.
   * @param options - Effective collection directives.
   */
  #addProjectedCollection(
    node: ProjectionNode,
    spec: ProjectedCollectionSpec,
    plan: CollectionRelationPlan,
    key: string,
    options: ReturnType<typeof collectionOptions>,
  ): void {
    const { filter, limit, offset, orderBy } = options
    const effective: ProjectedCollectionSpec = {
      ...spec,
      limit,
      offset,
      ...(orderBy === undefined ? {} : { orderBy }),
    }
    const adapter = plan.collection.persistence.kind === 'record'
      ? this.#recordMember(plan, effective)
      : this.#entityMember(plan, effective, key)
    const orderings = collectionOrderings(plan, effective.orderBy, adapter)
    const matched = adapter.compile(filter)
    const total = this.#collectionCountMember(plan, key)
    const eligible = filter === undefined ? matched : sqlText('SELECT * FROM "__eligible"')
    const totalCount = collectionIdentityCount(total)
    const matchedCount = filter === undefined ? totalCount : collectionIdentityCount(eligible)
    const page = collectionIdentityPage(eligible, orderings, limit, offset)
    const items = sqlConcat(['SELECT ', collectionItems(orderings), ' FROM (', page, ') AS "__item"'])
    const alias = columnAlias(node.path, spec.collection.name)
    const matchedAlias = `${alias}__matched`
    const totalAlias = filter === undefined ? matchedAlias : `${alias}__total`
    const lateralAlias = this.#nextAlias('pc')
    const lateral = sqlConcat([
      'LEFT JOIN LATERAL (',
      filter === undefined ? undefined : sqlConcat(['WITH "__eligible" AS MATERIALIZED (', matched, ') ']),
      'SELECT (', items, ') AS "__items", (', matchedCount,
      ') AS "__matched"',
      filter === undefined ? undefined : sqlConcat([', (', totalCount, ') AS "__total"']),
      ') AS ', quote(lateralAlias), ' ON TRUE',
    ])
    this.joins.push(lateral)
    const lateralRef = sqlText(quote(lateralAlias))
    this.columns.push(sqlFragment`${lateralRef}.${sqlText(quote('__items'))} AS ${sqlText(quote(alias))}`)
    this.columns.push(sqlFragment`${lateralRef}.${sqlText(quote('__matched'))} AS ${sqlText(quote(matchedAlias))}`)
    if (filter !== undefined) {
      this.columns.push(sqlFragment`${lateralRef}.${sqlText(quote('__total'))} AS ${sqlText(quote(totalAlias))}`)
    }
    this.#projectCollection(node, spec, alias, matchedAlias, totalAlias, matched.hydrate)
  }

  /**
   * Build the physical member adapter for an Entity-projected collection.
   * @param plan - Collection relation plan.
   * @param spec - Requested projection paths.
   * @param key - Stable logical collection path.
   * @param countOnly - Whether only identity rows are required.
   * @returns The Entity member adapter.
   */
  #entityMember(
    plan: CollectionRelationPlan,
    spec: ProjectedCollectionSpec,
    key: string,
    countOnly = false,
  ): CollectionMemberAdapter {
    const target = plan.target
    const relationship = plan.collection.kind === 'inverse' ? undefined : plan.collection.relationship
    const prefix = relationship === undefined ? '' : `${lowerFirst(relationship.name)}.`
    const targetFields = countOnly ? new Set<string>() : new Set(spec.fields)
    const edgeFields = countOnly ? [] : [...spec.edgeFields]
    if (plan.collection.kind === 'explicit' && relationship !== undefined && prefix !== '') {
      const projected = [...targetFields].filter(name => name.startsWith(prefix))
      if (projected.length > 0 && !this.#edgeProjectionAllowedCollection(plan.collection)) {
        throw new Error(
          `Entity collection "${plan.collection.name}" cannot project relationship-owned field ` +
          `"${projected[0]}"; one Entity may map to multiple edges`,
        )
      }
      for (const name of projected) {
        targetFields.delete(name)
        edgeFields.push(name.slice(prefix.length))
      }
      if (edgeFields.length > 0 && !this.#edgeProjectionAllowedCollection(plan.collection)) {
        throw new Error(
          `Entity collection "${plan.collection.name}" cannot project relationship-owned field ` +
          `"${prefix}${edgeFields[0]}"; one Entity may map to multiple edges`,
        )
      }
    }
    const requested = countOnly
      ? new Set(['id'])
      : new Set(['id', 'name', 'entity', ...targetFields])
    const orderFields = countOnly ? [] : collectionOrderNames(plan, spec.orderBy)
    const fields = [...new Set([...requested, ...orderFields])]
    const projectedEdgeFields = [...new Set(edgeFields)]
    const orderOnly = new Set(fields.filter(name => !requested.has(name)))
    const childAlias = this.#nextAlias(countOnly ? 'cm' : 'c')
    const compile = (filter?: string): CollectionMemberQuery => {
      const filtered = filter !== undefined && relationship !== undefined
      const child = compilePolymorphicQuery(this.#entities, target, {
        aliasPrefix: `${childAlias}_`,
        fields,
        limit: null,
        offset: 0,
        rawWhere: filtered
          ? this.#filteredCollectionCorrelation(plan, key, filter, childAlias)
          : this.#collectionCorrelation(plan, childAlias),
        relationPrefix: `${this.#relationPrefix}nested_`,
        rootAlias: childAlias,
        ...(filter === undefined || filtered ? {} : { where: filter }),
      }, spec.depth)
      let query: SqlFragment = child as unknown as SqlFragment
      if (projectedEdgeFields.length > 0) {
        query = sqlConcat([
          'SELECT "__child".*, ', this.#edgeProjection(plan, projectedEdgeFields),
          ' AS "__edge" FROM (', query, ') AS "__child"',
        ])
      }
      const result = {
        ...query,
        hydrate: row => {
          const hydrated = child.hydrate(row)
          return Object.fromEntries(
            Object.entries(hydrated).filter(([name]) => !orderOnly.has(name)),
          )
        },
      }
      Object.defineProperty(result, 'pieces', { enumerable: false, value: query.pieces })
      return result
    }
    return {
      compile,
      orderable: new Set([...fields, ...projectedEdgeFields]),
    }
  }

  /**
   * Build the physical member adapter for a relationship-record collection.
   * @param plan - Collection relation plan.
   * @param spec - Requested record fields.
   * @param countOnly - Whether only identity rows are required.
   * @returns The record member adapter.
   */
  #recordMember(
    plan: CollectionRelationPlan,
    spec: ProjectedCollectionSpec,
    countOnly = false,
  ): CollectionMemberAdapter {
    const relationship = plan.collection.kind === 'inverse' ? undefined : plan.collection.relationship
    if (relationship === undefined) {
      throw new Error(`Record collection "${plan.collection.name}" has no relationship source`)
    }
    const identity = collectionIdentity(plan.collection)
    const requested = countOnly
      ? new Set(identity)
      : new Set(recordFields(plan, spec.fields))
    const orderFields = countOnly ? [] : collectionOrderNames(plan, spec.orderBy)
    const fields = [...new Set([...requested, ...orderFields])]
    const orderOnly = new Set(orderFields.filter(name => !requested.has(name)))
    const selected = fields
      .map(field => `${recordColumn(plan, field)} AS ${quote(field)}`)
      .join(', ')
    const compile = (filter?: string): CollectionMemberQuery => {
      const where = filter === undefined ? undefined : this.#recordPredicate(plan, filter)
      const predicate = plan.predicate === undefined
        ? undefined
        : sqlConcat([' AND (', plan.predicate as SqlFragment, ')'])
      const filterFragment = where === undefined || where.sql === ''
        ? undefined
        : where as SqlFragment
      const filterSql = filterFragment === undefined
        ? undefined
        : sqlConcat([' AND (', filterFragment, ')'])
      const query = sqlConcat([
        `SELECT ${selected} FROM ${plan.relation} WHERE ${plan.condition}`,
        predicate,
        filterSql,
      ])
      const result = {
        ...query,
        hydrate: row => Object.fromEntries(
          Object.entries(row).filter(([name]) => !orderOnly.has(name)),
        ),
      }
      Object.defineProperty(result, 'pieces', { enumerable: false, value: query.pieces })
      return result
    }
    return {
      compile,
      orderable: new Set(fields),
    }
  }

  /**
   * Build one correlated relationship-owned projection object.
   * @param plan - Collection relation plan.
   * @param fields - Relationship-owned property names.
   * @param target - Alias or quoted identifier of the target identity row.
   * @returns JSON object SQL correlated to the target identity.
   */
  #edgeProjection(plan: CollectionRelationPlan, fields: readonly string[], target = quote('__child')): SqlFragment {
    const relationship = plan.collection.kind === 'inverse' ? undefined : plan.collection.relationship
    const relationshipAlias = plan.relationshipAlias
    const remote = plan.collection.persistence.kind === 'relationship' ? plan.collection.persistence.remote : undefined
    if (relationship === undefined || relationshipAlias === undefined || remote === undefined) {
      throw new Error(`Collection "${plan.collection.name}" has no relationship projection`)
    }
    for (const field of fields) {
      if (!relationship.fields.some(candidate => candidate.name === field)) {
        throw new Error(
          `Entity collection "${plan.collection.name}" cannot project relationship endpoint ` +
          `"${field}"`,
        )
      }
    }
    const values = fields.map(field => (
      `${quoteLiteral(field)}, ${quote(relationshipAlias)}.${quote(field)}`
    ))
    const predicate = plan.predicate === undefined
      ? undefined
      : sqlConcat([' AND (', plan.predicate as SqlFragment, ')'])
    return sqlConcat([
      '(SELECT json_build_object(', values.join(', '), ') FROM ',
      `${quote(relationship.name)} ${quote(relationshipAlias)}`,
      ' WHERE ', plan.condition, predicate, ' AND ',
      `${quote(relationshipAlias)}.${quote(`${remote.field}.id`)} = ` +
        `${target}.${quote('id')})`,
    ])
  }

  /**
   * Select one computed scalar field from a parameterized fragment.
   * @param node - Projection occurrence.
   * @param name - Logical computed field name.
   * @param fragment - Parameterized SQL fragment.
   */
  #addComputedFragment(node: ProjectionNode, name: string, fragment: SqlFragment): void {
    if (node.fieldNames.has(name)) return
    const composed = sqlConcat([fragment])
    this.#addComputedFragmentColumn(node, name, composed)
  }

  /**
   * Select one computed fragment field.
   * @param node - Projection occurrence.
   * @param name - Logical computed field name.
   * @param fragment - Parameterized SQL fragment.
   */
  #addComputedFragmentColumn(node: ProjectionNode, name: string, fragment: SqlFragment): void {
    if (node.fieldNames.has(name)) return
    const alias = columnAlias(node.path, name)
    this.columns.push(sqlFragment`(${fragment}) AS ${sqlText(quote(alias))}`)
    node.fields.push({ alias, name })
    node.fieldNames.add(name)
  }

  /**
   * Select one computed scalar field.
   * @param node - Projection occurrence.
   * @param name - Logical computed field name.
   * @param expression - SQL expression.
   */
  #addComputedScalar(node: ProjectionNode, name: string, expression: string): void {
    if (node.fieldNames.has(name)) return
    const alias = columnAlias(node.path, name)
    this.columns.push(sqlText(`${expression} AS ${quote(alias)}`))
    node.fields.push({ alias, name })
    node.fieldNames.add(name)
  }

  /**
   * Select one effective scalar field.
   * @param node - Projection occurrence.
   * @param name - Effective scalar field name.
   */
  #addScalar(node: ProjectionNode, name: string): void {
    if (node.fieldNames.has(name)) return
    if (node.identity && (name === 'id' || name === 'name' || name === 'entity')) return
    const field = node.context.effective.get(name)
    if (!field || field.type === FieldType.Entity) {
      throw new Error(`Unknown scalar field "${name}"`)
    }
    const alias = columnAlias(node.path, name)
    const expression = this.#expression(node.context, field, false)
    this.columns.push(sqlText(`${expression} AS ${quote(alias)}`))
    node.fields.push({ alias, name })
    node.fieldNames.add(name)
  }

  /**
   * Select one descendant-only scalar field with nulls for absent leaves.
   * @param node - Projection occurrence.
   * @param field - Descendant field metadata.
   */
  #addDescendantScalar(node: ProjectionNode, field: DescendantField): void {
    if (node.fieldNames.has(field.name)) return
    this.#ensureRoot(node.context)
    const branches = field.variants.map(variant => {
      this.#registerField(node.context.definition, variant.field)
      const owner = this.#ownerAlias(node.context, variant.field.owner, true)
      const leaves = variant.leaves.map(quoteLiteral).join(', ')
      return `WHEN ${node.context.baseAlias}.${quote('entity')} IN (${leaves}) ` +
        `THEN ${owner}.${quote(fieldAlias(variant.field))}`
    })
    const alias = columnAlias(node.path, field.name)
    this.columns.push(sqlText(`CASE ${branches.join(' ')} ELSE NULL END AS ${quote(alias)}`))
    node.fields.push({ alias, name: field.name })
    node.fieldNames.add(field.name)
  }

  /**
   * Select the default identity for a reference target.
   *
   * The public reference hydration contract always contains `entity`, `id`, and
   * `name`. A final concrete type can supply its ID from the concrete row and
   * its type from Graph metadata, but its inherited name still lives on
   * `Entity`; the root join below is therefore required even for a path that
   * requested only the ID.
   * @param node - Reference target occurrence.
   */
  #identity(node: ProjectionNode): void {
    if (node.identity) return
    const prefix = node.path.join('__')
    const entity = `${prefix}__entity`
    const id = `${prefix}__id`
    const name = `${prefix}__name`
    const definition = node.context.definition
    const concrete = !node.context.rootOnly && !definition.abstract
    const entityExpression = concrete
      ? quoteLiteral(definition.name)
      : `${node.context.baseAlias}.${quote('entity')}`
    this.#ensureRoot(node.context)
    this.columns.push(
      sqlText(`${entityExpression} AS ${quote(entity)}`),
      sqlText(`${node.context.baseAlias}.${quote('id')} AS ${quote(id)}`),
      sqlText(`${node.context.baseAlias}.${quote('name')} AS ${quote(name)}`),
    )
    node.identity = { entity, id, name }
  }

  /**
   * Render one effective scalar field expression.
   * @param context - Entity occurrence.
   * @param field - Effective field.
   * @param forceLeft - Whether an owner join must preserve absent rows.
   * @param useFilterOverride - Whether a pre-resolved filter expression takes precedence.
   * @param scope - Local SQL join sink for this resolution scope.
   * @returns Qualified SQL expression.
   */
  #expression(
    context: EntityContext,
    field: EffectiveFieldDefinition,
    forceLeft: boolean,
    useFilterOverride = true,
    scope: FilterJoinScope = this.#outerFilterScope(),
  ): string {
    const filtered = useFilterOverride ? this.#filterExpressions.get(field.name) : undefined
    if (filtered) return filtered
    this.#registerField(context.definition, field)
    if (this.#needsLeafJoin(context.definition, field)) {
      return `${this.#ownerAlias(context, field.owner, forceLeft, scope)}.${quote(fieldAlias(field))}`
    }
    return `${context.baseAlias}.${quote(fieldAlias(field))}`
  }

  /**
   * Register one field on the relation that can actually supply it.
   * @param context - Occurrence definition.
   * @param field - Effective field.
   */
  #registerField(context: EntityDefinition, field: EffectiveFieldDefinition): void {
    const owner = this.#entities.entity(field.owner)
    const target = context.abstract && owner !== undefined && !owner.abstract ? owner : context
    this.#relations.register(target, field)
  }

  /**
   * Whether a field must come from a concrete-leaf CTE joined to an abstract row.
   * @param context - Occurrence definition.
   * @param field - Effective field.
   * @returns `true` for concrete-owner fields on an abstract occurrence.
   */
  #needsLeafJoin(context: EntityDefinition, field: EffectiveFieldDefinition): boolean {
    if (!context.abstract || field.owner === context.name || field.owner === 'Entity') return false
    const owner = this.#entities.entity(field.owner)
    return owner !== undefined && !owner.abstract
  }

  /**
   * Ensure a universal root relation exists for one occurrence.
   * @param context - Entity occurrence.
   * @param scope - Local SQL join sink retained for call compatibility.
   * @returns Root table alias.
   */
  #ensureRoot(
    context: EntityContext,
    scope: FilterJoinScope = this.#outerFilterScope(),
  ): string {
    void scope
    this.#relations.registerIdentity(context.definition)
    context.rootJoined = true
    return context.baseAlias
  }

  /**
   * Resolve or create a physical owner-table alias.
   * @param context - Entity occurrence.
   * @param owner - Physical owner table.
   * @param forceLeft - Whether the join must preserve absent rows.
   * @param scope - Local SQL join sink for this resolution scope.
   * @returns Owner table alias.
   */
  #ownerAlias(
    context: EntityContext,
    owner: string,
    forceLeft: boolean,
    scope: FilterJoinScope = this.#outerFilterScope(),
  ): string {
    if (owner === 'Entity' || owner === context.definition.name) return context.baseAlias
    const ownerDefinition = this.#entities.entity(owner)
    if (context.definition.abstract && ownerDefinition !== undefined && !ownerDefinition.abstract) {
      const existing = context.ownerAliases.get(owner)
      if (existing) return existing
      const alias = scope.alias('o')
      scope.join(
        `LEFT JOIN ${this.#relations.relation(owner)} ${quote(alias)} ` +
        `ON ${quote(alias)}.${quote('id')} = ${quote(context.baseAlias)}.${quote('id')}`,
      )
      context.ownerAliases.set(owner, alias)
      return alias
    }
    return context.baseAlias
  }

  /**
   * Create an empty projection occurrence.
   * @param context - Entity occurrence.
   * @param path - Reference path from the query root.
   * @returns Empty projection node.
   */
  #node(context: EntityContext, path: readonly string[]): ProjectionNode {
    return {
      context,
      fieldNames: new Set(),
      fields: [],
      joins: [...this.joins],
      path,
      projectedCollections: [],
      projectedSpecs: new Map(),
      referenceNames: new Map(),
      references: [],
    }
  }

  /**
   * Allocate a unique table alias.
   * @param prefix - Alias prefix.
   * @returns Unique alias.
   */
  #nextAlias(prefix: string): string {
    this.#shared.alias += 1
    return `${this.#aliasPrefix}${prefix}${this.#shared.alias}`
  }
}

/**
 * Compile the full canonical record projection for one persisted identity or a
 * bounded population of identities.
 *
 * This internal boundary allows a mutation result to hydrate every canonical
 * effective field without duplicating the canonical projection or hydrator.
 * @param entities - Canonical entity definitions.
 * @param definition - Concrete entity definition.
 * @param id - Canonical identity or bounded identity population.
 * @returns The complete SQL, ordered bindings, and row hydrator.
 */
export function compileEntityRecordQuery(
  entities: EntityDefinitions,
  definition: EntityDefinition,
  id: string | readonly string[],
): CompiledPolymorphicQuery {
  const fields = definition.effectiveFields.map(field => field.name)
  if (typeof id === 'string') {
    return compilePolymorphicQuery(entities, definition, {
      fields,
      limit: 1,
      where: { id },
    })
  }
  const ids = [...id]
  if (ids.length === 0) throw new Error('Identity population must not be empty')
  const conditions: Filter[] = ids.map(value => ({
    field: 'id',
    operator: Operator.Comparison.Equal,
    value,
  }))
  const where: Filter = conditions.length === 1
    ? conditions[0] as Filter
    : { filters: conditions, operator: Operator.Logical.Or }
  return compilePolymorphicQuery(entities, definition, {
    fields,
    limit: null,
    orderBy: 'id',
    where,
  })
}

/** One compiled relationship mutation selection. */
export interface CompiledRelationshipMutationQuery {
  /** Complete SQL statement. */
  readonly sql: string,
  /** Values bound to `$1`, `$2`, … in order. */
  readonly values: readonly unknown[],
}

/**
 * Compile one canonical relationship mutation selection.
 *
 * The relationship table is the query root. Endpoint fields retain their
 * declared reference identity, so the canonical predicate compiler can join
 * and filter through them exactly as it does for entity queries.
 * @param entities - Canonical entity definitions.
 * @param relationship - Named relationship being selected.
 * @param filter - Existing string, structured, or shorthand filter.
 * @param scope - Optional owning-collection condition.
 * @param scope.column - Physical relationship endpoint column.
 * @param scope.value - Required owner identity.
 * @param restriction - Optional authored collection predicate.
 * @returns The complete SQL and ordered bindings.
 */
export function compileRelationshipMutationQuery(
  entities: EntityDefinitions,
  relationship: RelationshipDefinition,
  filter: Filter | Readonly<Record<string, unknown>> | string,
  scope?: { readonly column: string, readonly value: string },
  restriction?: Filter | Readonly<Record<string, unknown>> | string,
): CompiledRelationshipMutationQuery {
  const definition = relationshipView(relationship)
  const alias = 't'
  const projection = new QueryProjection(
    entities,
    definition,
    alias,
  )
  projection.registerRawRoot(definition, quote(relationship.name))
  const synthetic: EntityDefinition = { ...definition, fields: definition.effectiveFields }
  const scopeResolver: QueryScope = {
    array: name => projection.arrayScope(name),
    collection: name => projection.collectionScope(name),
    definition: synthetic,
    expression: (value, bind) => projection.expression(value, bind),
    field: name => projection.filterField(name),
    filterCount: name => projection.filterCount(name),
    filterField: name => projection.filterField(name),
    filterKind: name => projection.filterKind(name),
    orderField: name => projection.orderField(name),
  }
  const normalize = (
    value: Filter | Readonly<Record<string, unknown>> | string,
  ): Filter | undefined => (
    typeof value === 'string'
      ? QueryNormalizer.normalize(
        synthetic,
        value,
        scopeResolver.filterField,
        scopeResolver.collection,
        scopeResolver.array,
      ) ?? undefined
      : Predicate.normalize(
        synthetic,
        value,
        scopeResolver.filterField,
        scopeResolver.collection,
        scopeResolver.array,
      ) ?? undefined
  )
  let where = restriction === undefined ? undefined : normalize(restriction)
  const normalized = normalize(filter)
  if (normalized !== undefined) {
    where = where === undefined
      ? normalized
      : { filters: [where, normalized], operator: Operator.Logical.And }
  }
  if (scope !== undefined) {
    const endpoint = relationship.between.find(candidate => (
      `${candidate.field}.id` === scope.column
    ))
    if (endpoint === undefined) {
      throw new Error(`Relationship "${relationship.name}" has no endpoint column "${scope.column}"`)
    }
    const scopeFilter: Filter = {
      field: endpoint.field,
      operator: Operator.Comparison.Equal,
      value: scope.value,
    }
    where = where === undefined
      ? scopeFilter
      : { filters: [scopeFilter, where], operator: Operator.Logical.And }
  }
  const lowered = where === undefined
    ? undefined
    : PredicateEligibility.lower(entities, synthetic, where)
  const predicate = lowered === undefined
    ? { sql: '', values: [] as unknown[] }
    : SQL.whereFilter(entities, relationship.name, lowered, scopeResolver)
  const columns = relationship.between.map(endpoint => `${quote(alias)}.${quote(`${endpoint.field}.id`)}`)
  const selects = columns.map((column, index) => (
    `${column} AS ${quote(`${relationship.between[index]?.field ?? ''}.id`)}`
  ))
  const relations = projection.relationDefinitions().map(relation => sqlText(relation))
  const relationSql = relations.length === 0
    ? undefined
    : sqlConcat(relations, ', ')
  const query = sqlConcat([
    relationSql === undefined ? sqlText('') : sqlConcat([sqlText('WITH '), relationSql], ''),
    sqlFragment`SELECT ${sqlText(selects.join(', '))} FROM ${sqlText(`${quote(relationship.name)} ${quote(alias)}`)}`,
    ...projection.joins,
    predicate.sql === '' ? sqlText('') : sqlFragment`WHERE ${predicate as unknown as SqlFragment}`,
    sqlText(` ORDER BY ${columns.join(', ')}`),
  ])
  return { sql: query.sql, values: query.values }
}

/**
 * Compile one entity query, including concrete/abstract effective fields,
 * descendant-only nullable fields, and singular reference projections.
 * @param entities - Canonical entity definitions.
 * @param definition - Concrete entity or abstract ancestor being queried.
 * @param options - Query options.
 * @param baseDepth - Navigational depth of this compiler's root occurrence.
 * @returns The complete SQL, ordered bindings, and row hydrator.
 */
export function compilePolymorphicQuery(
  entities: EntityDefinitions,
  definition: EntityDefinition,
  options: PolymorphicQueryOptions,
  baseDepth = 0,
): CompiledPolymorphicQuery {
  const projection = new QueryProjection(
    entities,
    definition,
    options.rootAlias,
    options.aliasPrefix,
    options.relationPrefix,
    undefined,
    undefined,
    undefined,
    baseDepth,
  )
  if (definition.abstract) projection.ensureRoot()
  const synthetic: EntityDefinition = { ...definition, fields: definition.effectiveFields }
  const field = (name: string): QueryFieldDefinition => {
    const value = projection.root.effective.get(name)
    if (!value) throw new Error(`Unknown field "${definition.name}.${name}"`)
    if (value.type === FieldType.Entity) {
      throw new Error(
        `Query field "${definition.name}.${name}" is an entity reference; ` +
        'references cannot be used in predicates or ordering',
      )
    }
    return value
  }
  const baseScope: QueryScope = {
    array: name => projection.arrayScope(name),
    collection: name => projection.collectionScope(name),
    definition: synthetic,
    expression: (value, bind) => projection.expression(value, bind),
    field,
    filterCount: name => projection.filterCount(name),
    filterField: name => projection.filterField(name),
    filterKind: name => projection.filterKind(name),
    orderField: name => projection.orderField(name),
  }
  const scope: QueryScope = baseScope
  const normalized = typeof options.where === 'string'
    ? QueryNormalizer.normalize(synthetic, options.where, scope.filterField, scope.collection, scope.array) ?? undefined
    : options.where === undefined
      ? undefined
      : Predicate.normalize(synthetic, options.where, scope.filterField, scope.collection, scope.array) ?? undefined
  const where = normalized === undefined
    ? undefined
    : PredicateEligibility.lower(entities, synthetic, normalized)
  const predicate = where === undefined
    ? { predicate: '', sql: '', values: [] }
    : SQL.whereFilter(entities, definition.name, where, scope)
  let ordering = ''
  if (options.orderBy !== undefined) {
    ordering = SQL.orderBy(entities, definition.name, options.orderBy, scope).sql
    if (ordering !== '' && definition.abstract) ordering += `, ${projection.root.baseAlias}."id" ASC`
  }
  if (ordering === '' && definition.abstract) {
    ordering = `ORDER BY ${projection.root.baseAlias}."name" ASC, ` +
      `${projection.root.baseAlias}."id" ASC`
  }
  const rawValues = options.rawWhere?.values ?? []
  const leaves = definition.abstract
    ? entities.concreteDescendants(definition.name).map(entity => quoteLiteral(entity.name))
    : []
  const leafFilter = leaves.length === 0
    ? sqlText('FALSE')
    : sqlText(`${projection.root.baseAlias}."entity" IN (${leaves.join(', ')})`)
  const conditions: SqlFragment[] = []
  if (definition.abstract) conditions.push(leafFilter)
  if (predicate.sql !== '') conditions.push(predicate as SqlFragment)
  if (options.rawWhere !== undefined) conditions.push(options.rawWhere)
  const whereSql = conditions.length === 0
    ? sqlText('')
    : conditions.length === 1
      ? sqlFragment`WHERE ${conditions[0] as SqlFragment}`
      : sqlFragment`WHERE ${sqlConcat(conditions.map(condition => sqlFragment`(${condition})`), ' AND ')}`
  const limit = options.limit === undefined ? 25 : options.limit
  const pagination = SQL.paginate(limit, options.offset ?? 0)
  const rootRelation = projection.relation(definition.name)
  projection.setRootSelection({
    joins: [...projection.joins],
    ordering,
    pagination,
    where: whereSql,
  })
  const hydrate = projection.build(
    options.fields,
    predicate.values.length + rawValues.length + 1,
    predicate.sql === '' ? undefined : predicate as SqlFragment,
  )
  const rootBase = projection.rootBasePlan()
  const finalJoins = projection.joins
  const finalRoot = rootBase ?? rootRelation
  const finalWhere = rootBase === undefined ? whereSql : sqlText('')
  const finalPagination = rootBase === undefined ? pagination : undefined
  const relationDefinitions = [
    ...projection.relationDefinitions().map(relation => sqlText(relation)),
    ...projection.batchDefinitions(),
  ]
  const relationSql = relationDefinitions.length === 0
    ? undefined
    : sqlConcat(relationDefinitions, ', ')
  const query = sqlConcat([
    relationSql === undefined ? sqlText('') : sqlConcat([sqlText('WITH '), relationSql], ''),
    sqlFragment`SELECT ${sqlConcat(projection.columns, ', ')}`,
    sqlFragment`FROM ${sqlText(finalRoot)} ${sqlText(`"${projection.root.baseAlias}"`)}`,
    ...finalJoins,
    finalWhere,
    sqlText(ordering),
    finalPagination,
  ])
  const compiled = { hydrate, sql: query.sql, values: query.values }
  Object.defineProperty(compiled, 'pieces', { enumerable: false, value: query.pieces })
  return compiled
}

/**
 * Build an occurrence for the universal identity root.
 * @param entities - Canonical definitions.
 * @param rootAlias - Joined root table alias.
 * @returns Universal root occurrence with every concrete leaf field available.
 */
function rootContext(entities: EntityDefinitions, rootAlias: string): EntityContext {
  const definition = identityDefinition()
  return {
    baseAlias: rootAlias,
    collections: contextCollections(entities, definition),
    definition,
    descendants: universalDescendantFields(entities, definition),
    effective: new Map(definition.effectiveFields.map(field => [field.name, field])),
    isTarget: true,
    ownerAliases: new Map([['Entity', rootAlias]]),
    rootAlias,
    rootJoined: true,
    rootOnly: true,
    singularNavigations: new Map(
      entities.singularNavigations('Entity').map(navigation => [navigation.name, navigation]),
    ),
  }
}

/**
 * Build an occurrence for a non-root reference target.
 * @param entities - Canonical definitions.
 * @param definition - Target entity.
 * @param baseAlias - Joined target base table alias.
 * @param rootAlias - Joined target root table alias.
 * @returns Target occurrence.
 */
function targetContext(
  entities: EntityDefinitions,
  definition: EntityDefinition,
  baseAlias: string,
  rootAlias: string,
): EntityContext {
  return {
    baseAlias,
    collections: contextCollections(entities, definition),
    definition,
    descendants: descendantFields(entities, definition),
    effective: new Map(definition.effectiveFields.map(field => [field.name, field])),
    isTarget: true,
    ownerAliases: new Map([
      [definition.name, baseAlias],
      ['Entity', rootAlias],
    ]),
    rootAlias,
    rootJoined: true,
    rootOnly: false,
    singularNavigations: new Map(
      definition.singularNavigations.map(navigation => [navigation.name, navigation]),
    ),
  }
}

/**
 * Build the collection index for one occurrence, including descendant-only collections.
 * @param entities - Canonical definitions.
 * @param definition - Entity being queried.
 * @returns Collections keyed by logical name.
 */
function contextCollections(
  entities: EntityDefinitions,
  definition: EntityDefinition,
): ReadonlyMap<string, DerivedCollectionDefinition> {
  const result = new Map(definition.collections.map(collection => [collection.name, collection]))
  if (definition.abstract) {
    for (const leaf of entities.concreteDescendants(definition.name)) {
      for (const collection of entities.collections(leaf.name)) {
        if (!result.has(collection.name)) result.set(collection.name, collection)
      }
    }
  }
  return result
}

/**
 * Group descendant-only collections by their physical definition.
 * @param entities - Canonical definitions.
 * @param definition - Abstract ancestor being queried.
 * @param name - Logical collection name.
 * @returns Physical variants with their concrete leaves.
 */
/**
 * Build the descendant-only field index for one abstract entity.
 * @param entities - Canonical definitions.
 * @param definition - Entity being queried.
 * @returns Descendant fields keyed by logical name.
 */
function descendantFields(
  entities: EntityDefinitions,
  definition: EntityDefinition,
): ReadonlyMap<string, DescendantField> {
  if (!definition.abstract) return new Map()
  const baseNames = new Set(definition.effectiveFields.map(field => field.name))
  const leaves = entities.concreteDescendants(definition.name)
  return collectDescendantFields(leaves, baseNames)
}

/**
 * Build the selectable descendant union for the universal `Entity` root.
 * @param entities - Canonical definitions.
 * @param root - Canonical universal root definition.
 * @returns Leaf-owned fields keyed by logical name.
 */
function universalDescendantFields(
  entities: EntityDefinitions,
  root: EntityDefinition,
): ReadonlyMap<string, DescendantField> {
  const leaves = entities.concreteDescendants('Entity')
  return collectDescendantFields(leaves, new Set(root.effectiveFields.map(field => field.name)))
}

/**
 * Group leaf-owned fields into compatible descendant variants.
 * @param leaves - Concrete entities in canonical order.
 * @param baseNames - Field names already supplied by the base/root occurrence.
 * @returns Descendant fields keyed by logical name.
 */
function collectDescendantFields(
  leaves: readonly EntityDefinition[],
  baseNames: ReadonlySet<string>,
): ReadonlyMap<string, DescendantField> {
  const groups = new Map<string, Map<string, {
    readonly field: EffectiveFieldDefinition,
    readonly leaves: Set<string>,
  }>>()

  for (const leaf of leaves) {
    for (const field of leaf.effectiveFields) {
      if (baseNames.has(field.name)) continue
      let variants = groups.get(field.name)
      if (!variants) {
        variants = new Map()
        groups.set(field.name, variants)
      }
      const key = `${field.owner}\u0000${logicalFieldContract(field)}`
      let variant = variants.get(key)
      if (!variant) {
        variant = { field, leaves: new Set() }
        variants.set(key, variant)
      }
      variant.leaves.add(leaf.name)
    }
  }

  const result = new Map<string, DescendantField>()
  for (const [name, variants] of groups) {
    const values = [...variants.values()]
    const contracts = new Set(values.map(variant => logicalFieldContract(variant.field)))
    result.set(name, {
      contracts,
      name,
      type: values[0]?.field.type ?? FieldType.String,
      variants: values.map(variant => ({
        field: variant.field,
        leaves: [...variant.leaves],
        owner: variant.field.owner,
      })),
    })
  }
  return result
}

/**
 * Render one descendant-reference CASE expression with value-aware branches.
 * @param root - Discriminator root alias.
 * @param branches - Physical descendant branches.
 * @param hasCount - Whether the CASE result is a count.
 * @returns The bind-aware renderer.
 */
/** One parsed collection ordering entry. */
interface CollectionOrdering {
  /** Sort direction. */
  readonly direction: 'ASC' | 'DESC',
  /** Output alias to order by. */
  readonly name: string,
}

/**
 * Resolve the effective collection directives shared by batch and fallback paths.
 * @param spec - Requested collection projection.
 * @returns Effective limit, offset, and ordering.
 */
function collectionOptions(
  spec: ProjectedCollectionSpec,
): { readonly filter?: string, readonly limit: number | null, readonly offset: number, readonly orderBy?: OrderBy } {
  const authored = spec.collection.kind === 'explicit' ? spec.collection : undefined
  return {
    filter: spec.filters.size === 0 ? undefined : [...spec.filters].map(value => `(${value})`).join(' $and '),
    limit: spec.limit !== undefined
      ? spec.limit
      : authored?.viaLimit !== undefined ? authored.viaLimit : 3,
    offset: spec.offset !== undefined
      ? spec.offset
      : authored?.viaOffset !== undefined ? authored.viaOffset : 0,
    ...(spec.orderBy ?? authored?.viaOrderBy) === undefined
      ? {}
      : { orderBy: spec.orderBy ?? authored?.viaOrderBy },
  }
}

/**
 * Count result identities in one member query.
 *
 * Every member adapter guarantees one row per result identity.
 * @param member - Member query.
 * @returns The count fragment.
 */
function collectionIdentityCount(member: SqlFragment): SqlFragment {
  return sqlConcat(['SELECT count(*)::int FROM (', member, ') AS "__member"'])
}

/**
 * Order and page member identities.
 *
 * Every member adapter guarantees one row per result identity.
 * @param member - Member query.
 * @param orderings - Requested and stable ordering.
 * @param limit - Page size, or null for unlimited.
 * @param offset - Rows to skip.
 * @param partition - Parent column for a set-oriented page.
 * @returns The ordered and paged identity query.
 */
function collectionIdentityPage(
  member: SqlFragment,
  orderings: readonly CollectionOrdering[],
  limit: number | null,
  offset: number,
  partition?: string,
): SqlFragment {
  if (partition !== undefined) {
    if (limit === null && offset === 0) return member
    const order = orderings.map(entry => quote(entry.name)).join(', ')
    const ordinal = quote('__selected_ordinal')
    const page = limit === null
      ? sqlConcat([sqlText(`${ordinal} > `), sqlValue(offset)])
      : sqlConcat([sqlText(`${ordinal} - `), sqlValue(offset), sqlText(' BETWEEN 1 AND '), sqlValue(limit)])
    return sqlConcat([
      sqlText(`SELECT * FROM (SELECT "__selected_source".*, row_number() OVER (PARTITION BY ${quote(partition)} ` +
        `ORDER BY ${order}) AS ${ordinal} FROM (`),
      member, sqlText(') AS "__selected_source") AS "__selected" WHERE '), page,
    ])
  }
  const order = orderings
    .map(entry => `${quote('__member')}.${quote(entry.name)} ${entry.direction}`)
    .join(', ')
  const paged = sqlConcat([
    'SELECT * FROM (', member, ') AS "__member"',
    order === '' ? undefined : ` ORDER BY ${order}`,
  ])
  return sqlConcat([paged, SQL.paginate(limit, offset)])
}

/**
 * Aggregate the selected identities in stable order for either physical plan.
 * @param orderings - Requested and stable ordering.
 * @param builder - JSON projection for the selected item.
 * @returns The JSON array expression.
 */
function collectionItems(
  orderings: readonly CollectionOrdering[],
  builder = 'row_to_json("__item")',
): SqlFragment {
  const order = orderings
    .map(entry => `${quote('__item')}.${quote(entry.name)} ${entry.direction}`)
    .join(', ')
  return sqlText(`COALESCE(json_agg(${builder}${order === '' ? '' : ` ORDER BY ${order}`}), '[]'::json) AS "__items"`)
}

/**
 * Resolve collection ordering names with the identity as the stable tie-break.
 * @param plan - Collection relation plan.
 * @param orderBy - Requested ordering.
 * @returns Ordered output aliases.
 */
function collectionOrderNames(plan: CollectionRelationPlan, orderBy?: OrderBy): readonly string[] {
  return parseCollectionOrder(plan, orderBy).map(entry => entry.name)
}

/**
 * Resolve and validate collection ordering.
 * @param plan - Collection relation plan.
 * @param orderBy - Requested ordering.
 * @param adapter - Physical member adapter.
 * @returns Parsed ordering entries.
 */
function collectionOrderings(
  plan: CollectionRelationPlan,
  orderBy: OrderBy | undefined,
  adapter: CollectionMemberAdapter,
): readonly CollectionOrdering[] {
  const orderings = parseCollectionOrder(plan, orderBy)
  for (const entry of orderings) {
    if (!adapter.orderable.has(entry.name)) {
      throw new Error(`Unknown collection ordering field "${entry.name}"`)
    }
  }
  return orderings
}

/**
 * Parse one collection ordering with the identity as the stable tie-break.
 * @param plan - Collection relation plan.
 * @param orderBy - Requested ordering.
 * @returns Parsed ordering entries.
 */
function parseCollectionOrder(
  plan: CollectionRelationPlan,
  orderBy?: OrderBy,
): readonly CollectionOrdering[] {
  const identity = collectionIdentity(plan.collection)
  const requested = orderBy === undefined
    ? identity
    : Array.isArray(orderBy) ? [...orderBy] : [orderBy]
  const orderings = requested.map((entry): CollectionOrdering => {
    if (typeof entry === 'string') {
      const descending = entry.startsWith('-')
      return {
        direction: descending ? 'DESC' : 'ASC',
        name: descending ? entry.slice(1) : entry,
      }
    }
    return {
      direction: entry.direction === 'desc' ? 'DESC' : 'ASC',
      name: entry.field,
    }
  })
  for (const name of identity) {
    if (!orderings.some(entry => entry.name === name)) {
      orderings.push({ direction: 'ASC', name })
    }
  }
  return orderings
}

/**
 * Resolve one record field to its physical SQL column.
 * @param plan - Record collection relation plan.
 * @param name - Logical endpoint or property name.
 * @param alias - Optional relationship alias override.
 * @returns The qualified SQL column.
 * @throws {Error} When the relationship does not declare the field.
 */
function recordColumn(
  plan: CollectionRelationPlan,
  name: string,
  alias = plan.relationshipAlias,
): string {
  const relationship = plan.collection.kind === 'inverse' ? undefined : plan.collection.relationship
  if (relationship === undefined || alias === undefined) {
    throw new Error(`Record collection "${plan.collection.name}" has no relationship source`)
  }
  const field = relationshipRecordFields(relationship).find(candidate => candidate.name === name)
  if (field === undefined) throw new Error(`Unknown collection record field "${name}"`)
  return `${quote(alias)}.${quote(field.column)}`
}

/**
 * Select the requested record fields, defaulting to the complete record.
 * @param plan - Record collection relation plan.
 * @param requested - Requested logical field names.
 * @returns Logical field names in output order.
 */
function recordFields(
  plan: CollectionRelationPlan,
  requested: ReadonlySet<string>,
): readonly string[] {
  const relationship = plan.collection.kind === 'inverse' ? undefined : plan.collection.relationship
  if (relationship === undefined) {
    throw new Error(`Record collection "${plan.collection.name}" has no relationship source`)
  }
  const available = relationshipRecordFields(relationship).map(field => field.name)
  if (requested.size === 0) return available
  const fields: string[] = []
  for (const name of requested) {
    if (name.includes('.')) {
      throw new Error(`Collection record field "${name}" cannot traverse a path`)
    }
    if (!available.includes(name)) throw new Error(`Unknown collection record field "${name}"`)
    if (!fields.includes(name)) fields.push(name)
  }
  return fields
}

/**
 * Build one dotted collection option key for a projection path.
 * @param path - Reference path from the query root.
 * @param name - Collection name.
 * @returns Collection option key.
 */
function collectionKey(path: readonly string[], name: string): string {
  return [...path.map(segment => segment.replace(/__v\d+$/u, '')), name].join('.')
}

/**
 * Resolve one flattened relationship-owned property.
 * @param entities - Canonical definitions.
 * @param collection - Relationship collection navigation.
 * @param name - Flattened property name.
 * @param path - Full requested path for diagnostics.
 * @returns The relationship property, or undefined when the name is target-owned.
 * @throws {Error} When the target and relationship both declare the same name.
 */
function relationshipProperty(
  entities: EntityDefinitions,
  collection: DerivedCollectionDefinition,
  name: string,
  path: string,
): QueryFieldDefinition | undefined {
  if (collection.kind === 'inverse') return undefined
  if (collection.persistence.kind === 'record') return undefined
  const relationship = collection.relationship
  const property = relationship.fields.find(field => field.name === name)
  if (property === undefined) return undefined
  const target = collectionTarget(collection, value => entities.entity(value))
  if (target?.effectiveFields.some(field => field.name === name)) {
    throw new Error(
      `Ambiguous collection field "${path}": ${collection.target}.${name} and ` +
      `${relationship.name}.${name} both exist`,
    )
  }
  return property
}

/**
 * Build one flat SQL column alias for a projection path.
 * @param path - Reference path from the query root.
 * @param name - Field name.
 * @returns SQL column alias.
 */
function columnAlias(path: readonly string[], name: string): string {
  return path.length === 0 ? name : `${path.join('__')}__${name}`
}

/**
 * Hydrate one SQL row into the requested root projection.
 * @param row - Flat SQL row.
 * @param node - Root projection node.
 * @returns Nested projection result.
 */
function hydrateRoot(
  row: Record<string, unknown>,
  node: ProjectionNode,
): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const field of node.fields) result[field.name] = row[field.alias]
  for (const collection of node.projectedCollections) {
    result[collection.name] = collection.hydrate(row)
  }
  for (const reference of node.references) {
    result[reference.name] = hydrateReferenceVariants(row, reference)
  }
  return result
}

/**
 * Hydrate one reference, choosing the non-null variant when necessary.
 * @param row - Flat SQL row.
 * @param reference - Reference projection and its variant nodes.
 * @returns Nested identity and requested fields, or null for a missing reference.
 */
function hydrateReferenceVariants(
  row: Record<string, unknown>,
  reference: ReferenceProjection,
): Record<string, unknown> | null {
  for (const node of reference.nodes) {
    const value = hydrateReference(row, node)
    if (value !== null) return value
  }
  return null
}

/**
 * Hydrate one nested reference projection.
 * @param row - Flat SQL row.
 * @param node - Reference projection node.
 * @returns Nested identity and requested fields, or null for a missing reference.
 */
function hydrateReference(
  row: Record<string, unknown>,
  node: ProjectionNode,
): Record<string, unknown> | null {
  const identity = node.identity
  if (!identity) throw new Error('Reference projection is missing identity metadata')
  if (row[identity.id] === null || row[identity.id] === undefined) return null
  const result: Record<string, unknown> = {
    entity: row[identity.entity],
    id: row[identity.id],
    name: row[identity.name],
  }
  for (const field of node.fields) result[field.name] = row[field.alias]
  for (const collection of node.projectedCollections) {
    result[collection.name] = collection.hydrate(row)
  }
  for (const reference of node.references) {
    result[reference.name] = hydrateReferenceVariants(row, reference)
  }
  return result
}

/**
 * Lowercase only the first character of a relationship name.
 * @param value - Relationship name.
 * @returns Its nested result property name.
 */
function lowerFirst(value: string): string {
  return value.length === 0 ? value : `${value[0]?.toLowerCase()}${value.slice(1)}`
}

/**
 * Quote a PostgreSQL identifier.
 * @param value - Identifier.
 * @returns Quoted identifier.
 */
function quote(value: string): string {
  return `"${value.replaceAll('"', '""')}"`
}

/**
 * Quote a PostgreSQL string literal.
 * @param value - Literal value.
 * @returns Quoted literal.
 */
function quoteLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

/**
 * Remove PostgreSQL identifier quoting.
 * @param value - Quoted identifier.
 * @returns Unquoted identifier.
 */
function unquoteIdentifier(value: string): string {
  return value.startsWith('"') && value.endsWith('"')
    ? value.slice(1, -1).replaceAll('""', '"')
    : value
}
