# Basis testing

The single test surface for Basis and its consumers: DOM component testing with the shared `render`, `Simulate`, and `waitFor` helpers, the `matchScreenshot` visual helper, and browser-backed screenshot and end-to-end lanes.

## Setup

Add the preload to the consumer's `bunfig.toml`:

```toml
[test]
preload = ["basis/testing/bun"]
```

It registers happy-dom, every matcher, and the shared browser lifecycle. A plain `bun test` runs the fast test lane; the screenshot and end-to-end lanes run only when their command names them.

## Test lanes

A test file's suffix selects its lane. Bun's default discovery runs only `.test`, so cheap model, DOM, and mounted-component tests stay in the fast command; screenshot and end-to-end lanes stay opt-in. Basis recognizes every lane for declaring-file attribution, test registration, and snapshot pruning — it does not make an expensive lane a default test.

| Suffix                                                  | Purpose                                                                                             | Default `bun test`? | Canonical command            |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------- | ---------------------------- |
| `*.test.ts` / `*.test.tsx` (including `*.dom.test.tsx`) | Pure model/store/server tests and mounted Basis component tests via `render`, `Simulate`, `waitFor` | Yes                 | `bun basis test unit`        |
| `*.screenshot.tsx` / `*.screenshot.ts`                  | Component-level visual contracts via `matchScreenshot`; no application mount                        | No                  | `bun basis test screenshots` |
| `*.e2e.ts` / `*.e2e.tsx`                                | Feature-level journeys in a real browser; may capture screenshots                                   | No                  | `bun basis test e2e`         |

The canonical commands are:

```sh
bun basis test
bun basis test unit
bun basis test screenshots
bun basis test e2e
```

Basis selects every regular file beneath the project root with a `.test`, `.screenshot`, or `.e2e` suffix (ts, tsx, js, jsx), skipping `node_modules`, `.git`, and `.basis`. Nested and root-level files are included, and paths with spaces are preserved. Do not add `[test].pathIgnorePatterns` or `--path-ignore-patterns`. The mandatory `[test] preload = ["basis/testing/bun"]` supplies the shared browser lifecycle and pruning; the install hook inserts it into an existing `[test]` section and fails on a conflicting preload. `BASIS_TEST_LANE` is internal to the Basis CLI and is not a consumer configuration option. Coverage is opt-in with `test:coverage`.

Visual snapshots assert appearance; mounted component tests assert behavior; end-to-end journeys validate actual browser and integration boundaries.

Visual snapshots capture Chromium inside Docker. Install Docker and make sure the daemon is running before `bun basis test screenshots` or `bun basis test e2e`; the preload starts one pinned `mcr.microsoft.com/playwright` container before test callbacks and never launches a host browser. Ordinary `bun basis test unit` runs do not start the browser.

## Temp directories

The preload keeps `./.basis/tmp` as a stable project parent and allocates one private temp root per native preload/worker process. It points `TMPDIR` / `TMP` / `TEMP` at that private root, so `os.tmpdir()` — and therefore `mkdtemp`, any dependency that calls it, and any spawned child — writes inside the process's own root. The preload removes only its private root when the run ends, including on a failed test, a thrown error, or `SIGINT` / `SIGTERM`. Active sibling roots and the stable parent remain untouched. Roots left by forcefully killed processes are retained conservatively and must be removed manually after confirming no process is using them; Basis does not infer descendant lifetime from the parent PID alone.

For a fixture that wants a named directory, `tempDirectory(prefix)` is the explicit primitive:

```ts
import { tempDirectory } from 'basis/testing'

const directory = tempDirectory('my-fixture')
```

It creates a fresh directory under the same isolated root, so plain `mkdtemp(os.tmpdir())` and `tempDirectory` are cleaned up alike. The optional second `base` argument places the run root under a different directory, for the rare fixture a tool resolves only below the working tree; a base the run created is removed again once empty.

## DOM testing

```tsx
import { render } from 'basis/testing'

const { find, instance, node } = await render(<Button>Save</Button>)
```

`render`, `Simulate`, and `waitFor` are available from `basis/testing`.

## Formatted indented text

`toMatchIndented` compares two blocks after removing each block's common baseline indentation. It normalizes CRLF, ignores leading and trailing blank lines, trims trailing whitespace, and preserves relative indentation and internal spacing. It is a general text comparator, not a SQL parser. The `basis/testing/bun` preload registers it:

```ts
const rendered = ['SELECT id', 'FROM widgets'].join('\n')
expect(rendered).toMatchIndented(`
  SELECT id
  FROM widgets
`)
```

Use whole-string assertions with this matcher instead of checking fragments, so the expected block stays readable while the comparison remains exact.

## Visual snapshots

```tsx
// Button.screenshot.tsx
import { Button } from 'basis/react'
import { matchScreenshot, test } from 'basis/testing'

test('renders a button', async () => {
  await matchScreenshot(<Button>Save</Button>)
})
```

Visual captures live in `*.screenshot.tsx` (or `*.screenshot.ts`) and are not discovered by the default `bun test`; run `bun basis test screenshots` (or name the file explicitly) to capture or compare them. Mounted component tests that assert behavior stay in `*.test.tsx`, where the fast command discovers them.

`matchScreenshot(subject, hint?, options?)` is a plain async function that callers await directly. It accepts a React element, a Playwright `Page`, or a `Locator`. A React element is rendered to HTML, the component styles and the default theme are inlined, and the capture is cropped to the rendered content; a page is captured at its viewport and a locator at its element box.

Element captures share one deterministically configured page — each capture replaces the document — and each capture keeps its Playwright round-trips to the minimum (wait for fonts and measure in one `evaluate`, then screenshot). Application `visit`s still open a fresh browser context per visit, so app and element captures stay isolated where it matters without paying for a new context per screenshot. Both paths share the same runtime: one run-scoped Docker container and one browser connection, opened during preload. The container is removed at teardown.

Basis owns the capture mechanics but not application readiness. Wait for DOM state with `waitFor`, or use the existing Playwright locator waits for browser state, before calling `matchScreenshot`. There is no screenshot-specific polling or settling API. Either way it mirrors `toMatchSnapshot`:

- no snapshot exists → the capture is written and the call resolves;
- a snapshot exists → a new capture is compared; a mismatch throws with the diff kept in memory and writes nothing to disk;
- `--update-snapshots` (or `UPDATE_SNAPSHOTS=1`) rewrites the snapshot.

A committed baseline is **never** modified or deleted unless the run explicitly updates (`--update-snapshots` / `UPDATE_SNAPSHOTS=1`). A browser-launch failure, missing Playwright system dependency, timeout, rendering failure, comparison failure, or ordinary test failure leaves every baseline byte-for-byte unchanged; a comparison failure writes nothing at all, and a capture failure writes nothing at all.

Obsolete snapshots are pruned only when updating. After an updating run, any committed snapshot in a test file's `__screenshots__` directory that no test referenced is removed, so a renamed or deleted capture cannot linger. Pruning is scoped to the originating file and happens only when every registered callback in that file completed successfully: a file filtered with `-t`, focused with `.only`, skipped, or failed keeps its snapshots. That contract tracks successful callback completion, not Bun's hook, retry, or scheduling outcome. A passing comparison also clears any legacy `*.actual.png` / `*.diff.png` a pre-memory run left behind.

### Naming

Snapshots are keyed the same way Bun keys text snapshots — by the test name plus an optional hint and a per-key counter:

```text
__screenshots__/Button.screenshot.tsx/renders-a-button-1.png
```

Import `test`, `it`, and `describe` from `basis/testing` for screenshot-producing files. The declaring file and composed describe name are recorded at registration, and each test execution gets its own counters. `test` and `describe` support their direct `.skip`, `.only`, `.serial`, and `.concurrent` modifiers; they delegate to Bun, so `.only` is rejected when `CI` is true. Pass a hint (`matchScreenshot(element, 'primary')`) to disambiguate multiple captures in one test, exactly like `toMatchSnapshot('hint')`. Helpers imported from non-test files still attribute captures to the test file that declared the executing test. Ordinary tests that never capture screenshots should use `bun:test` directly.

## Application tests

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

The legacy child-process `withServer({ entry })` fixture remains during the migration. It starts one development server per `(cwd, entry, env, development)` identity on a free loopback port, waits for `/api/health`, and shares it by every test file in the run. New journeys should use `e2e()`.

### Eager startup

The legacy `withServer` fixture is lazy by default, so a broken server surfaces inside whichever test first needs it. To fail at the start of the run instead, boot it from an opt-in preload — the same process-wide registry, so it does not boot a second server:

```toml
# bunfig.toml
[test]
preload = ["basis/testing/bun", "./testing/preload.ts"]
```

```ts
// testing/preload.ts
import { withServer } from 'basis/testing'

await withServer({ entry: './src/serve.ts' })
```

Bun evaluates each preload once before the suite, so the awaited call boots the app up front; a boot failure rejects the preload and the run fails before any test runs. Lazy and eager callers share one handle, so a test that later calls `withServer` with the same `(cwd, entry)` reuses the booted app.

### Isolation

The browser side stays deterministic: the E2E context's `browser.visit(path, options?, fn)` opens a fresh context with the network policy applied, navigates to the shared application, runs `fn`, then disposes the page. Server and browser work share the test transaction; writes roll back when the test ends.

### Run-scoped cleanup

`registerRunCleanup(callback)` registers teardown for an in-process resource that needs process-wide cleanup but cannot use a child application handle. The callback runs once after the suite, including after failures, and during `SIGINT`/`SIGTERM` teardown. It is intended for narrow fixtures such as an in-process database handle that tests must access directly; it is not a general application or resource manager.

Network is deterministic by default — requests are blocked unless they target loopback or Google Fonts (allowed so text renders the real web type instead of a host-dependent fallback), so a snapshot cannot silently depend on an arbitrary CDN:

- `stubs` fulfils specific external URLs locally (for example a CDN module);
- `allow` lets specific extra hosts through.

`init(page)` runs before navigation for page setup, such as seeding storage with Playwright's own API:

```tsx
await app.visit('/deck', {
  stubs: { 'https://esm.sh/shiki@3.0.0': shikiStub },
  init: page => page.addInitScript(value => localStorage.setItem('mtg-deck', value), deckJson),
}, async page => {
  await matchScreenshot(page.locator('.deck-builder'))
})
```

Basis's own docs site is captured this way in `libraries/testing/docs.e2e.ts` (a Button example and the icon grid), which keeps the fixture honest.

Rasterisation is pinned by the container image, and the default comparison budget tolerates the greater of 10 pixels or 0.1%, so one committed snapshot holds across machines. Tighten or loosen it per call with `maxDiffPixels` / `maxDiffPixelRatio`.

## Browsers

Snapshot capture runs Chromium inside the pinned Playwright container (`mcr.microsoft.com/playwright:v<installed playwright>-noble`). Every run uses a process-unique container and removes it at teardown. The container provides the browser and its operating-system libraries, so no host Chromium or `playwright install-deps` step is needed. Web fonts still load from Google Fonts over the network, as they do everywhere else.

`basis/testing` resolves the installed Playwright version and runs the mounted Playwright package's `run-server` inside the container, publishing it to a random localhost port. It connects once with `chromium.connect`, exposing the client's loopback so the containerised browser can reach the application server. The run-scoped container name includes the process id; the host port is random and the browser connection is process-local. Set `BASIS_SNAPSHOT_ACTIVITY_LOG` to a path to record lifecycle events while debugging.

The pre-commit hook runs the fast, deterministic checks (lint, typecheck, and build); `bun test` runs the fast lane, and `test:all` runs the complete unit, screenshot, and canonical E2E lanes. The canonical E2E lane includes every `.e2e` file from the fixture root.

Consumer fixtures expose the same explicit elevation boundary:

```ts
await database.asOwner(async owner => {
  await owner.tx(async sql => {
    // Application-authorized owner work.
  })
})
```

Ordinary `database.query`, mutations, and `tx` remain on the restricted application role. Inside the fixture, a successful `owner.tx` commits within the test transaction so ordinary fixture access observes it; the fixture's outer rollback still removes all writes after the test. While an owner callback is active, the ordinary fixture handle fails fast, including cached raw SQL, instead of silently using owner privileges. Nested elevation is rejected, and each callback's owner capability fails after that callback scope ends. The fixture wraps the owner callback in a savepoint for role restoration: if the callback later throws after an earlier inner `owner.tx` succeeded, that outer savepoint rolls the earlier write back too, whereas runtime commits each transaction independently. This is fixture isolation behavior, not a runtime contract. These guards are fixture-only because the runtime owner pool is already connection-scoped; they prevent an application test from accidentally exercising the wrong handle.
