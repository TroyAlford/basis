# Basis server architecture

Use this before changing server mutation, authorization, identity, database lifecycle, schema application, or generated definitions. The durable server documentation under `docs/server` owns the public contract; this document names the implementation owners an agent should extend. Test examples live in the companion `basis-review-idioms` guidance.

## Mutation ownership

Mutation behavior is implemented by `libraries/server/source/Mutation.ts`. The canonical edit path runs from `mutationRunner` through `applyTarget` to `writeKeyedIdentities`. The keyed writer folds shared assignments and uses `keyedPopulation` for the same ordinal correspondence as locks and deletes. `authorizeTarget` probes PostgreSQL through that writer. `insertStatement` and `valueFragment` are the existing INSERT and binding owners, and `selectMatches` and `selectRelationshipMatches` delegate selection to the existing polymorphic and relationship-root compilers rather than reimplementing filters.

A `DatabaseTransaction` produced by `transactionWithMutations` in `libraries/server/source/Database.ts` — the surface `Database.tx` exposes — already carries `create`, `edit`, `delete`, and `upsert`. Inside an already mutation-aware transaction, call `sql.create`, `sql.edit`, `sql.delete`, and `sql.upsert`; do not wrap the managed transaction in another `mutationRunner`. `Mutation.e2e.ts` shows the bound-client example at lines 563-588; the raw-client setup at lines 510-560 is not a pattern for wrapping a managed transaction again.

Extend the existing mutation paths instead of adding a second SQL writer, mutation runner, or mutation/transaction surface.

## Identity ownership

User, provider, and role lifecycle belongs to `Authorization` in `libraries/server/source/Authorization.ts`. Its `resolve`, `bootstrap`, `enrollIdentity`, `can`, `assignRole`, `removeRole`, `revokeIdentity`, and `effective` methods are the existing identity boundary. Canonical `User`, `Role`, and `UserRole` data is digested by `CanonicalData.ts`; that digest is identity data, not a generated-definition source.

Application Graph grants authorize actions; they do not define intrinsic User identity lifecycle. Do not add a parallel policy evaluator, privileged identity handoff, trigger-based lifecycle path, or second identity store.

## Schema ownership

Schema changes use the existing DDL surface in `libraries/server/source/Schema.ts`: `DDL.introspect`, `DDL.plan`, `DDL.review`, `DDL.apply`, and `DDL.readiness`. Ordinary Graph-backed `Server.start()` resolves `ApplicationModel`, acquires the installation lease backed by the existing release lock, and invokes `DatabaseRelease` before `Database.connect`; the coordinator owns planning, backup, candidate verification, promotion, and recovery, while the server retains the lease through serving and pool teardown. Standalone `DatabaseRelease.apply()` acquires the same lock and rejects an active runtime owner. `ServerDatabase.e2e.ts` is the startup lifecycle proof, while `Release.test.ts` and `Schema.test.ts` cover planning, ownership, verification, and readiness internals.

Do not introduce a parallel database installation, bootstrap, or migration mechanism.

## Generated definitions

Entity and field definitions are canonical in `libraries/server/source/EntityDefinitions.ts`, together with the shared scalar field contract in `libraries/utilities/query/FieldType.ts` and `ScalarField.ts` and the physical model in `Schema.ts`. Generated SQL, projections, and intrinsic fields derive from those definitions. Do not maintain a parallel hard-coded field or column inventory.
