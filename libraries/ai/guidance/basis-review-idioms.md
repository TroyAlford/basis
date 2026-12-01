# Basis implementation idioms

When modifying an existing subsystem, first find the nearest implementation of the same responsibility, read its tests, and match its public/internal boundary and test idiom. The durable documentation owns invariants; these examples show the current implementation idiom.

## Mutation SQL generation

Inspect `libraries/server/source/Mutation.test.ts`, `Mutation.e2e.ts`, and `CollectionMutation.e2e.ts`, then use the complete-statement matcher in `libraries/server/testing/toMatchSQL.ts`.

## DDL and schema generation

Inspect `libraries/server/source/Schema.test.ts`, `Schema.e2e.ts`, and `DatabaseInstall.e2e.ts`.

## Migration behavior

Inspect `libraries/server/source/Migration.e2e.ts` and `DatabaseFixture.lifecycle.e2e.ts`.

## Authorization and identity

Inspect `libraries/server/source/Authorization.e2e.ts`, `CreateAuthorization.e2e.ts`, `MutationAuthorization.e2e.ts`, and `RelationshipAuthorization.e2e.ts`.

## Transaction mutation

Inspect `libraries/server/source/Database.test.ts`, `Database.e2e.ts`, and `CollectionMutation.e2e.ts`.

## Complete generated output

Use `toMatchSQL` with complete expected statements and the checked-in `.expected.sql` fixtures. Fragment assertions are appropriate only when the test intentionally verifies one independent fragment, not the complete deterministic artifact.
