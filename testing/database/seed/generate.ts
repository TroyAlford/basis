import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { EntityDefinitions } from '../../../libraries/server/source/EntityDefinitions'

/** The deterministic model used by the query-plan fixture. */
const seedEntities = EntityDefinitions.load(JSON.stringify({
  entities: [
    {
      fields: [
        { field: 'id', format: 'Snowflake' },
        { field: 'nickname', type: 'String' },
      ],
      name: 'Pet',
    },
    {
      extends: 'Pet',
      fields: [{ field: 'breed', type: 'String' }],
      name: 'Dog',
    },
    {
      extends: 'Pet',
      fields: [{ field: 'indoor', type: 'Boolean' }],
      name: 'Cat',
    },
  ],
}))

const ROWS = 20000

const deferred = (statement: string): boolean => (
  /^create (?:unique )?index\b/i.test(statement.trim())
  || /^create (?:constraint )?trigger\b/i.test(statement.trim())
)
const immediate = seedEntities.ddl.filter(statement => !deferred(statement))
  .map(statement => `${statement};`).join('\n')
const afterLoad = seedEntities.ddl.filter(deferred)
  .map(statement => `${statement};`).join('\n')
const sql = `begin;

create schema if not exists basis_seed;
set local search_path to basis_seed;

${immediate}

insert into "Entity" ("id", "name", "entity")
select value::text,
  'pet-' || lpad(value::text, 6, '0'),
  case when value % 2 = 0 then 'Dog' else 'Cat' end
from generate_series(1, ${ROWS}) as series(value);

insert into "Pet" ("id", "nickname")
select value::text, 'pet-' || value
from generate_series(1, ${ROWS}) as series(value);

insert into "Dog" ("id", "breed")
select value::text, 'breed'
from generate_series(2, ${ROWS}, 2) as series(value);

insert into "Cat" ("id", "indoor")
select value::text, true
from generate_series(1, ${ROWS - 1}, 2) as series(value);

${afterLoad}

analyze "Entity";
analyze "Pet";
analyze "Dog";
analyze "Cat";

commit;
`

writeFileSync(join(import.meta.dir, 'seed.sql'), sql)
