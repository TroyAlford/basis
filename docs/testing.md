---
title: Testing & Visual Snapshots
---

# Testing & Visual Snapshots

Snapshot tests pin the rendered output of a component or an application page to a committed PNG. `basis/testing` exposes one async helper, `matchScreenshot(subject, hint?, options?)`, with the same shape as Bun's `toMatchSnapshot`: a missing snapshot is written, a changed snapshot throws (the diff is kept in memory and nothing is written to disk), and `--update-snapshots` (or `UPDATE_SNAPSHOTS=1`) rewrites it. The subject is a React element, a Playwright `Page`, or a `Locator`.

## Test lanes

A test file's suffix selects its lane. Bun's default discovery runs only `.test`; the screenshot and end-to-end lanes stay opt-in and run only when a command names their files explicitly.

| Suffix                                                  | Purpose                                                                                             | Default `bun test`? | Canonical command            |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------- | ---------------------------- |
| `*.test.ts` / `*.test.tsx` (including `*.dom.test.tsx`) | Pure model/store/server tests and mounted Basis component tests via `render`, `Simulate`, `waitFor` | Yes                 | `bun basis test unit`        |
| `*.screenshot.tsx` / `*.screenshot.ts`                  | Component-level visual-regression contracts via `matchScreenshot`; no application mount             | No                  | `bun basis test screenshots` |
| `*.e2e.ts` / `*.e2e.tsx`                                | Feature-level journeys in a real browser; may capture screenshots                                   | No                  | `bun basis test e2e`         |

The `.e2e` suffix contains the database, application, and transactional journey tests. The canonical CLI selects every file, runs the E2E lane from the Basis fixture root, and prepares the shared environment before Bun executes the tests. `bun basis test` without a subcommand runs all three lanes sequentially.

```sh
bun basis test
bun basis test unit
bun basis test screenshots
bun basis test e2e
```

Basis selects every regular file beneath the project root with a `.test`, `.screenshot`, or `.e2e` suffix (ts, tsx, js, jsx), skipping `node_modules`, `.git`, and `.basis`. Nested and root-level files are included, and paths with spaces are preserved. Do not add `[test].pathIgnorePatterns` or `--path-ignore-patterns`. The mandatory `[test] preload = ["basis/testing/bun"]` supplies the shared browser lifecycle and pruning; the install hook inserts it into an existing `[test]` section and rejects a conflicting preload. `BASIS_TEST_LANE` is internal to the Basis CLI and is not a consumer configuration option. Coverage is opt-in with `test:coverage`.

Basis recognizes all three lanes when it resolves the declaring test file, registers a test, and scopes orphan pruning. That recognition never makes a heavy lane a default test: Bun still discovers only `.test`.

Visual snapshots assert appearance; mounted component tests assert behavior; end-to-end journeys validate actual browser and integration boundaries.

A test-lane run is fast and deterministic because the expensive part — the browser — is paid for once and reused:

- one run-scoped Docker container serves Chromium for the run and is removed at teardown;
- exactly **one browser connection** serves every capture;
- component/JSX snapshots and `e2e()` visits share that one browser;
- the screenshot and E2E preload starts the runtime before test callbacks, never per file, test, assertion, visit, or component;
- the testing preload closes the browser and contexts once when the run ends and removes the container.

## Test registration and naming

Import `test`, `it`, and `describe` from `basis/testing` for any file that captures screenshots. Screenshot identity is resolved when the test is registered, from the declaring test file and the composed `describe` names:

```tsx
import { Editor } from './Editor'
import { matchScreenshot, describe, test } from 'basis/testing'

describe('Editor', () => {
  test('renders the selected state', async () => {
    await matchScreenshot(<Editor />)
  })
})
```

The `test` helpers support `.skip`, `.only`, `.serial`, and `.concurrent`; `describe` supports the same direct modifiers. These delegate to Bun, so `.only` is rejected when `CI` is true. Each registered callback runs with its own execution context and screenshot counters. Repeated captures are numbered automatically, and a hint keeps the existing `test-name: hint <n>` filename convention. A helper imported from a non-test file still belongs to the test file that declared the executing test.

All tests in a screenshot-producing file must use Basis registration so file completion is meaningful. Ordinary tests that never capture screenshots should import `test` directly from `bun:test`. Calling `matchScreenshot` outside a Basis test context throws without creating a PNG.

## Lifecycle

```mermaid
flowchart TD
    Run["One screenshot or E2E run"] --> First["Preload"]
    First --> Runtime["Process runtime + run-scoped Docker"]
    Runtime --> Container["One Docker container<br/>pinned Playwright image"]
    Container --> Server["playwright run-server<br/>published localhost port"]
    Server --> Browser["One browser<br/>chromium.connect(ws)"]
    Browser --> Component["Component / JSX captures<br/>one reused page, setContent per capture"]
    Browser --> Visit["Application captures<br/>browser.visit opens a fresh context per visit"]
    Component --> Compare["Compare with the committed PNG<br/>or write it when missing or updating"]
    Visit --> Compare
    Compare --> Teardown["Preload afterAll<br/>close browser; remove container"]
```

The runtime is memoised on `globalThis`, so every test file in the process resolves the same instance. There is no per-file, per-test, or per-capture browser startup; a run that never captures a screenshot never starts Docker at all.

## Component captures

`matchScreenshot(<Button>Save</Button>)` renders the element to a standalone document with `react-dom/server`, inlines Basis's component styles and default theme, and loads it into one reused page with `setContent`. Each capture replaces that page's document, so the page — and the browser behind it — is created once. Playwright round-trips are kept to a minimum: one `evaluate` that waits for fonts and measures the element, then one screenshot. Put these captures in `*.screenshot.tsx` and run them with `bun basis test screenshots`.

Components whose meaningful state only exists after mount — the resolved `Await`, a rendered `Mermaid` diagram, a placed `Tooltip` — are captured live through `browser.visit` in `visual.live.e2e.ts`. Everything else is a static element capture.

Basis owns the deterministic capture mechanics: loading the document, waiting for fonts, disabling animations, and capturing and comparing the image. It does not infer application readiness. For DOM state, wait with `waitFor`; for browser state, use the existing Playwright locator waits before calling `matchScreenshot`. There is no screenshot-specific polling or settling API.

## Application captures

Application journeys use the transactional `e2e()` registration. Basis prepares the shared in-process server, managed PostgreSQL service, and browser; each callback runs on the restricted application role inside one transaction that always rolls back:

```tsx
// Deck.e2e.ts
import { expect } from 'bun:test'
import { e2e, matchScreenshot } from 'basis/testing'

e2e('renders the application', async ({ browser, database, server }) => {
  await database.create('Note', { title: 'Draft' })
  expect((await server.request('/api/notes')).status).toBe(200)
  await browser.visit('/deck', async page => {
    await matchScreenshot(page.locator('.deck-builder'))
  })
})
```

`e2e(label, callback, options?)` exposes only `database`, `server`, and `browser`; database-only destructuring is valid. `database` is the canonical restricted app-role capability bound to the test transaction. `server.request(path, init?)` and `browser.visit(path, options?, fn)` carry an opaque execution association into the same borrowed transaction, so direct writes, HTTP responses, and browser pages observe one another. Every write rolls back when the callback settles. `actor` binds direct database work to a verified actor; it never overrides a verified request identity. Execution association is same-origin only. Browser stubs keep precedence; transactional visits fail closed on redirects rather than replaying or collapsing browser navigation. `server.request` uses manual redirect mode and returns the redirect response without following it or forwarding the association to another origin. Direct raw SQL keeps Bun's native SQL shape; use `database.tx` when raw SQL must be serialized with associated request work. Direct `database.sql` calls are sequential test work and must not overlap an active request. `server.request` and `browser.visit` are top-level test operations: they reject when invoked inside `database.tx` or another active savepoint so a request cannot wait on its own transaction. WebSocket and SSE execution are unsupported in this mode and fail closed.

## Compiling query SQL in tests

`compileEntityQuery(entities, entity, options)` returns the same compiled query that `database.query` executes, including `sql`, ordered `values`, and the row `hydrate` function. Use it when a test must assert generated SQL or replay the compiled statement directly against PostgreSQL; `database.entities` is the canonical definition set to pass. It is a compiler adapter for tests, not a second query API.

```ts
import { compileEntityQuery } from 'basis/testing'

const compiled = compileEntityQuery(database.entities, 'ConsumerNote', {
  fields: ['id', 'label'],
  where: { id: noteId },
})
expect(compiled.sql).toContain('WHERE')
const rows = await database.sql.unsafe(compiled.sql, compiled.values)
```

## Consumer database fixtures

`withDatabase` is the consumer database-only fixture exported by `basis/testing`. It acquires the run-scoped PostgreSQL fixture and runs one test transaction that always rolls back. Application journeys use `e2e()` so database, server, and browser share one transaction. Use it for ordinary data tests, custom Graphs, actor-scoped RLS, owner-run setup, savepoints, and expected failures. The public options are `graph` and `setup`; committed writes, owner-proof selection, fresh schemas, and internal entity definitions are not part of the consumer type and cannot be selected through `withDatabase`. Owner setup runs inside the same rollback transaction. Borrowed operations serialize sibling savepoint scopes on the shared transaction; await all work started inside a transaction scope before that scope completes. The callback exposes the canonical database vocabulary plus an explicit `database.asOwner` scope: it elevates only inside that callback, rejects nested elevation, blocks ordinary access while elevated, restores the restricted role afterward, and expires the returned owner capability when the scope settles. An elevation request does not block ordinary work already queued ahead of it; blocking begins when the owner scope actually acquires the transaction and ends after role restoration and savepoint settlement.

```ts
import { Graph } from 'basis/server'
import { withDatabase } from 'basis/testing'

const graph = new Graph({
  entities: [{
    fields: [{ field: 'id', format: 'UUID' }, { field: 'label', type: 'String' }],
    name: 'ConsumerNote',
  }],
})
const noteId = '00000000-0000-4000-8000-000000000001'

await withDatabase('consumer-note', null, async database => {
  expect(await database.query('ConsumerNote', { fields: ['id', 'label'] }))
    .toEqual([{ id: noteId, label: 'Example' }])
}, {
  graph,
  setup: async database => {
    await database.sql`
      INSERT INTO "Entity" ("id", "name", "entity")
      VALUES (${noteId}, 'ConsumerNote', 'ConsumerNote')
    `
    await database.sql`
      INSERT INTO "ConsumerNote" ("id", "label")
      VALUES (${noteId}, 'Example')
    `
  },
})
```

A custom Graph is installed once per exact Graph identity in a cached disposable schema with its RLS policies and grants. The owner-run `setup` callback executes before the fixed Basis restricted role is selected, so it can seed canonical users, Workspaces, and membership rows without weakening the policies. The callback then runs as the selected actor. `database.tx` uses savepoints; expected failures roll back to the savepoint, and the outer test transaction always rolls back. Its signature is the production `Database['tx']` contract: the callback returns `T | Promise<T>` and `database.tx` resolves with the actual awaited `T`, including ordinary resolved arrays.

Do not create a second database, schema, container, or committed-write path. Basis's own lifecycle and recovery proofs may use internal primitives, but those are not part of the consumer surface.

## Database isolation

Database E2E files run in the canonical `bun basis test e2e` lane from the fixture root. The database fixture still provisions the immutable seeded PostgreSQL image for server database tests, while transactional application journeys use the shared run-owned managed service. Do not add a separate database command or a second ordinary service.

```sh
bun basis test e2e
```

The image already contains the 500,000-row seeded dataset in its own data directory. It is pulled once per checksum and rebuilt only when the committed fixture inputs change. The ordinary fixture runs that image without a mounted data volume and removes the container at run teardown. The seeded proof runs in a transaction on the same database instance as every ordinary database test, sets the seeded schema transaction-locally for its queries, and never starts a second container.

The first run installs the canonical shared schema once and caches one migrated schema per exact entity-definition set. It also installs the single authorization schema and its deterministic seed rows; authorization tests reserve one transaction, switch to the restricted app role, and roll back, so no test starts a second server or database. Runs are run-scoped by default: the fixture makes exactly one cleanup decision and removes the container and its anonymous volume at the end; no test volume exists. Ordinary tests run inside one reserved transaction, set the cached schema transaction-locally, use savepoints for expected failures, and roll everything back whether the test succeeds or fails. DDL, data, `db.sql`, and entity-rooted `db.query` share that transaction. Basis's internal committed-transaction proofs may use a disposable unique schema and drop it in cleanup; consumer tests use `withDatabase` and always roll back. Reserved connections used outside a transaction reset `search_path` before they return to the pool. `BASIS_TEST_FIXTURE_ROOT` overrides the fixture directory.

### Database execution inventory

| Lane                 | Owner of PostgreSQL                         | Connection model                                                     | Destructive container work | Concurrency                   | Command                                              |
| -------------------- | ------------------------------------------- | -------------------------------------------------------------------- | -------------------------- | ----------------------------- | ---------------------------------------------------- |
| Unit and screenshots | No PostgreSQL                               | In-process; Playwright container for screenshots                     | No                         | Bun `--parallel` file workers | `bun basis test unit` / `bun basis test screenshots` |
| E2E                  | One managed service plus the seeded fixture | Shared application transaction; seeded database transaction; browser | No                         | Independent journeys          | `bun basis test e2e`                                 |

Every additional ordinary service is a regression. The database fixture starts the seeded container once and every database E2E file shares it. Transactional application journeys use their separate run-owned managed service.

### Golden SQL assertions

Server database tests assert complete SQL statements, not fragments. Register the test-only `toMatchSQL` matcher from `libraries/server/testing/toMatchSQL.ts`:

```ts
import { expect } from 'bun:test'
import { toMatchSQL } from '../testing/toMatchSQL'

expect.extend({ toMatchSQL })
expect(statement).toMatchSQL(`SELECT "id" FROM "Note" WHERE "id" = $1`)
```

The matcher normalizes only insignificant whitespace outside quoted text; quoting, keywords, operators, placeholders, and ordered statement arrays remain significant. Dollar-quoted string contents, backslash escapes in `E'…'` strings, and line/nested block comment text—including line-comment newlines—are preserved rather than normalized. Use complete golden statements for phased DDL and compiled queries, and assert ordered bind values separately from their SQL text.

## Retired legacy proofs and retained behavior

The final migration removes the old per-lane fixture and lifecycle files. Their meaningful assertions are retained at the canonical boundary:

| Removed proof                              | Retained coverage / disposition                                                                                                                                                                                                         |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.github/ci/basis-workflows.test.ts`       | `.github/ci/contract.test.ts`, `required-gate.test.ts`, and `impact-policy.test.ts` verify the canonical unit/E2E/docs jobs, required gate, pinned toolchain, and impact matrix.                                                        |
| `DatabaseFixture.e2e.ts`                   | `Mutation.e2e.ts`, `CollectionMutation.e2e.ts`, `Audit.e2e.ts`, `Authorization.e2e.ts`, and `CollectionBatchAuth.e2e.ts` retain actor isolation, borrowed savepoints, concurrent mutation rejection, nested rollback, and RLS coverage. |
| `DatabaseFixture.lifecycle.e2e.ts`         | The canonical preload and `e2eEnvironment.e2e.ts` own one run-scoped environment and one teardown; `Database.e2e.ts` retains shared-fixture lifecycle behavior.                                                                         |
| `DatabaseInstall.e2e.ts`                   | Canonical E2E startup/readiness and `ManagedPostgresService.test.ts` retain installation identity and connection behavior. Durable restart and source-credential mount are operator procedures, not ordinary E2E contracts.             |
| `PostgresOperations.e2e.ts`                | Backup/restore is retained as a managed-service operator procedure; ordinary Graph, migration, and rollback behavior remains in the database E2E suite.                                                                                 |
| `Readiness.e2e.ts`                         | `e2eEnvironment.e2e.ts` starts the prepared Server through `server.ready()` with the real artifact; `Server.test.ts` retains prepared-artifact and readiness rejection behavior.                                                        |
| `Release.e2e.ts`, `ReleaseRecovery.e2e.ts` | Candidate/cutover/restart recovery is a destructive managed-service operator procedure. Ordinary migration replay and failure isolation remain covered by `Migration.e2e.ts` and the canonical E2E fixture.                             |
| `application.e2e.ts`                       | `application.native-basic.e2e.ts` and `application.native-production.e2e.ts` retain served application, shared server, seeded navigation, and capture behavior.                                                                         |
| `application.hmr.e2e.ts`                   | `application.production-hmr.e2e.ts`, `application.production-hmr.isolated.e2e.ts`, and `application.workspace-hmr.e2e.ts` retain native HMR and isolated workspace behavior.                                                            |
| `application.lifecycle.test.ts`            | The native application fixtures retain boot-once, shared identity, environment separation, and lifecycle teardown behavior.                                                                                                             |
| `runtime.lifecycle.e2e.ts`                 | The screenshot/browser runtime tests retain one container, one browser connection, shared captures, and run-scoped teardown.                                                                                                            |

Do not resurrect obsolete command wrappers, alternate fixture registries, or per-lane application roots to reproduce removed implementation detail. Destructive managed-service recovery remains an explicit operator procedure when needed.

## Docker and determinism

Capture always runs in the pinned `mcr.microsoft.com/playwright:v<installed playwright>-noble` image, matching the installed Playwright version, so local development and CI render in the same browser. No host Chromium or operating-system libraries are needed — only a working Docker daemon. The runtime publishes the container's `run-server` to a random localhost port and connects once with `chromium.connect`, exposing the client's loopback so the containerised browser can reach the application server; the container is named from the installed Playwright version and the mounted Playwright runtime identity, and uses no host-network assumption.

The container is run-scoped: it uses a process-unique name and is removed at teardown. Browser contexts remain isolated per visit, and the component capture page remains reused within the process.

## Proving the contract

Visual runs start and remove one run-scoped container. Set `BASIS_SNAPSHOT_ACTIVITY_LOG` to a path to record runtime lifecycle events while debugging.

## Temp directories

The testing preload keeps `./.basis/tmp` as a stable project-local parent, then allocates one unique private root for each native preload/worker process, for example `./.basis/tmp/run-1234-a1b2c3`. `TMPDIR` / `TMP` / `TEMP` point at that private root, so `os.tmpdir()` — and therefore `mkdtemp`, any dependency, or any spawned child that uses it — writes inside this process's root. Nothing lands in the host's `/tmp`, and parallel workers never share disposable paths.

A fixture asks for a named directory with `tempDirectory(prefix)` from `basis/testing`. Names are deterministic inside the process's private root, normally the test's own name:

```ts
import { tempDirectory } from 'basis/testing'

const directory = tempDirectory('my-test') // ./.basis/tmp/run-<pid>-<random>/my-test
```

A second use of the same name in one process gets a numeric suffix (`my-test-2`). The stable parent and sibling process roots are never modified.

The run removes only this process's private root when it ends — success, failure, thrown error, or `SIGINT` / `SIGTERM` — after its child operations have settled. Container and volume cleanup is scoped to that exact root. The stable project parent and active sibling roots remain. An abandoned root left by a forcefully killed process is retained conservatively; Basis does not infer that the owner's descendants are gone, so remove such a root manually after confirming no process is using it. Another checkout is never in scope.

## Managed PostgreSQL in tests

Every Basis-managed PostgreSQL container and its named volume is labeled with the installation root that owns it (`basis.install`). That root lives under this process's private temp root, so every container belongs to exactly one process and one test fixture.

Teardown uses the scoped `reapInstallRoots` sweep only for this process's private root. A root abandoned by a forcefully killed process is not reclaimed automatically; remove its container and volume resources and the root manually after confirming they are unused.

## Updating snapshots

```sh
# Fast lane
bun test --update-snapshots

# A visual or end-to-end lane
UPDATE_SNAPSHOTS=1 bun basis test screenshots
UPDATE_SNAPSHOTS=1 bun basis test e2e

# Or set the environment variable for any lane
UPDATE_SNAPSHOTS=1 bun basis test screenshots
```

A committed baseline is only rewritten when the run explicitly updates. A failed or browser-less run never mutates a committed snapshot; a comparison failure writes nothing, and any legacy `.actual` / `.diff` artefacts from an older run are cleared on the next pass. Obsolete snapshots are pruned only while updating, only inside the originating test file's `__screenshots__` directory, and only when every registered test callback in that file completed successfully. Skipped, filtered, focused, or failed callbacks keep the file pending and prevent pruning. That contract is successful completion of registered callbacks; Basis deliberately does not reconstruct Bun's complete run outcome, hooks, retries, or scheduling.
