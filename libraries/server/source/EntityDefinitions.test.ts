import { describe, expect, test } from 'bun:test'
import { toMatchSQL } from '../testing/toMatchSQL'
import { Constraint, EntityDefinitions, FieldType, identityDefinition } from './EntityDefinitions'
import { Operator } from './Operator'

expect.extend({ toMatchSQL })

/**
 * Load entity definitions through their canonical JSON representation.
 * @param value - Parsed JSON input.
 * @returns The validated entity definitions.
 */
function load(value: unknown): EntityDefinitions {
  return EntityDefinitions.load(JSON.stringify(value))
}

/** Canonical UUID identity pattern. */
const UUID_PATTERN = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
/** Snowflake identity pattern. */
const SNOWFLAKE_PATTERN = '^(0|-?[1-9][0-9]*)$'

/**
 * Quote one identifier.
 * @param value - Identifier.
 * @returns Quoted identifier.
 */
function quote(value: string): string {
  return `"${value}"`
}

/**
 * Build the expected identity predicate.
 * @param column - Identity column.
 * @param format - Effective format.
 * @returns SQL predicate.
 */
function identityExpression(column: string, format?: 'Snowflake' | 'UUID'): string {
  const id = quote(column)
  const uuid = `${id} ~ '${UUID_PATTERN}'`
  const snowflake = `case
    when ${id} ~ '${SNOWFLAKE_PATTERN}' and length(${id}) <= 20
      then ${id}::numeric between -9223372036854775808 and 9223372036854775807
    else false
  end`
  if (format === 'UUID') return uuid
  if (format === 'Snowflake') return snowflake
  return `(${uuid} or ${snowflake})`
}

/**
 * Build expected root DDL.
 * @param leaves - Concrete leaf names.
 * @returns Ordered root statements.
 */
function rootDdl(leaves: readonly string[]): readonly string[] {
  return [
    'create extension if not exists pg_trgm with schema public',
    `create table "Entity" (
      "id" text primary key,
      "name" text not null,
      "entity" text not null,
      "createdAt" timestamptz,
      "createdBy.id" text,
      "lastUpdatedAt" timestamptz,
      "lastUpdatedBy.id" text,
      constraint "Entity_id_format_check" check (${identityExpression('id')}),
      constraint "Entity_entity_check" check ("entity" in (${leaves.map(name => `'${name}'`).join(', ')}))
    )`,
    'create index if not exists "Entity_name_id_idx" on "Entity" ("name", "id")',
    'create index if not exists "Entity_name_trgm_idx" on "Entity" using gin ("name" public.gin_trgm_ops)',
  ]
}

/**
 * Build expected lifecycle DDL.
 * @param leaves - Concrete leaf names.
 * @param entities - All entity table names.
 * @returns Lifecycle statements.
 */
function lifecycleDdl(leaves: readonly string[], entities: readonly string[] = leaves): readonly string[] {
  const leafChecks = leaves.map(name => `when '${name}' then
        if not exists (select 1 from ${quote(name)} where "id" = root_id) then
          raise exception 'incomplete root row % for entity %', root_id, root_entity;
        end if;`)
  const rootBody = `
declare
  root_id text;
  root_entity text;
begin
  root_id := new."id";
  select "entity" into root_entity from "Entity" where "id" = root_id;
  if not found then
    return null;
  end if;
  case root_entity
    ${leafChecks.join('\n    ')}
    else
      raise exception 'unknown concrete entity %', root_entity;
  end case;
  return new;
end
`
  const leafBody = `
declare
  key text;
  root_entity text;
  leaf_present integer;
begin
  if tg_op = 'UPDATE'
    and to_jsonb(old)->>'id' is distinct from to_jsonb(new)->>'id' then
    raise exception 'leaf row identity is immutable';
  end if;
  if tg_op = 'DELETE' then
    key := to_jsonb(old)->>'id';
  else
    key := to_jsonb(new)->>'id';
  end if;
  execute format('select 1 from %I where "id" = $1', tg_table_name)
    into leaf_present using key;
  if leaf_present is not null then
    select "entity" into root_entity from "Entity" where "id" = key;
    if not found then
      raise exception 'leaf row % has no root row', key;
    end if;
    if root_entity is distinct from tg_table_name then
      raise exception 'leaf row % must match root entity %, found %',
        key, tg_table_name, root_entity;
    end if;
  elsif exists (
    select 1 from "Entity" where "id" = key and "entity" = tg_table_name
  ) then
    raise exception 'deleting leaf row % would leave an incomplete root row', key;
  end if;
  return null;
end
`
  const immutableBody = `
begin
  if new."entity" is distinct from old."entity" then
    raise exception 'leaf discriminator for root row % is immutable', old."id";
  end if;
  return new;
end
`
  const auditBody = `
declare
  actor text;
  stamp timestamptz;
begin
  actor := nullif(current_setting('actor.id', true), '');
  stamp := clock_timestamp();
  if tg_op = 'INSERT' then
    new."createdAt" := stamp;
    new."createdBy.id" := actor;
  else
    new."createdAt" := old."createdAt";
    new."createdBy.id" := old."createdBy.id";
  end if;
  new."lastUpdatedAt" := stamp;
  new."lastUpdatedBy.id" := actor;
  return new;
end
`
  const touchBody = `
begin
  update "Entity"
    set "lastUpdatedAt" = clock_timestamp(),
        "lastUpdatedBy.id" = nullif(current_setting('actor.id', true), '')
    where "id" = new."id";
  return null;
end
`
  return [
    `create or replace function "Entity_validate_leaf"() returns trigger language plpgsql as $$${rootBody}$$`,
    `create or replace function "Entity_validate_leaf_row"() returns trigger language plpgsql as $$${leafBody}$$`,
    `create or replace function "Entity_leaf_immutable"() returns trigger language plpgsql as $$${immutableBody}$$`,
    `create or replace function "Entity_audit"() returns trigger language plpgsql as $$${auditBody}$$`,
    `create or replace function "Entity_touch_audit"() returns trigger language plpgsql as $$${touchBody}$$`,
    'create constraint trigger "Entity_leaf_check" after insert or update on "Entity" ' +
      'deferrable initially deferred for each row execute function "Entity_validate_leaf"()',
    ...leaves.map(name => (
      `create constraint trigger ${quote(`${name}_leaf_check`)} ` +
      `after insert or update or delete on ${quote(name)} ` +
      'deferrable initially deferred for each row execute function "Entity_validate_leaf_row"()'
    )),
    'create trigger "Entity_leaf_immutable" before update of "entity" on "Entity" ' +
      'for each row execute function "Entity_leaf_immutable"()',
    'create trigger "Entity_audit" before insert or update on "Entity" ' +
      'for each row execute function "Entity_audit"()',
    ...entities.map(name => (
      `create trigger ${quote(`${name}_audit_touch`)} after update on ${quote(name)} ` +
      'for each row execute function "Entity_touch_audit"()'
    )),
  ]
}

/** The required canonical ontology fixture. */
const ontology = {
  entities: [
    {
      fields: [
        { field: 'id', format: 'UUID' },
        { field: 'email', type: 'String' },
        {
          cardinality: 'Many',
          field: 'managedUsers',
          inverse: 'manager',
          target: 'SystemUser',
          type: 'Inverse',
        },
      ],
      name: 'User',
    },
    {
      extends: 'User',
      fields: [
        { field: 'permissions', type: 'String' },
        { field: 'manager', inverse: 'managedUsers', target: 'User', type: 'Entity' },
      ],
      name: 'SystemUser',
    },
    {
      extends: 'User',
      fields: [{ field: 'company', type: 'String' }],
      name: 'Client',
    },
  ],
}

/** The exact canonical relationship fixture from the accepted ontology. */
const relationshipOntology = {
  entities: [
    {
      fields: [{
        cardinality: 'Many',
        field: 'articles',
        inverse: 'author',
        target: 'Article',
        type: 'Inverse',
      }],
      name: 'User',
    },
    { fields: [], name: 'Campaign' },
    {
      fields: [
        { field: 'author', inverse: 'articles', target: 'User', type: 'Entity' },
        { field: 'tags', items: { type: 'String' }, type: 'Array' },
        { field: 'payload', type: 'JSON' },
      ],
      name: 'Article',
    },
  ],
  relationships: [{
    between: [
      { field: 'user', inverse: 'campaigns', target: 'User' },
      { field: 'campaign', inverse: 'members', target: 'Campaign' },
    ],
    fields: [
      { field: 'role', type: 'String' },
      { field: 'favorites', type: 'String' },
    ],
    name: 'Membership',
  }],
}

describe('EntityDefinitions', () => {
  test('exposes the canonical universal identity root metadata', () => {
    const root = identityDefinition()
    expect(root.name).toBe('Entity')
    expect(root.collections).toEqual([])
    expect(root.effectiveFields.map(field => field.name))
      .toEqual(['id', 'name', 'entity', 'createdAt', 'createdBy', 'lastUpdatedAt', 'lastUpdatedBy'])
    expect(root.effectiveFields.every(field => field.owner === 'Entity')).toBe(true)
  })

  test('uses the exact serialized field type vocabulary', () => {
    expect(Object.values(FieldType).map(String)).toEqual([
      'Array',
      'Boolean',
      'Collection',
      'Date',
      'Entity',
      'Enum',
      'ID',
      'Inverse',
      'JSON',
      'Number',
      'String',
      'Timestamp',
    ])
  })

  test('accepts the exact named-relationship ontology and derives both directions', () => {
    const entities = load(relationshipOntology)
    const user = entities.entity('User')
    const campaign = entities.entity('Campaign')
    const article = entities.entity('Article')

    expect(user?.collections.map(collection => collection.name)).toEqual(['articles', 'campaigns'])
    expect(campaign?.collections.map(collection => collection.name)).toEqual(['members'])
    expect(article?.collections).toEqual([])
    expect(article?.fields).toContainEqual({
      column: 'author.id',
      inverse: 'articles',
      name: 'author',
      target: 'User',
      type: FieldType.Entity,
    })
    expect(article?.fields).toContainEqual({
      items: { type: FieldType.String },
      name: 'tags',
      type: FieldType.Array,
    })
    expect(article?.fields).toContainEqual({ name: 'payload', type: FieldType.JSON })
    expect(entities.relationships).toHaveLength(1)
    expect(entities.relationship('Membership')).toMatchObject({
      between: [
        { field: 'user', inverse: 'campaigns', target: 'User' },
        { field: 'campaign', inverse: 'members', target: 'Campaign' },
      ],
      name: 'Membership',
    })

    const ddl = entities.ddl.join('\n')
    expect(ddl).toContain('create table "Membership"')
    expect(ddl).toContain('"user.id" text not null')
    expect(ddl).toContain('"campaign.id" text not null')
    expect(ddl).toContain('"role" text not null')
    expect(ddl).toContain('"favorites" text not null')
    expect(ddl).toContain('primary key ("user.id", "campaign.id")')
    expect(ddl).toContain('foreign key ("user.id") references "User" ("id")')
    expect(ddl).toContain('foreign key ("campaign.id") references "Campaign" ("id")')
    expect(ddl).toContain('create index if not exists "Membership_user_idx" on "Membership" ("user.id")')
    expect(ddl).toContain('create index if not exists "Membership_campaign_idx" on "Membership" ("campaign.id")')
    expect(ddl).toContain('"author.id" text')
    expect(ddl).toContain('create index if not exists "Article_author_fk_idx" on "Article" ("author.id")')
  })

  test('rejects the removed value-collection, structured and junction grammar', () => {
    const cases = [
      {
        entities: [{
          fields: [{
            field: 'labels',
            items: { type: 'String' },
            ordered: true,
            storage: 'jsonb',
            type: 'ValueCollection',
            unique: false,
          }],
          name: 'Document',
        }],
      },
      {
        entities: [{
          fields: [{
            field: 'events',
            items: {
              fields: [{ field: 'kind', type: 'String' }],
              type: 'Structured',
            },
            ordered: false,
            storage: 'jsonb',
            type: 'ValueCollection',
            unique: true,
          }],
          name: 'Document',
        }],
      },
      {
        entities: [{
          fields: [{ field: 'tags', items: { type: 'Structured' }, type: 'Array' }],
          name: 'Document',
        }],
      },
      {
        entities: [{
          fields: [{
            field: 'members',
            items: { target: 'User', type: 'Entity' },
            mapping: { field: 'owner', kind: 'Inverse' },
            type: 'Collection',
          }],
          name: 'Group',
        }],
      },
      {
        entities: [{
          fields: [{ column: 'ownerId', field: 'owner', target: 'User', type: 'Entity' }],
          name: 'Note',
        }],
      },
      {
        entities: [],
        relationships: [{
          between: [],
          fields: [],
          name: 'Membership',
          type: 'ManyToMany',
        }],
      },
    ]
    for (const value of cases) expect(() => load(value)).toThrow()
  })

  test('resolves Entity-owned Collection fields through via paths', () => {
    const entities = load({
      entities: [
        {
          fields: [
            { field: 'entries', target: 'DeckCardPrinting', type: 'Collection', via: 'DeckCardPrinting[deck = @]' },
            { field: 'cards', target: 'Card', type: 'Collection', via: 'entries.card' },
            { field: 'printings', target: 'Printing', type: 'Collection', via: 'entries.printing' },
            {
              field: 'largeCards',
              target: 'Card',
              type: 'Collection',
              via: 'DeckCardPrinting[deck = @ $and quantity > 3].card',
            },
            {
              field: 'orderedEntries',
              target: 'DeckCardPrinting',
              type: 'Collection',
              via: 'DeckCardPrinting[deck = @]{$orderBy:-quantity}',
            },
          ],
          name: 'Deck',
        },
        {
          fields: [{
            field: 'decks',
            target: 'Deck',
            type: 'Collection',
            via: 'DeckCardPrinting[card = @].deck',
          }],
          name: 'Card',
        },
        { fields: [], name: 'Printing' },
      ],
      relationships: [{
        between: [
          { field: 'deck', target: 'Deck' },
          { field: 'card', target: 'Card' },
          { field: 'printing', target: 'Printing' },
        ],
        fields: [{ field: 'quantity', type: 'Number' }],
        name: 'DeckCardPrinting',
      }],
    })
    expect(entities.entity('Deck')?.collections).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'explicit', name: 'entries', target: 'DeckCardPrinting' }),
      expect.objectContaining({ kind: 'explicit', name: 'cards', target: 'Card' }),
      expect.objectContaining({ kind: 'explicit', name: 'printings', target: 'Printing' }),
      expect.objectContaining({ kind: 'explicit', name: 'largeCards', target: 'Card' }),
      expect.objectContaining({ kind: 'explicit', name: 'orderedEntries', viaOrderBy: '-quantity' }),
    ]))
    expect(entities.entity('Card')?.collections).toContainEqual(
      expect.objectContaining({ kind: 'explicit', name: 'decks', target: 'Deck' }),
    )
    expect(entities.entity('Deck')?.effectiveFields.some(field => field.name === 'entries')).toBe(false)
    expect(entities.ddl.join('\n')).not.toContain('"entries"')
    expect(() => load({
      entities: [
        {
          fields: [{
            field: 'entries',
            target: 'DeckCardPrinting',
            type: 'Collection',
            via: 'DeckCardPrinting[deck = @]',
          }],
          name: 'Deck',
        },
        { fields: [], name: 'Card' },
        { fields: [], name: 'Printing' },
      ],
      relationships: [{
        between: [
          { field: 'deck', target: 'Deck' },
          { field: 'card', target: 'Card' },
          { field: 'printing', target: 'Printing' },
        ],
        fields: [],
        name: 'DeckCardPrinting',
      }],
    })).not.toThrow()
    expect(() => load({
      entities: [
        {
          fields: [{
            field: 'cards',
            target: 'Printing',
            type: 'Collection',
            via: 'DeckCardPrinting[deck = @].card',
          }],
          name: 'Deck',
        },
        { fields: [], name: 'Card' },
        { fields: [], name: 'Printing' },
      ],
      relationships: [{
        between: [{ field: 'deck', target: 'Deck' }, { field: 'card', target: 'Card' }],
        fields: [],
        name: 'DeckCardPrinting',
      }],
    })).toThrow('target')
  })

  test('preserves an explicit unlimited override on an inherited collection via path', () => {
    const entities = load({
      entities: [
        {
          fields: [
            {
              field: 'entries',
              target: 'DeckCardPrinting',
              type: 'Collection',
              via: 'DeckCardPrinting[deck = @]{$limit:5}',
            },
            {
              field: 'cards',
              target: 'Card',
              type: 'Collection',
              via: 'entries{$limit:null}.card',
            },
          ],
          name: 'Deck',
        },
        { fields: [], name: 'Card' },
        { fields: [], name: 'Printing' },
      ],
      relationships: [{
        between: [
          { field: 'deck', target: 'Deck' },
          { field: 'card', target: 'Card' },
          { field: 'printing', target: 'Printing' },
        ],
        fields: [],
        name: 'DeckCardPrinting',
      }],
    })
    const deck = entities.entity('Deck')
    expect(deck?.collections).toContainEqual(
      expect.objectContaining({ kind: 'explicit', name: 'entries', viaLimit: 5 }),
    )
    expect(deck?.collections).toContainEqual(
      expect.objectContaining({ kind: 'explicit', name: 'cards', viaLimit: null }),
    )
  })

  test('rejects invalid relationship endpoints, names, fields and alias collisions', () => {
    const base = {
      entities: [
        { fields: [], name: 'User' },
        { fields: [], name: 'Campaign' },
      ],
      relationships: [{
        between: [
          { field: 'user', inverse: 'campaigns', target: 'User' },
          { field: 'campaign', inverse: 'members', target: 'Campaign' },
        ],
        fields: [],
        name: 'Membership',
      }],
    }
    expect(() => load(base)).not.toThrow()
    expect(() => load({
      ...base,
      relationships: [{ ...base.relationships[0], name: 'User' }],
    })).toThrow('conflicts with an entity name')
    expect(() => load({
      ...base,
      relationships: [base.relationships[0], base.relationships[0]],
    })).toThrow('duplicate relationship')
    expect(() => load({
      ...base,
      relationships: [{
        ...base.relationships[0],
        between: [
          { field: 'user', inverse: 'campaigns', target: 'Missing' },
          { field: 'campaign', inverse: 'members', target: 'Campaign' },
        ],
      }],
    })).toThrow('unknown target entity "Missing"')
    expect(() => load({
      ...base,
      relationships: [{
        ...base.relationships[0],
        between: [
          { field: 'user', inverse: 'campaigns', target: 'User' },
          { field: 'user', inverse: 'members', target: 'Campaign' },
        ],
      }],
    })).toThrow('endpoint fields must differ')
    expect(() => load({
      ...base,
      relationships: [{
        ...base.relationships[0],
        between: [
          { field: 'user', inverse: 'campaigns', target: 'User' },
          { field: 'campaign', inverse: 'campaigns', target: 'Campaign' },
        ],
      }],
    })).toThrow('endpoint inverse names must differ')
    expect(() => load({
      ...base,
      entities: [{ fields: [{ field: 'campaigns', type: 'String' }], name: 'User' }, base.entities[1]],
    })).toThrow('conflicts with a field')
    expect(() => load({
      ...base,
      relationships: [{
        ...base.relationships[0],
        fields: [{ field: 'owner', target: 'User', type: 'Entity' }],
      }],
    })).toThrow('must be a scalar, enum, array or JSON field')
    expect(() => load({
      ...base,
      relationships: [{
        ...base.relationships[0],
        fields: [{ field: 'id', format: 'UUID' }],
      }],
    })).toThrow('may not declare an id refinement')
    expect(() => load({
      ...base,
      relationships: [{ ...base.relationships[0], name: `${'A'.repeat(64)}` }],
    })).toThrow('63-byte identifier limit')
    expect(() => load({
      ...base,
      relationships: [{
        ...base.relationships[0],
        between: [
          { field: 'user', inverse: 'campaigns', target: 'User' },
          { field: 'user', inverse: 'members', target: 'User' },
        ],
      }],
    })).toThrow('endpoint fields must differ')
    expect(() => load({
      ...base,
      entities: [
        {
          fields: [
            { field: 'a', inverse: 'campaigns', target: 'User', type: 'Entity' },
            { field: 'b', inverse: 'campaigns', target: 'User', type: 'Entity' },
          ],
          name: 'User',
        },
        base.entities[1],
      ],
    })).toThrow()
  })

  test('validates reciprocal Inverse declarations and 1:1 uniqueness', () => {
    const many = load({
      entities: [
        {
          fields: [
            { field: 'id', format: 'UUID' },
            { field: 'owner', inverse: 'pets', target: 'Person', type: 'Entity' },
          ],
          name: 'Pet',
        },
        {
          fields: [
            { field: 'id', format: 'UUID' },
            { cardinality: 'Many', field: 'pets', inverse: 'owner', target: 'Pet', type: 'Inverse' },
          ],
          name: 'Person',
        },
      ],
    })
    expect(many.entity('Person')?.fields).toContainEqual({
      cardinality: 'Many',
      inverse: 'owner',
      name: 'pets',
      target: 'Pet',
      type: FieldType.Inverse,
    })
    expect(many.entity('Person')?.collections).toMatchObject([{
      association: { cardinality: 'Many' },
      kind: 'inverse',
      name: 'pets',
      target: 'Pet',
    }])
    expect(many.entity('Person')?.singularNavigations).toEqual([])
    expect(many.entity('Pet')?.effectiveFields.map(field => field.name)).not.toContain('pets')
    expect(many.ddl.join('\n')).toContain('Pet_owner_fk_idx')
    expect(many.ddl.join('\n')).not.toContain('create unique index')

    const one = load({
      entities: [
        {
          fields: [
            { field: 'id', format: 'UUID' },
            { field: 'owner', inverse: 'pet', target: 'Person', type: 'Entity' },
          ],
          name: 'Pet',
        },
        {
          fields: [
            { field: 'id', format: 'UUID' },
            { cardinality: 'One', field: 'pet', inverse: 'owner', target: 'Pet', type: 'Inverse' },
          ],
          name: 'Person',
        },
      ],
    })
    expect(one.entity('Person')?.collections).toEqual([])
    expect(one.entity('Person')?.singularNavigations).toMatchObject([{
      association: { cardinality: 'One' },
      kind: 'inverse-one',
      name: 'pet',
      target: 'Pet',
    }])
    expect(one.ddl.join('\n')).toContain('create unique index if not exists "Pet_owner_fk_idx"')

    expect(() => load({
      entities: [
        { fields: [{ field: 'owner', inverse: 'pets', target: 'Person', type: 'Entity' }], name: 'Pet' },
        { fields: [], name: 'Person' },
      ],
    })).toThrow('no reciprocal Inverse field')
    expect(() => load({
      entities: [
        { fields: [{ field: 'owner', target: 'Person', type: 'Entity' }], name: 'Pet' },
        {
          fields: [{
            cardinality: 'Many',
            field: 'pets',
            inverse: 'owner',
            target: 'Pet',
            type: 'Inverse',
          }],
          name: 'Person',
        },
      ],
    })).toThrow('do not name each other')
    expect(() => load({
      entities: [
        {
          fields: [
            { field: 'owner', inverse: 'pet', target: 'Person', type: 'Entity' },
          ],
          name: 'Pet',
        },
        { fields: [{ field: 'id', format: 'UUID' }], name: 'Person' },
        {
          extends: 'Person',
          fields: [{
            cardinality: 'One',
            field: 'pet',
            inverse: 'owner',
            target: 'Pet',
            type: 'Inverse',
          }],
          name: 'SpecialPerson',
        },
      ],
    })).toThrow('must be declared on forward target')
    const inherited = load({
      entities: [
        {
          fields: [
            { field: 'id', format: 'UUID' },
            { cardinality: 'One', field: 'pet', inverse: 'owner', target: 'Pet', type: 'Inverse' },
          ],
          name: 'Person',
        },
        {
          extends: 'Person',
          fields: [],
          name: 'SpecialPerson',
        },
        {
          fields: [
            { field: 'id', format: 'UUID' },
            { field: 'owner', inverse: 'pet', target: 'Person', type: 'Entity' },
          ],
          name: 'Pet',
        },
      ],
    })
    expect(inherited.entity('SpecialPerson')?.singularNavigations.map(navigation => navigation.name))
      .toEqual(['pet'])
    expect(() => load({
      entities: [
        { fields: [{ field: 'owner', target: 'Person', type: 'Entity' }], name: 'Pet' },
        {
          fields: [{ field: 'pets', inverse: 'owner', target: 'Pet', type: 'Inverse' }],
          name: 'Person',
        },
      ],
    })).toThrow('cardinality must be One or Many')
    expect(() => load({
      entities: [
        {
          fields: [
            { field: 'owner', inverse: 'different', target: 'Person', type: 'Entity' },
          ],
          name: 'Pet',
        },
        {
          fields: [{
            cardinality: 'Many',
            field: 'pets',
            inverse: 'owner',
            target: 'Pet',
            type: 'Inverse',
          }],
          name: 'Person',
        },
      ],
    })).toThrow('do not name each other')
    expect(() => load({
      entities: [
        {
          fields: [
            { field: 'owner', inverse: 'pets', target: 'Person', type: 'Entity' },
          ],
          name: 'Pet',
        },
        {
          fields: [{
            cardinality: 'Many',
            field: 'pets',
            inverse: 'owner',
            target: 'Campaign',
            type: 'Inverse',
          }],
          name: 'Person',
        },
        { fields: [], name: 'Campaign' },
      ],
    })).toThrow('requires one forward')
    expect(() => load({
      entities: [
        { fields: [{ field: 'owner', target: 'Person', type: 'Entity' }], name: 'Pet' },
        {
          fields: [{
            cardinality: 'Several',
            field: 'pets',
            inverse: 'owner',
            target: 'Pet',
            type: 'Inverse',
          }],
          name: 'Person',
        },
      ],
    })).toThrow('cardinality must be One or Many')
  })

  test('supports abstract relationship targets and distinct self-relations', () => {
    const entities = load({
      entities: [
        { fields: [{ field: 'id', format: 'UUID' }], name: 'Person' },
        { extends: 'Person', fields: [], name: 'Member' },
      ],
      relationships: [{
        between: [
          { field: 'mentor', inverse: 'mentees', target: 'Person' },
          { field: 'member', inverse: 'mentors', target: 'Person' },
        ],
        fields: [{ field: 'since', type: 'Date' }],
        name: 'Mentorship',
      }],
    })
    expect(entities.entity('Person')?.collections.map(collection => collection.name))
      .toEqual(['mentees', 'mentors'])
    expect(entities.relationships[0]?.between.map(endpoint => endpoint.target))
      .toEqual(['Person', 'Person'])
    const ddl = entities.ddl.join('\n')
    expect(ddl).toContain('primary key ("mentor.id", "member.id")')
    expect(ddl).toContain('foreign key ("mentor.id") references "Person"')
    expect(ddl).toContain('foreign key ("member.id") references "Person"')
    expect(ddl).toContain('"since" date not null')
  })

  test('inherits derived navigations through ancestry and rejects field shadowing', () => {
    const model = {
      entities: [
        {
          fields: [
            { field: 'id', format: 'UUID' },
            {
              cardinality: 'Many',
              field: 'articles',
              inverse: 'author',
              target: 'Article',
              type: 'Inverse',
            },
          ],
          name: 'User',
        },
        { extends: 'User', fields: [], name: 'SystemUser' },
        { fields: [], name: 'Campaign' },
        {
          fields: [{ field: 'author', inverse: 'articles', target: 'User', type: 'Entity' }],
          name: 'Article',
        },
      ],
      relationships: [{
        between: [
          { field: 'user', inverse: 'campaigns', target: 'User' },
          { field: 'campaign', inverse: 'members', target: 'Campaign' },
        ],
        fields: [{ field: 'role', type: 'String' }],
        name: 'Membership',
      }],
    }
    const entities = load(model)
    expect(entities.entity('User')?.collections.map(collection => collection.name))
      .toEqual(['articles', 'campaigns'])
    expect(entities.entity('SystemUser')?.collections.map(collection => collection.name))
      .toEqual(['articles', 'campaigns'])

    expect(() => load({
      ...model,
      entities: model.entities.map(entity => (entity.name === 'SystemUser'
        ? { ...entity, fields: [{ field: 'campaigns', type: 'String' }] }
        : entity)),
    })).toThrow('conflicts with an inherited navigation')
  })

  test('emits nullable fields without NOT NULL while preserving defaults', () => {
    const entities = load({
      entities: [{
        fields: [
          { field: 'id', format: 'UUID' },
          { field: 'retiredAt', nullable: true, type: 'Timestamp' },
          { field: 'publishedAt', type: 'Timestamp' },
          { field: 'tags', items: { type: 'String' }, nullable: true, type: 'Array' },
          { field: 'payload', nullable: true, type: 'JSON' },
          { field: 'owner', nullable: false, target: 'User', type: 'Entity' },
        ],
        name: 'Account',
      }, {
        fields: [{ field: 'id', format: 'UUID' }],
        name: 'User',
      }],
    })
    const ddl = entities.ddl.join('\n')
    expect(ddl).toContain('"retiredAt" timestamptz')
    expect(ddl).not.toMatch(/"retiredAt" timestamptz not null/u)
    expect(ddl).toContain('"publishedAt" timestamptz not null')
    expect(ddl).toContain('"tags" text[]')
    expect(ddl).not.toMatch(/"tags" text\[\] not null/u)
    expect(ddl).toContain('"payload" jsonb')
    expect(ddl).not.toMatch(/"payload" jsonb not null/u)
    expect(ddl).toContain('"owner.id" text not null')
  })

  test('rejects non-boolean nullable declarations', () => {
    expect(() => load({
      entities: [{
        fields: [{ field: 'retiredAt', nullable: 'yes', type: 'Timestamp' }],
        name: 'Account',
      }],
    })).toThrow('nullable must be a boolean')
  })

  test('emits declared defaults on field columns', () => {
    const entities = load({
      entities: [{
        fields: [
          { default: true, field: 'enabled', type: 'Boolean' },
          { default: 1.5, field: 'score', type: 'Number' },
          { default: "it's", field: 'label', type: 'String' },
          { default: '2020-01-01T00:00:00.000Z', field: 'publishedAt', type: 'Timestamp' },
          { default: ['a', 'b'], field: 'tags', items: { type: 'String' }, type: 'Array' },
          { default: { active: true }, field: 'payload', type: 'JSON' },
        ],
        name: 'Thing',
      }],
    })
    const ddl = entities.ddl.join('\n')
    expect(ddl).toContain('"enabled" boolean not null default true')
    expect(ddl).toContain('"score" double precision not null default 1.5')
    expect(ddl).toContain('"label" text not null default \'it\'\'s\'')
    expect(ddl).toContain('"publishedAt" timestamptz not null default \'2020-01-01T00:00:00.000Z\'::timestamptz')
    expect(ddl).toContain('"tags" text[] not null default ARRAY[\'a\', \'b\']')
    expect(ddl).toContain('"payload" jsonb not null default \'{"active":true}\'::jsonb')
  })

  test('casts empty array defaults to their declared element type', () => {
    const entities = load({
      entities: [{
        fields: [
          { default: [], field: 'strings', items: { type: 'String' }, type: 'Array' },
          { default: [], field: 'numbers', items: { type: 'Number' }, type: 'Array' },
          { default: [], field: 'booleans', items: { type: 'Boolean' }, type: 'Array' },
          { default: [], field: 'dates', items: { type: 'Date' }, type: 'Array' },
          { default: [], field: 'timestamps', items: { type: 'Timestamp' }, type: 'Array' },
          { default: [], field: 'identities', items: { type: 'ID' }, type: 'Array' },
        ],
        name: 'Thing',
      }],
    })
    const ddl = entities.ddl.join('\n')
    expect(ddl).toContain('"strings" text[] not null default ARRAY[]::text[]')
    expect(ddl).toContain('"numbers" double precision[] not null default ARRAY[]::double precision[]')
    expect(ddl).toContain('"booleans" boolean[] not null default ARRAY[]::boolean[]')
    expect(ddl).toContain('"dates" date[] not null default ARRAY[]::date[]')
    expect(ddl).toContain('"timestamps" timestamptz[] not null default ARRAY[]::timestamptz[]')
    expect(ddl).toContain('"identities" text[] not null default ARRAY[]::text[]')
  })

  test('rejects defaults that do not match the field type', () => {
    expect(() => load({
      entities: [{
        fields: [{ default: 'yes', field: 'enabled', type: 'Boolean' }],
        name: 'Thing',
      }],
    })).toThrow('default must be a valid Boolean value')
  })

  test('compiles canonical numeric and string bounds into table checks', () => {
    const entities = load({
      entities: [{
        fields: [
          { field: 'score', maximum: 10, minimum: 0, type: 'Number' },
          { field: 'title', maxLength: 20, minLength: 2, nullable: true, type: 'String' },
        ],
        name: 'Thing',
      }],
    })
    expect(entities.entity('Thing')?.fields).toMatchObject([
      { name: 'id', type: 'ID' },
      { maximum: 10, minimum: 0, name: 'score', type: 'Number' },
      { maxLength: 20, minLength: 2, name: 'title', nullable: true, type: 'String' },
    ])
    const ddl = entities.ddl.join('\n')
    expect(ddl).toContain(
      'constraint "Thing_score_bounds_check" check (("score" IS NULL OR ("score" >= 0 AND "score" <= 10)))',
    )
    expect(ddl).toContain(
      'constraint "Thing_title_bounds_check" check ' +
      '(("title" IS NULL OR (char_length("title") >= 2 AND char_length("title") <= 20)))',
    )
  })

  test('rejects invalid scalar bounds', () => {
    const model = (field: Record<string, unknown>) => ({
      entities: [{ fields: [field], name: 'Thing' }],
    })
    expect(() => load(model({ field: 'score', maximum: 5, minimum: 10, type: 'Number' })))
      .toThrow('minimum must not exceed maximum')
    expect(() => load(model({ field: 'title', maxLength: 2, minLength: 4, type: 'String' })))
      .toThrow('minLength must not exceed maxLength')
    expect(() => load(model({ field: 'score', minimum: 'zero', type: 'Number' })))
      .toThrow('minimum must be a finite number')
    expect(() => load(model({ field: 'title', maxLength: 2.5, type: 'String' })))
      .toThrow('maxLength must be a non-negative integer')
    expect(() => load(model({ field: 'title', minimum: 1, type: 'String' })))
      .toThrow('numeric bounds are only valid on Number fields')
    expect(() => load(model({ field: 'score', minLength: 1, type: 'Number' })))
      .toThrow('length bounds are only valid on String fields')
  })

  test('adds automatic audit fields to every entity', () => {
    const entities = load({ entities: [{ fields: [], name: 'Note' }] })
    const note = entities.entity('Note')
    expect(note?.effectiveFields.slice(-4)).toMatchObject([
      { name: 'createdAt', nullable: true, owner: 'Entity', type: FieldType.Timestamp },
      {
        column: 'createdBy.id',
        name: 'createdBy',
        nullable: true,
        owner: 'Entity',
        target: 'User',
        type: FieldType.Entity,
      },
      { name: 'lastUpdatedAt', nullable: true, owner: 'Entity', type: FieldType.Timestamp },
      {
        column: 'lastUpdatedBy.id',
        name: 'lastUpdatedBy',
        nullable: true,
        owner: 'Entity',
        target: 'User',
        type: FieldType.Entity,
      },
    ])
    expect(entities.ddl.join('\n')).toContain('"createdAt" timestamptz')
    expect(entities.ddl.join('\n')).toContain('"createdBy.id" text')
    expect(entities.ddl.join('\n')).toContain('"lastUpdatedAt" timestamptz')
    expect(entities.ddl.join('\n')).toContain('"lastUpdatedBy.id" text')
  })

  test('normalizes field and named uniqueness constraints into unique indexes', () => {
    const entities = load({
      entities: [
        {
          fields: [
            { field: 'id', format: 'UUID' },
            { field: 'email', type: 'String', unique: true },
          ],
          name: 'User',
        },
        {
          constraints: [{
            description: 'Each user may only have one Membership per Campaign.',
            fields: ['userId', 'campaignId'],
            name: 'One Membership Per Campaign',
            type: 'Structural',
          }],
          fields: [
            { field: 'id', format: 'UUID' },
            { field: 'userId', target: 'User', type: 'Entity' },
            { field: 'campaignId', target: 'Campaign', type: 'Entity' },
          ],
          name: 'Membership',
        },
        { fields: [{ field: 'id', format: 'UUID' }], name: 'Campaign' },
      ],
    })
    expect(entities.entity('User')?.constraints).toMatchObject([{
      fields: ['email'],
      name: 'User email must be unique',
      type: 'Structural',
    }])
    expect(entities.entity('Membership')?.constraints).toMatchObject([{
      description: 'Each user may only have one Membership per Campaign.',
      fields: ['userId', 'campaignId'],
      name: 'One Membership Per Campaign',
      type: 'Structural',
    }])
    expect(entities.constraints).toHaveLength(2)
    const ddl = entities.ddl.join('\n')
    expect(ddl).toContain('create unique index if not exists "User_email_unique"')
    expect(ddl).toContain('create unique index if not exists "Membership_one_membership_per_campaign"')
    expect(ddl).toContain('("userId.id", "campaignId.id")')
  })

  test('normalizes named relationship uniqueness constraints', () => {
    const entities = load({
      entities: [
        { fields: [{ field: 'id', format: 'UUID' }], name: 'User' },
        { fields: [{ field: 'id', format: 'UUID' }], name: 'Campaign' },
      ],
      relationships: [{
        between: [
          { field: 'user', inverse: 'campaigns', target: 'User' },
          { field: 'campaign', inverse: 'members', target: 'Campaign' },
        ],
        constraints: [{
          description: 'Each user may join a campaign once.',
          fields: ['user', 'campaign'],
          name: 'Unique Membership',
          type: 'Structural',
        }],
        fields: [],
        name: 'Membership',
      }],
    })
    expect(entities.relationship('Membership')?.constraints).toMatchObject([{
      fields: ['user', 'campaign'],
      name: 'Unique Membership',
      type: 'Structural',
    }])
    expect(entities.ddl.join('\n')).toContain(
      'create unique index if not exists "Membership_unique_membership" on "Membership" ("user.id", "campaign.id")',
    )
  })

  test('normalizes validation constraints over transaction-final Graph state', () => {
    const definitions = load({
      entities: [{
        constraints: [{
          description: 'An optional revision belongs to the document owner.',
          name: 'consistentOwner',
          type: 'Validation',
          where: 'revision = null OR owner = revision.owner',
        }],
        fields: [
          { field: 'owner', target: 'Owner', type: 'Entity' },
          { field: 'revision', nullable: true, target: 'Revision', type: 'Entity' },
          { field: 'title', type: 'String' },
        ],
        name: 'Document',
      }, {
        fields: [{ field: 'owner', target: 'Owner', type: 'Entity' }],
        name: 'Revision',
      }, { fields: [], name: 'Owner' }],
    })
    const constraints = definitions.validationConstraints('Document')
    expect(constraints).toHaveLength(1)
    expect(constraints[0]).toMatchObject({
      name: 'consistentOwner',
      owner: 'Document',
      type: Constraint.Validation,
    })
    expect(constraints[0]?.where).toEqual({
      filters: [
        { field: 'revision', operator: Operator.Comparison.Equal, value: null },
        {
          field: 'owner',
          operator: Operator.Comparison.Equal,
          value: { $field: 'revision.owner' },
        },
      ],
      operator: Operator.Logical.Or,
    })
    expect(() => load({
      entities: [{
        constraints: [{ description: 'Missing.', name: 'missing', type: 'Validation' }],
        fields: [],
        name: 'Document',
      }],
    })).toThrow('must declare a non-empty where')
    expect(() => load({
      entities: [{
        constraints: [{
          description: 'Unknown.',
          name: 'unknown',
          type: 'Validation',
          where: 'missing = null',
        }],
        fields: [],
        name: 'Document',
      }],
    })).toThrow('has unknown field "missing"')
    expect(() => load({
      entities: [{
        constraints: [{
          description: 'Unknown reference.',
          name: 'unknownReference',
          type: 'Validation',
          where: 'owner = revision.missing',
        }],
        fields: [
          { field: 'owner', target: 'Owner', type: 'Entity' },
          { field: 'revision', nullable: true, target: 'Revision', type: 'Entity' },
        ],
        name: 'Document',
      }, {
        fields: [{ field: 'owner', target: 'Owner', type: 'Entity' }],
        name: 'Revision',
      }, { fields: [], name: 'Owner' }],
    })).toThrow('unknown field "missing"')
    expect(() => load({
      entities: [{
        constraints: [{
          description: 'Incompatible.',
          name: 'incompatible',
          type: 'Validation',
          where: 'revision.owner = title',
        }],
        fields: [
          { field: 'revision', nullable: true, target: 'Revision', type: 'Entity' },
          { field: 'title', type: 'String' },
        ],
        name: 'Document',
      }, {
        fields: [{ field: 'owner', target: 'Owner', type: 'Entity' }],
        name: 'Revision',
      }, { fields: [], name: 'Owner' }],
    })).toThrow('incompatible fields')
    expect(() => load({
      entities: [{
        constraints: [{
          description: 'Unknown.',
          name: 'duplicate',
          type: 'Validation',
          where: 'title = null',
        }],
        fields: [{ field: 'title', type: 'String' }],
        name: 'Document',
      }],
    })).not.toThrow()
  })

  test('rejects invalid uniqueness declarations', () => {
    const model = (fields: unknown[], constraints?: unknown[]) => ({
      entities: [{
        ...(constraints === undefined ? {} : { constraints }),
        fields,
        name: 'Thing',
      }],
    })
    expect(() => load(model([{ field: 'title', type: 'String', unique: false }])))
      .toThrow('unique must be true')
    expect(() => load(model([{ field: 'title', type: 'String' }], [{
      description: 'One title',
      fields: ['missing'],
      name: 'Missing Field',
      type: 'Structural',
    }]))).toThrow('unknown physical field "missing"')
    expect(() => load(model([{ field: 'title', type: 'String' }], [{
      description: 'Duplicate fields',
      fields: ['title', 'title'],
      name: 'Duplicate Fields',
      type: 'Structural',
    }]))).toThrow('fields must be distinct')
    expect(() => load(model([{ field: 'title', type: 'String' }], [{
      description: 'Wrong type',
      fields: ['title'],
      name: 'Wrong Type',
      type: 'Other',
    }]))).toThrow('type must be Structural')
  })

  test('accepts native scalar arrays and opaque JSON values', () => {
    const entities = load({
      entities: [{
        fields: [
          { field: 'id', format: 'UUID' },
          { field: 'tags', items: { type: 'String' }, type: 'Array' },
          { field: 'identities', items: { format: 'UUID', type: 'ID' }, type: 'Array' },
          { field: 'payload', type: 'JSON' },
        ],
        name: 'Document',
      }],
    })
    expect(entities.entity('Document')?.fields[1]).toEqual({
      items: { type: FieldType.String },
      name: 'tags',
      type: FieldType.Array,
    })
    expect(entities.entity('Document')?.fields[2]).toEqual({
      items: { format: 'UUID', type: FieldType.ID },
      name: 'identities',
      type: FieldType.Array,
    })
    expect(entities.entity('Document')?.fields[3]).toEqual({ name: 'payload', type: FieldType.JSON })
    expect(entities.ddl.join('\n')).toContain('"tags" text[] not null')
    expect(entities.ddl.join('\n')).toContain('"payload" jsonb not null')
  })

  test('derives reciprocal navigations from explicit Inverse declarations', () => {
    const entities = load({
      entities: [
        {
          fields: [
            { field: 'id', format: 'UUID' },
            {
              cardinality: 'Many',
              field: 'visits',
              inverse: 'pet',
              target: 'Visit',
              type: 'Inverse',
            },
          ],
          name: 'Pet',
        },
        {
          fields: [
            { field: 'id', format: 'Snowflake' },
            { field: 'pet', inverse: 'visits', target: 'Pet', type: 'Entity' },
          ],
          name: 'Visit',
        },
        {
          extends: 'Visit',
          fields: [{ field: 'notes', type: 'String' }],
          name: 'SpecialVisit',
        },
      ],
    })
    expect(entities.entity('Pet')?.collections).toMatchObject([{
      kind: 'inverse',
      name: 'visits',
      target: 'Visit',
    }])
    expect(entities.entity('Pet')?.fields.map(field => field.name)).toContain('visits')
    expect(entities.entity('Pet')?.effectiveFields.map(field => field.name)).not.toContain('visits')
    expect(entities.ddl.join('\n')).not.toContain('"visits"')
    expect(entities.ddl.join('\n')).toContain('Visit_pet_fk_idx')
  })

  test('derives effective inheritance from the required ontology fixture', () => {
    const entities = load(ontology)
    const user = entities.entity('User')
    const systemUser = entities.entity('SystemUser')

    expect(user).toMatchObject({ abstract: true, idFormat: 'UUID', parent: 'Entity' })
    expect(systemUser).toMatchObject({ abstract: false, extends: 'User', idFormat: 'UUID', parent: 'User' })
    expect(user?.fields).toEqual([
      { format: 'UUID', name: 'id', type: FieldType.ID },
      { name: 'email', type: FieldType.String },
      {
        cardinality: 'Many',
        inverse: 'manager',
        name: 'managedUsers',
        target: 'SystemUser',
        type: FieldType.Inverse,
      },
    ])
    expect(systemUser?.effectiveFields).toEqual([
      { format: 'UUID', name: 'id', owner: 'Entity', type: FieldType.ID },
      { name: 'name', owner: 'Entity', type: FieldType.String },
      { name: 'entity', owner: 'Entity', type: FieldType.String },
      { name: 'createdAt', nullable: true, owner: 'Entity', type: FieldType.Timestamp },
      {
        column: 'createdBy.id',
        name: 'createdBy',
        nullable: true,
        owner: 'Entity',
        target: 'User',
        type: FieldType.Entity,
      },
      { name: 'lastUpdatedAt', nullable: true, owner: 'Entity', type: FieldType.Timestamp },
      {
        column: 'lastUpdatedBy.id',
        name: 'lastUpdatedBy',
        nullable: true,
        owner: 'Entity',
        target: 'User',
        type: FieldType.Entity,
      },
      { name: 'email', owner: 'User', type: FieldType.String },
      { name: 'permissions', owner: 'SystemUser', type: FieldType.String },
      {
        column: 'manager.id',
        inverse: 'managedUsers',
        name: 'manager',
        owner: 'SystemUser',
        target: 'User',
        type: FieldType.Entity,
      },
    ])
    expect(user?.collections).toMatchObject([{ kind: 'inverse', name: 'managedUsers', target: 'SystemUser' }])
    expect(systemUser?.inverseFields.map(field => field.name)).toContain('managedUsers')
  })

  test('accepts empty fields for a standalone concrete entity', () => {
    const entities = load({ entities: [{ fields: [], name: 'Note' }] })
    const note = entities.entity('Note')

    expect(note?.abstract).toBe(false)
    expect(note?.idFormat).toBeUndefined()
    expect(note?.fields).toEqual([{ name: 'id', type: FieldType.ID }])
  })

  test('accepts every scalar type and derives concrete leaves', () => {
    const entities = load({
      entities: [{
        fields: [
          { field: 'active', type: 'Boolean' },
          { field: 'dueOn', type: 'Date' },
          { field: 'score', type: 'Number' },
          { field: 'title', type: 'String' },
          { field: 'publishedAt', type: 'Timestamp' },
        ],
        name: 'Note',
      }],
    })

    expect(entities.entity('Note')?.fields.map(field => field.type)).toEqual([
      FieldType.ID,
      FieldType.Boolean,
      FieldType.Date,
      FieldType.Number,
      FieldType.String,
      FieldType.Timestamp,
    ])
  })

  test('rejects obsolete and malformed vocabulary', () => {
    expect(() => load({
      entities: [{ abstract: true, fields: [], name: 'User' }],
    })).toThrow('unknown entity property "abstract"')
    expect(() => load({
      entities: [{ fields: [{ name: 'id', type: 'uuid' }], name: 'User' }],
    })).toThrow('field name must be a camelCase identifier')
    expect(() => load({
      entities: [{ fields: [{ field: 'id', primaryKey: true, type: 'uuid' }], name: 'User' }],
    })).toThrow('unknown field property "primaryKey"')
    expect(() => load({
      entities: [{ fields: [{ field: 'externalId', format: 'UUID', type: 'ID' }], name: 'User' }],
    })).toThrow('unsupported field type "ID"')
    expect(() => load({
      entities: [{ fields: [{ field: 'id' }], name: 'User' }],
    })).toThrow('must specify format UUID or Snowflake')
    expect(() => load({
      entities: [{ fields: [{ field: 'name', type: 'String' }], name: 'User' }],
    })).toThrow('reserved for the universal identity root')
    expect(() => load({
      entities: [{ fields: [{ field: 'entity', type: 'String' }], name: 'User' }],
    })).toThrow('reserved for the universal identity root')
    expect(() => load({
      entities: [{ fields: [{ field: 'createdAt', type: 'Timestamp' }], name: 'User' }],
    })).toThrow('reserved for the universal identity root')
    expect(() => load({
      entities: [{ fields: [{ field: 'createdBy', target: 'User', type: 'Entity' }], name: 'User' }],
    })).toThrow('reserved for the universal identity root')
  })

  test('rejects invalid ancestry and competing ownership', () => {
    expect(() => load({
      entities: [
        { fields: [], name: 'User' },
        { extends: 'Missing', fields: [], name: 'SystemUser' },
      ],
    })).toThrow('unknown parent entity "Missing"')
    expect(() => load({
      entities: [
        { fields: [], name: 'User' },
        { extends: 'Entity', fields: [], name: 'SystemUser' },
      ],
    })).toThrow('extends "Entity" is implicit')
    expect(() => load({
      entities: [
        { extends: 'Client', fields: [], name: 'User' },
        { extends: 'User', fields: [], name: 'Client' },
      ],
    })).toThrow('ancestry cycle')
    expect(() => load({
      entities: [
        { fields: [{ field: 'email', type: 'String' }], name: 'User' },
        { extends: 'User', fields: [{ field: 'email', type: 'String' }], name: 'SystemUser' },
      ],
    })).toThrow('field "SystemUser.email" is already owned by "User"')
    expect(() => load({
      entities: [
        { fields: [{ field: 'email', type: 'String' }], name: 'User' },
        {
          extends: 'User',
          fields: [{ field: 'manager', target: 'User', type: 'Entity' }],
          name: 'SystemUser',
        },
      ],
    })).not.toThrow()
  })

  test('narrows but never conflicts with inherited id formats', () => {
    const narrowed = load({
      entities: [
        { fields: [], name: 'Node' },
        { extends: 'Node', fields: [{ field: 'id', format: 'UUID' }], name: 'Leaf' },
        { extends: 'Leaf', fields: [], name: 'Tip' },
      ],
    })
    expect(narrowed.entity('Leaf')?.idFormat).toBe('UUID')
    expect(narrowed.entity('Tip')?.idFormat).toBe('UUID')

    expect(() => load({
      entities: [
        { fields: [{ field: 'id', format: 'Snowflake' }], name: 'Node' },
        { extends: 'Node', fields: [{ field: 'id', format: 'UUID' }], name: 'Leaf' },
      ],
    })).toThrow('id format conflict')
  })

  test('composes physical DDL for the required ontology', () => {
    const entities = load(ontology)

    expect(entities.ddl).toMatchSQL([
      ...rootDdl(['SystemUser', 'Client']),
      `create table "User" (
        "id" text primary key,
        "email" text not null,
        constraint "User_id_format_check" check (${identityExpression('id', 'UUID')})
      )`,
      `create table "SystemUser" (
        "id" text primary key,
        "permissions" text not null,
        "manager.id" text,
        constraint "SystemUser_id_format_check" check (${identityExpression('id', 'UUID')})
      )`,
      'create index if not exists "SystemUser_manager_fk_idx" on "SystemUser" ("manager.id")',
      `create table "Client" (
        "id" text primary key,
        "company" text not null,
        constraint "Client_id_format_check" check (${identityExpression('id', 'UUID')})
      )`,
      `alter table "Entity" add constraint "Entity_createdBy_fkey"
        foreign key ("createdBy.id") references "User" ("id")
        deferrable initially immediate`,
      `alter table "Entity" add constraint "Entity_lastUpdatedBy_fkey"
        foreign key ("lastUpdatedBy.id") references "User" ("id")
        deferrable initially immediate`,
      `alter table "User" add constraint "User_Entity_mti_fkey"
        foreign key ("id") references "Entity" ("id")
        deferrable initially immediate`,
      `alter table "SystemUser" add constraint "SystemUser_User_mti_fkey"
        foreign key ("id") references "User" ("id")
        deferrable initially immediate`,
      `alter table "Client" add constraint "Client_User_mti_fkey"
        foreign key ("id") references "User" ("id")
        deferrable initially immediate`,
      `alter table "SystemUser" add constraint "SystemUser_manager_fkey"
        foreign key ("manager.id") references "User" ("id")
        deferrable initially immediate`,
      ...lifecycleDdl(['SystemUser', 'Client'], ['User', 'SystemUser', 'Client']),
    ])
  })

  test('allows references to the universal Entity root', () => {
    const entities = load({
      entities: [{
        fields: [
          { field: 'id', format: 'UUID' },
          { field: 'favorite', target: 'Entity', type: 'Entity' },
        ],
        name: 'Selection',
      }],
    })

    expect(entities.entity('Selection')?.fields[1]).toMatchObject({
      column: 'favorite.id',
      target: 'Entity',
      type: FieldType.Entity,
    })
    expect(entities.ddl.join('\n')).toContain(
      'references "Entity" ("id") deferrable initially immediate',
    )
  })

  test('emits lowercase SQL keywords', () => {
    const sql = load(ontology).ddl.join('\n')
      .replaceAll("'INSERT'", '')
      .replaceAll("'UPDATE'", '')
    const keywords = [
      'ALTER', 'AND', 'CASE', 'CHECK', 'CONSTRAINT', 'CREATE', 'DEFERRABLE',
      'ELSE', 'END', 'FALSE', 'FOREIGN', 'GIN', 'IF', 'INDEX', 'INSERT', 'KEY',
      'NOT', 'NULL', 'ON', 'PRIMARY', 'REFERENCES', 'SELECT', 'TABLE', 'THEN',
      'TRUE', 'UNIQUE', 'UPDATE', 'USING', 'WHEN', 'WHERE',
    ]
    expect(sql).not.toMatch(new RegExp(`\\b(?:${keywords.join('|')})\\b`))
  })

  test('validates parsed and JSON documents through one entry point', () => {
    const document = {
      entities: [
        { fields: [{ field: 'email', type: 'String' }], name: 'User' },
        { fields: [], name: 'Note' },
      ],
    }
    const parsed = EntityDefinitions.fromDocument(document)
    const loaded = EntityDefinitions.load(JSON.stringify(document))
    expect(parsed.ddl).toEqual(loaded.ddl)
    expect(parsed.entities.map(entity => entity.name)).toEqual(loaded.entities.map(entity => entity.name))
  })

  test('exposes canonical ancestry and concrete descendant queries', () => {
    const definitions = load({
      entities: [
        { fields: [{ field: 'email', type: 'String' }], name: 'User' },
        { extends: 'User', fields: [], name: 'AdminUser' },
        { extends: 'User', fields: [], name: 'CustomerUser' },
        { fields: [], name: 'Note' },
      ],
    })
    expect(definitions.ancestry('AdminUser')).toEqual(['AdminUser', 'User', 'Entity'])
    expect(definitions.isA('AdminUser', 'User')).toBe(true)
    expect(definitions.isA('AdminUser', 'Entity')).toBe(true)
    expect(definitions.isA('User', 'AdminUser')).toBe(false)
    expect(definitions.concreteDescendants('User').map(entity => entity.name))
      .toEqual(['AdminUser', 'CustomerUser'])
    expect(definitions.concreteDescendants('Note').map(entity => entity.name)).toEqual(['Note'])
    expect(definitions.concreteDescendants('Entity').map(entity => entity.name))
      .toEqual(['AdminUser', 'CustomerUser', 'Note'])
    expect(() => definitions.ancestry('Missing')).toThrow('Unknown entity')
    expect(definitions.isA('Missing', 'Entity')).toBe(false)
    expect(() => definitions.concreteDescendants('Missing')).toThrow('Unknown entity')
  })

  test('rejects malformed entity documents and references', () => {
    expect(() => EntityDefinitions.load('{')).toThrow('Invalid entity JSON')
    expect(() => load({})).toThrow('entities must be a non-empty array')
    expect(() => load({ entities: [] })).toThrow('entities must be a non-empty array')
    expect(() => load({
      entities: [{ fields: [], name: 'note' }],
    })).toThrow('PascalCase')
    expect(() => load({
      entities: [{ fields: [], name: 'Entity' }],
    })).toThrow('reserved for the universal identity root')
    expect(() => load({
      entities: [{ fields: [], name: 'Reference' }],
    })).toThrow('reserved for generated contracts')
    expect(() => load({
      entities: [{ fields: [{ field: 'owner', target: 'Missing', type: 'Entity' }], name: 'Note' }],
    })).toThrow('unknown target entity "Missing"')
    expect(() => load({
      entities: [{ fields: [{ field: 'owner', target: 'Note', type: 'Entity' }], name: 'Note' }],
    })).not.toThrow()
  })

  test('normalizes named enum fields, descriptions, and typed physical checks', () => {
    const definitions = load({
      entities: [
        {
          fields: [
            { enum: 'AccessLevel', field: 'access', type: 'Enum' },
            { default: 'viewer', enum: 'AccessLevel', field: 'defaultAccess', nullable: true, type: 'Enum' },
          ],
          name: 'Document',
        },
        {
          fields: [{ enum: 'AccessLevel', field: 'access', type: 'Enum' }],
          name: 'Folder',
        },
      ],
      enums: {
        AccessLevel: {
          editor: 'Can edit resources.',
          owner: 'Can manage resources and membership.',
          viewer: 'Can view resources.',
        },
      },
    })
    const enumeration = definitions.enum('AccessLevel')
    expect(enumeration?.values).toEqual([
      { description: 'Can edit resources.', member: 'Editor', value: 'editor' },
      { description: 'Can manage resources and membership.', member: 'Owner', value: 'owner' },
      { description: 'Can view resources.', member: 'Viewer', value: 'viewer' },
    ])
    const access = definitions.entity('Document')?.fields.find(field => field.name === 'access')
    expect(access).toMatchObject({ enum: 'AccessLevel', name: 'access', type: FieldType.Enum })
    const ddl = definitions.ddl.join('\n')
    expect(ddl).toContain('"access" text not null')
    expect(ddl).toContain('"defaultAccess" text default \'viewer\'')
    expect(ddl).toContain(
      'constraint "Document_access_enum_check" check ' +
      '(("access" IS NULL OR "access" IN (\'editor\', \'owner\', \'viewer\')))',
    )
    expect(ddl).toContain(
      'constraint "Folder_access_enum_check" check ' +
      '(("access" IS NULL OR "access" IN (\'editor\', \'owner\', \'viewer\')))',
    )
  })

  test('keeps enum description edits out of physical DDL', () => {
    const build = (description: string) => load({
      entities: [{ fields: [{ enum: 'AccessLevel', field: 'access', type: 'Enum' }], name: 'Document' }],
      enums: { AccessLevel: { viewer: description } },
    })
    expect(build('Can view resources.').ddl).toEqual(build('Can read resources.').ddl)
  })

  test('rejects malformed enum declarations and references', () => {
    expect(() => load({
      entities: [{ fields: [], name: 'Document' }],
      enums: { AccessLevel: {} },
    })).toThrow('must declare at least one value')
    expect(() => load({
      entities: [{ fields: [], name: 'Document' }],
      enums: { AccessLevel: { viewer: '' } },
    })).toThrow('must have a non-empty description')
    expect(() => load({
      entities: [{ fields: [], name: 'Document' }],
      enums: { AccessLevel: { Viewer: 'Also view.', viewer: 'View.' } },
    })).toThrow('ambiguous member name')
    expect(() => load({
      entities: [{ fields: [], name: 'Document' }],
      enums: { accessLevel: { viewer: 'View.' } },
    })).toThrow('PascalCase')
    expect(() => load({
      entities: [{ fields: [{ enum: 'Missing', field: 'access', type: 'Enum' }], name: 'Document' }],
      enums: { AccessLevel: { viewer: 'View.' } },
    })).toThrow('references unknown enum "Missing"')
    expect(() => load({
      entities: [{ fields: [], name: 'AccessLevel' }],
      enums: { AccessLevel: { viewer: 'View.' } },
    })).toThrow('conflicts with an entity name')
    expect(() => load({
      entities: [{ fields: [], name: 'Document' }],
      enums: { Reference: { viewer: 'View.' } },
    })).toThrow('reserved for generated contracts')
    expect(() => load({
      entities: [{
        fields: [{ default: 'owner', enum: 'AccessLevel', field: 'access', type: 'Enum' }],
        name: 'Document',
      }],
      enums: { AccessLevel: { viewer: 'View.' } },
    })).toThrow('is not a value of enum "AccessLevel"')
    expect(() => load({
      entities: [{
        fields: [{ default: 'View.', enum: 'AccessLevel', field: 'access', type: 'Enum' }],
        name: 'Document',
      }],
      enums: { AccessLevel: { viewer: 'View.' } },
    })).toThrow('default "View." is not a value of enum "AccessLevel"')
  })

  test('accepts compatible descendant field contracts', () => {
    expect(() => load({
      entities: [
        { fields: [{ field: 'id', format: 'UUID' }], name: 'A' },
        { extends: 'A', fields: [{ field: 'foo', type: 'Number' }], name: 'B' },
        { extends: 'A', fields: [{ field: 'foo', type: 'Number' }], name: 'C' },
      ],
    })).not.toThrow()
    expect(() => load({
      entities: [
        { fields: [{ field: 'id', format: 'UUID' }], name: 'A' },
        { extends: 'A', fields: [{ field: 'foo', type: 'Number' }], name: 'B' },
        { extends: 'A', fields: [], name: 'C' },
      ],
    })).not.toThrow()
    expect(() => load({
      entities: [
        { fields: [{ field: 'foo', type: 'Number' }], name: 'Left' },
        { fields: [{ field: 'foo', type: 'String' }], name: 'Right' },
      ],
    })).not.toThrow()
    expect(() => load({
      entities: [
        { fields: [{ field: 'id', format: 'UUID' }], name: 'A' },
        { extends: 'A', fields: [{ default: 1, field: 'foo', type: 'Number' }], name: 'B' },
        { extends: 'A', fields: [{ default: 2, field: 'foo', type: 'Number' }], name: 'C' },
      ],
    })).not.toThrow()
    expect(() => load({
      entities: [
        { fields: [{ field: 'id', format: 'UUID' }], name: 'A' },
        { extends: 'A', fields: [{ field: 'foo', target: 'User', type: 'Entity' }], name: 'B' },
        {
          extends: 'A',
          fields: [{ field: 'foo', nullable: true, target: 'User', type: 'Entity' }],
          name: 'C',
        },
        { fields: [], name: 'User' },
      ],
    })).not.toThrow()
  })

  test('allows heterogeneous root id refinements but rejects authored ID format conflicts', () => {
    expect(() => load({
      entities: [
        { fields: [], name: 'A' },
        { extends: 'A', fields: [{ field: 'id', format: 'UUID' }], name: 'B' },
        { extends: 'A', fields: [{ field: 'id', format: 'Snowflake' }], name: 'C' },
      ],
    })).not.toThrow()
    expect(() => load({
      entities: [
        { fields: [{ field: 'id', format: 'UUID' }], name: 'A' },
        {
          extends: 'A',
          fields: [{ field: 'foo', items: { format: 'UUID', type: 'ID' }, type: 'Array' }],
          name: 'B',
        },
        {
          extends: 'A',
          fields: [{ field: 'foo', items: { format: 'Snowflake', type: 'ID' }, type: 'Array' }],
          name: 'C',
        },
      ],
    })).toThrow('incompatible field contract "foo" in hierarchy "A"')
  })

  test('rejects incompatible scalar, array, reference, and enum contracts', () => {
    const hierarchy = (bFields: readonly unknown[], cFields: readonly unknown[], extra: readonly unknown[] = []) => ({
      entities: [
        { fields: [{ field: 'id', format: 'UUID' }], name: 'A' },
        { extends: 'A', fields: bFields, name: 'B' },
        { extends: 'A', fields: cFields, name: 'C' },
        ...extra,
      ],
    })
    expect(() => load(hierarchy(
      [{ field: 'foo', type: 'Number' }],
      [{ field: 'foo', type: 'String' }],
    ))).toThrow('incompatible field contract "foo" in hierarchy "A"')
    expect(() => load(hierarchy(
      [{ field: 'foo', target: 'User', type: 'Entity' }],
      [{ field: 'foo', target: 'Workspace', type: 'Entity' }],
      [
        { fields: [], name: 'User' },
        { fields: [], name: 'Workspace' },
      ],
    ))).toThrow('incompatible field contract "foo" in hierarchy "A"')
    expect(() => load(hierarchy(
      [{ field: 'foo', nullable: false, target: 'User', type: 'Entity' }],
      [{ field: 'foo', target: 'User', type: 'Entity' }],
      [{ fields: [], name: 'User' }],
    ))).toThrow('incompatible field contract "foo" in hierarchy "A"')
    expect(() => load({
      entities: [
        { fields: [{ field: 'id', format: 'UUID' }], name: 'A' },
        { extends: 'A', fields: [{ field: 'foo', type: 'Number' }], name: 'B' },
        { extends: 'B', fields: [], name: 'D' },
        { extends: 'A', fields: [{ field: 'foo', type: 'String' }], name: 'C' },
      ],
    })).toThrow('incompatible field contract "foo" in hierarchy "A"')
    expect(() => load(hierarchy(
      [{ field: 'foo', items: { type: 'Number' }, type: 'Array' }],
      [{ field: 'foo', items: { type: 'String' }, type: 'Array' }],
    ))).toThrow('incompatible field contract "foo" in hierarchy "A"')
    expect(() => load(hierarchy(
      [{ field: 'foo', nullable: true, type: 'String' }],
      [{ field: 'foo', type: 'String' }],
    ))).toThrow('incompatible field contract "foo" in hierarchy "A"')
    expect(() => load(hierarchy(
      [{ field: 'foo', items: { format: 'UUID', type: 'ID' }, type: 'Array' }],
      [{ field: 'foo', items: { format: 'Snowflake', type: 'ID' }, type: 'Array' }],
    ))).toThrow('incompatible field contract "foo" in hierarchy "A"')
    expect(() => load({
      entities: [
        { fields: [{ field: 'id', format: 'UUID' }], name: 'A' },
        { extends: 'A', fields: [{ enum: 'First', field: 'foo', type: 'Enum' }], name: 'B' },
        { extends: 'A', fields: [{ enum: 'Second', field: 'foo', type: 'Enum' }], name: 'C' },
      ],
      enums: {
        First: { one: 'One.' },
        Second: { two: 'Two.' },
      },
    })).toThrow('incompatible field contract "foo" in hierarchy "A"')
  })

  test('accepts compatible sibling collections and rejects conflicting result targets', () => {
    const compatible = {
      entities: [
        { fields: [{ field: 'id', format: 'UUID' }], name: 'A' },
        {
          extends: 'A',
          fields: [{
            cardinality: 'Many',
            field: 'members',
            inverse: 'b',
            target: 'User',
            type: 'Inverse',
          }],
          name: 'B',
        },
        { extends: 'A', fields: [], name: 'C' },
        {
          fields: [
            { field: 'id', format: 'UUID' },
            { field: 'b', inverse: 'members', target: 'B', type: 'Entity' },
          ],
          name: 'User',
        },
      ],
      relationships: [{
        between: [
          { field: 'c', inverse: 'members', target: 'C' },
          { field: 'user', inverse: 'users', target: 'User' },
        ],
        fields: [],
        name: 'CMembership',
      }],
    }
    expect(() => load(compatible)).not.toThrow()
    expect(() => load({
      ...compatible,
      entities: [
        ...compatible.entities,
        { fields: [], name: 'Workspace' },
      ],
      relationships: [{
        between: [
          { field: 'c', inverse: 'members', target: 'C' },
          { field: 'workspace', inverse: 'memberships', target: 'Workspace' },
        ],
        fields: [],
        name: 'CWorkspaceMembership',
      }],
    })).toThrow('incompatible field contract "members" in hierarchy "A"')
  })

  test('rejects incompatible singular inverse contracts', () => {
    expect(() => load({
      entities: [
        { fields: [{ field: 'id', format: 'UUID' }], name: 'A' },
        {
          extends: 'A',
          fields: [{ cardinality: 'One', field: 'owner', inverse: 'b', target: 'User', type: 'Inverse' }],
          name: 'B',
        },
        {
          extends: 'A',
          fields: [{
            cardinality: 'One',
            field: 'owner',
            inverse: 'c',
            target: 'Workspace',
            type: 'Inverse',
          }],
          name: 'C',
        },
        {
          fields: [{ field: 'b', inverse: 'owner', target: 'B', type: 'Entity' }],
          name: 'User',
        },
        {
          fields: [{ field: 'c', inverse: 'owner', target: 'C', type: 'Entity' }],
          name: 'Workspace',
        },
      ],
    })).toThrow('incompatible field contract "owner" in hierarchy "A"')
  })
})
