# Basis implementation idioms

When modifying an existing subsystem, first find the nearest implementation of the same responsibility, read its tests, and match its public/internal boundary and test idiom. The durable documentation owns invariants; these examples show the current implementation idiom.

## Mutation SQL generation

`Mutation.test.ts:136-148` compares the complete ordered INSERT statement list. `SQL.test.ts:970-998` uses `toMatchSQL` plus ordered bindings for a complete query. `CollectionPlanning.test.ts:280-287` uses `toMatchIndented` with `FlatCollection.expected.sql`.

## DDL and schema generation

Inspect `Schema.test.ts` for complete plan operations and drift assertions; `ServerDatabase.e2e.ts` proves the startup release lifecycle. Use the `DDL.plan` and `DDL.review` outputs as complete structures rather than fragment checks.

## Migration behavior

`ServerDatabase.e2e.ts` is the startup release lifecycle proof. Use `Release.test.ts` and `Schema.test.ts` for planner, verification, and readiness internals, and reuse those existing DDL fixtures rather than testing migration mechanics through the server.

## Authorization and identity

Inspect `libraries/server/source/Authorization.e2e.ts`, `CreateAuthorization.e2e.ts`, `MutationAuthorization.e2e.ts`, and `RelationshipAuthorization.e2e.ts`.

## Transaction mutation

`Mutation.e2e.ts:563-588` shows an already mutation-aware transaction using `sql.create`, `sql.edit`, `sql.delete`, and `sql.upsert`. The raw-client setup at lines 510-560 is not a pattern for wrapping a managed transaction again. `CollectionMutation.e2e.ts` shows relationship and collection mutations through the bound client.

## Complete generated output

Use the exact existing matchers: `toMatchSQL` for complete SQL plus ordered bindings (`SQL.test.ts:970-998`), `toMatchIndented` for the checked-in `FlatCollection.expected.sql` fixture (`CollectionPlanning.test.ts:280-287`) and `FlatFilteredCollection.expected.sql` fixture (`CollectionFilterContract.e2e.ts:158`), and complete ordered statement lists for mutation writes (`Mutation.test.ts:136-148`).

Fragment assertions are appropriate only when the test intentionally verifies one independent fragment, not the complete deterministic artifact. Keep independent assertions for independent invariants.
