# Basis server architecture

Use this before changing server mutation, authorization, identity, database lifecycle, schema application, or generated definitions. The durable server documentation under `docs/server` owns the public contract; this document names the implementation owners an agent should extend.

## Mutation ownership

Mutation behavior is implemented by `libraries/server/source/Mutation.ts`. The canonical runtime surface is `mutationRunner` with `MutationDatabase`, `MutationLifecycle`, and the `create`, `edit`, `delete`, and `upsert` paths. Extend those paths instead of adding a second SQL writer, mutation runner, or mutation/transaction surface.

A `DatabaseTransaction` from `libraries/server/source/Database.ts` already carries the mutation surface created by `transactionWithMutations`. Use that existing surface for transaction-scoped mutations; do not instantiate another `mutationRunner` inside a mutation-aware transaction.

## Identity ownership

User, provider, and role lifecycle belongs to `Authorization` in `libraries/server/source/Authorization.ts`. Its `resolve`, `bootstrap`, `enrollIdentity`, `can`, `assignRole`, `removeRole`, `revokeIdentity`, and `effective` methods are the existing identity boundary.

Application Graph grants authorize actions; they do not define intrinsic User identity lifecycle. Do not add a parallel policy evaluator, privileged identity handoff, trigger-based lifecycle path, or second identity store.

## Schema ownership

Schema changes use the DDL planning and application path in `libraries/server/source/Schema.ts`: `introspect`, `plan`, the migration types, and the migration apply and readiness flow. `DatabaseInstall.e2e.ts` and `Schema.e2e.ts` show the existing installation and planning contract.

Do not introduce a parallel database installation, bootstrap, or migration mechanism.

## Generated definitions

Entity and field definitions are canonical in `libraries/server/source/EntityDefinitions.ts`, together with `CanonicalData.ts`, `FieldType.ts`, and the physical model in `Schema.ts`. Generated SQL, projections, and intrinsic fields derive from those definitions. Do not maintain a parallel hard-coded field or column inventory.

## Test idioms

For deterministic generated SQL, use the complete-statement matcher `toMatchSQL` from `libraries/server/testing/toMatchSQL.ts`. `FlatCollection.expected.sql` and `FlatFilteredCollection.expected.sql` are complete fixtures. Do not replace a complete SQL assertion with a series of `toContain` fragment checks.

Inspect `Mutation.test.ts`, `Mutation.e2e.ts`, `Schema.test.ts`, `Schema.e2e.ts`, `Migration.e2e.ts`, `Authorization.e2e.ts`, and `Database.test.ts` before changing the corresponding behavior. Follow the nearest test's fixture and assertion idiom.
