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

Each lane has one centrally owned timeout budget: `5_000`ms for the fast unit lane and `30_000`ms for the screenshot and E2E lanes. The budget is a ceiling, not a per-lane default: a test must remain within the ceiling and cannot enlarge it from a test file. The unit lane keeps Bun's parallel execution and its tight budget. `basis compliance` enforces the same budgets, including for `test`, `it`, and `e2e` imported from `basis/testing` through named, aliased, or namespace imports.

`waitFor` owns its condition-wait budget. Do not pass a `timeout` option; Basis uses its fixed budget, ignores any legacy value, and reports the declaring consumer call site when the condition cannot be established. A timeout names the condition's call site rather than Basis's timer, so a slow or failing condition is diagnosable without extending the wait.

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

The runtime is memoised on `globalThis`, so every test file in the process resolves the same instance. There is no per-file, per-test, or per-capture browser startup; database-only E2E runs use PostgreSQL without starting Playwright.

## Component captures

`matchScreenshot(<Button>Save</Button>)` renders the element to a standalone document with `react-dom/server`, inlines Basis's component styles and default theme, and loads it into one reused page with `setContent`. Each capture replaces that page's document, so the page — and the browser behind it — is created once. Playwright round-trips are kept to a minimum: one `evaluate` that waits for fonts and measures the element, then one screenshot. Put these captures in `*.screenshot.tsx` and run them with `bun basis test screenshots`.

Components whose meaningful state only exists after mount — the resolved `Await`, a rendered `Mermaid` diagram, a placed `Tooltip` — are captured live through `browser.visit` in `visual.live.e2e.ts`. Everything else is a static element capture.

Basis owns the deterministic capture mechanics: loading the document, waiting for fonts, disabling animations, and capturing and comparing the image. It does not infer application readiness. For DOM state, wait with `waitFor`; for browser state, use the existing Playwright locator waits before calling `matchScreenshot`. There is no screenshot-specific polling or settling API.

## Application captures

Application journeys use the transactional `e2e()` registration. Basis prepares the shared in-process server, and managed PostgreSQL service. The first browser access prepares the shared browser. Each callback runs on the restricted application role inside one transaction that always rolls back:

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

`e2e(label, callback, options?)` exposes only `database`, `server`, and `browser`; database-only destructuring is valid. `database` is the canonical restricted app-role capability bound to the test transaction. `server.request(path, init?)` and `browser.visit(path, options?, fn)` carry an opaque execution association into the same borrowed transaction, so direct writes, HTTP responses, and browser pages observe one another. Every write rolls back when the callback settles. `actor` binds direct database work to a verified actor; it never overrides a verified request identity. Execution association is same-origin only. Browser stubs keep precedence. Transactional visits follow Basis's own same-origin asset-version redirects through the real application server, carrying the association on every hop; application redirects, cross-origin targets, path changes, and redirect loops fail closed rather than replaying or collapsing browser navigation. `server.request` uses manual redirect mode and returns the redirect response without following it or forwarding the association to another origin. Direct raw SQL keeps Bun's native SQL shape; use `database.tx` when raw SQL must be serialized with associated request work. Direct `database.sql` calls are sequential test work and must not overlap an active request. `server.request` and `browser.visit` are top-level test operations: they reject when invoked inside `database.tx` or another active savepoint so a request cannot wait on its own transaction. WebSocket and SSE execution are unsupported in this mode and fail closed.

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

## Database-only internal proofs

Application journeys use `e2e()` and destructure `database` from the shared registered context. The generic E2E preload applies the application's reviewed migration chain and starts its application. Basis's own fixture root provides `testing/e2e/release.ts`, which generates the disposable application's reviewed artifacts at runtime through `DDL.introspect`/`plan`/`review`, and `testing/e2e/seed.ts`, which inserts the deterministic reference dataset once. Neither the reference Graph, release definition, generated artifacts, nor seed is part of the generic consumer preload.

The Basis E2E fixture has exactly one application Graph (`testing/e2e/graph.ts`), one authored release definition (`testing/e2e/release.ts`), and one seed (`testing/e2e/seed.ts`). Generated `0001`/`0002` artifacts and their manifest are serialized into the run-scoped temporary directory, then loaded and applied through the normal application-model/readiness path. They are not committed. There is no cached per-definition schema, on-demand query-plan dataset, alternate fixture, or per-test schema installation. A feature test must not construct a Graph, install a schema, seed prerequisites, assign roles, or start another server or database.

### Generated fixture artifacts

Commit the authored intent: the canonical Graph, the minimal release-version difference and explicit data-migration SQL, deterministic seed source, and authored golden SQL expectations. Do not commit generated migration JSON, manifests, or expected physical-schema snapshots for a disposable test application. Those are derived at runtime, serialized into the run-scoped temporary directory, and consumed through the normal release loading and readiness path.

The production application model remains a pure Graph and explicit migration-directory loader. Only the E2E preparation layer owns the disposable fallback: a present committed `migrations/manifest.json` always wins and is validated normally; only when it is absent may E2E import the application root's `release.ts`, generate into a run-scoped directory, and pass that directory explicitly to the loader.

Production application migration history is different: its independent historical identity is part of the contract, so it remains committed. A deliberately small historical compatibility artifact may also be committed when a specific compatibility test requires it.

## Database isolation

Database E2E files run in the canonical `bun basis test e2e` lane from the fixture root. Ordinary database and application tests use the one run-owned managed service and one borrowed rollback transaction per test. Do not add a separate database command, a second ordinary service, or a competing fixture.

```sh
bun basis test e2e
```

Runs are run-scoped: the fixture makes one cleanup decision and removes the container and its anonymous volume at the end; no test volume exists. Ordinary tests run inside the prepared shared transaction, use the restricted application role and actor registration, use savepoints for expected failures, and roll everything back whether the test succeeds or fails. Direct writes, `database.sql`, and entity-rooted `database.query` share that transaction.

Genuine internal proofs for actual commit visibility, DDL drift, or generated-model compilation may use `preparedE2E().ownerDatabase.tx` and explicit transaction/schema scope with cleanup. Those proofs own their distinct boundary directly; they do not introduce a general fixture, context wrapper, schema registry, or implicit owner selection.

### Database execution inventory

| Lane                 | Owner of PostgreSQL        | Connection model                                                                     | Destructive container work | Concurrency                   | Command                                              |
| -------------------- | -------------------------- | ------------------------------------------------------------------------------------ | -------------------------- | ----------------------------- | ---------------------------------------------------- |
| Unit and screenshots | No PostgreSQL              | In-process; Playwright container for screenshots                                     | No                         | Bun `--parallel` file workers | `bun basis test unit` / `bun basis test screenshots` |
| E2E                  | One shared managed service | One borrowed rollback transaction per feature test; seeded reference schema; browser on demand | No                         | Independent journeys          | `bun basis test e2e`                                 |

Every additional ordinary service is a regression. One shared managed service serves the canonical reference application and its feature E2E tests.

### Golden SQL assertions

Server database tests assert complete SQL statements, not fragments. Register the test-only `toMatchSQL` matcher from `libraries/server/testing/toMatchSQL.ts`:

```ts
import { expect } from 'bun:test'
import { toMatchSQL } from '../testing/toMatchSQL'

expect.extend({ toMatchSQL })
expect(statement).toMatchSQL(`SELECT "id" FROM "Note" WHERE "id" = $1`)
```

The matcher normalizes only insignificant whitespace outside quoted text; quoting, keywords, operators, placeholders, and ordered statement arrays remain significant. Dollar-quoted string contents, backslash escapes in `E'…'` strings, and line/nested block comment text—including line-comment newlines—are preserved rather than normalized. Use complete golden statements for phased DDL and compiled queries, and assert ordered bind values separately from their SQL text.

## Canonical E2E coverage

The old per-lane fixture, specialized proof wrapper, and historical database feature suites are deleted. They are not retained under renamed files or compatibility wrappers.

The shared `e2eEnvironment.e2e.ts` owns the infrastructure proof for one prepared service, reviewed migration replay, deterministic seed load, the migration-exclusive `chain-applied` Label, direct/HTTP/browser execution association, actor isolation, rollback, failure recovery, server/browser lifecycle, application-role search path, and independent committed-transaction visibility through the prepared owner pool.

Feature coverage against the canonical reference application is organized as `Query.e2e.ts`, `Collection.e2e.ts`, `Mutation.e2e.ts`, `Authorization.e2e.ts`, `Validation.e2e.ts`, and `Audit.e2e.ts`.

Deferred contracts remain explicit: variable generated-model/DDL proofs, identity enrollment, revoked-identity API behavior, and hard deletion of federated seeded Users. They are not represented by another fixture or by test-local provisioning.

Tests must reuse the shared `e2e()` registration and seeded rows. Do not resurrect obsolete command wrappers, alternate fixture registries, per-test schemas, or per-lane application roots to reproduce removed implementation detail. Third-party Docker/PostgreSQL mechanics are not Basis test contracts.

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
