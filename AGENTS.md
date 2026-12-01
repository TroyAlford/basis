# Agent instructions

Guidance for humans and coding agents working in this repository.

## Git and branches

- **Do not push directly to `main`.** Create a feature branch from the latest `main` (`git checkout main && git pull && git checkout -b feat/your-topic`), commit there, and push that branch to open a pull request. Agents must not push to `main` or assume it is writable.

## Implementation guidance

- Before changing server mutation, authorization, identity, database lifecycle, schema application, or generated definitions, read [`libraries/ai/guidance/basis-server-architecture.md`](./libraries/ai/guidance/basis-server-architecture.md).
- Before writing or changing tests, read [`libraries/ai/guidance/basis-review-idioms.md`](./libraries/ai/guidance/basis-review-idioms.md) and inspect the nearest existing example.
- Before remediating review findings, use the same test-idiom guidance rather than inventing a new assertion style.
- If two findings affect the same abstraction, resolve the root cause as one change and remove branch-local competing mechanisms before editing again. Use the durable docs for invariants; the guidance documents name current owners and idioms.

## Documentation

- **Keep docs in the same change as the code.** The documentation site is the authoritative reference for every public Basis surface. Add or update the matching `docs/*.md(x)` article (or `libraries/docs/pages/*.docs.tsx` interactive component page) whenever public API surface, default behavior, lifecycle, or user-visible component behavior changes.
- **What counts:** new or renamed package exports, props, enum values, column types, static helpers, configuration, commands, lifecycle rules, sorting or alignment rules, and similar contract changes across `basis/react`, `basis/server`, `basis/configuration`, `basis/logger`, `basis/oauth`, `basis/review`, `basis/testing`, and the CLI/tooling surfaces.
- **READMEs are front doors.** Root, `consumer/`, and workspace READMEs provide the description, minimal quick start, and links to the relevant site page. Do not grow them into parallel API inventories.
- **Goal:** A reader browsing the docs site should see the current behavior without relying on the PR description or a long README.

## `@basis/react` components

- **Subclass `Component`.** UI in this package must be implemented as a `class` that extends `libraries/react/components/Component/Component.tsx` (or another basis component), using `displayName`, `get tag()`, `get attributes()`, `get classNames()`, and `content()` as appropriate. Do **not** add new functional components, `React.FC`/`FunctionComponent` types, `memo`/`forwardRef` function components, or React hooks for package UI; match existing components (for example `Button`, `ApplicationBase`). The Basis root `Component` is the deliberate boundary onto `React.Component`; low-level primitives whose children cannot satisfy the `Component` prop contract carry explicit, justified inline exceptions.
- **Compliance is the authoritative paradigm gate.** `basis compliance` runs the style policy and typecheck, then every architecture and infrastructure rule, including `@basis/component-architecture`. `basis lint` is the lightweight style + typecheck entry point and does not enforce architecture or paradigm rules. `basis check` is removed. Test, fixture, generated, and dependency files remain out of scope for the component rule by default; the testing and infrastructure rules apply to the established test lanes. Prefer converting a function component to a class; if a path is a deliberate boundary, use a path override or a justified inline disable, never a second detector.
- **Styling.** Rely on `Component`’s automatic root class (`kebabCase(displayName)` plus `component`) and theme or layout CSS that targets those names. Do not introduce ad-hoc BEM-style blocks (`block__element--modifier`) on package components.

## Overlays

- **One provider lifecycle.** `OverlayProvider` is the single manager for `Dialog` and `Notification`: registration, stable ids, updates, terminal transitions, callback dispatch, timers, and cleanup.
- **One terminal outcome.** Resolve and dismiss are mutually exclusive and exactly-once. Pre-terminal guards may veto or throw; after-hooks report errors while the settled result stands. Provider teardown forces dismissal, settles every row, and resolves every public Promise.
- **Stable identity.** Updating an overlay patches the same mounted row, preserving its identity; editor dialogs keep their mounted instance and unsaved draft.
- **Editor inference and initialization.** `Dialog.editor` derives its value type from the concrete `Editor<T>` constructor and accepts a shallow `Partial<T>` initial value. Every editor used with `Dialog.editor` implements the explicit `Editor.initialize` contract; the base implementation rejects the value. The editor supplies defaults or rejects incomplete input, and the resolved value is always the full `T`. Editor handles accept shell options and typed props patches while preserving the mounted editor.
- **Real modal stack.** Dialogs mount as a stack of native `<dialog>` elements. The top dialog receives keyboard, backdrop, and programmatic terminal interactions. Dismissal guards may open nested dialogs while the parent transition is pending.
- **Both surfaces ship together.** Any public overlay API change updates its tests (behavior, type contracts, and real-browser coverage where native behavior is involved) and the matching `libraries/docs/pages/*.docs.tsx` page.

## Commits

- **Do not skip repository checks** when committing (for example `--no-verify` or other flags that bypass Husky). Let lint, typecheck, and tests run; fix failures instead of silencing hooks.

## Verification

- **Use the narrowest check while editing.** Run the specific unit test file(s) that exercise the change, and run a database or browser E2E file only when the change actually requires PostgreSQL or a real browser. `bun run test:unit`, `bun run test:e2e`, and `bun run test:all` are completion gates, not an edit loop; `bun run test` aliases the fast unit lane. A server query change starts with `bun test libraries/server/source/<Affected>.test.ts`; add one affected `*.e2e.ts` only for real SQL behavior. Docs-only changes use `bun run docs:check`; export or install changes use `bun run test:consumer` once.
- **One full gate per revision.** Run the repository-wide checks once against the final head, after the last code change. Do not repeat a full unit, E2E, consumer, docs-build, lint, or Knip run for formatting-only, docs-only, or comment-only follow-ups unless the operator or a canonical review explicitly requires the full gate. If that exact head already passed a gate, cite the earlier result instead of rerunning it.
- **Do not retry a full run automatically.** If a completion gate is interrupted or times out, inspect the partial output and report it; rerun only the failing scope, or ask before repeating the whole gate.
- **Four test jobs, one shared instance each.** `test:unit` runs `.test.*` and `.screenshot.*` files in parallel. `test:database` runs every ordinary database test against one seeded PostgreSQL container, caches one schema per exact entity-definition set, and rolls ordinary work back inside a transaction. `test:e2e` runs browser journeys against the application fixture. `test:lifecycle` runs the small fixture and interrupted-cutover proofs. The destructive recovery proofs are the explicit manual `test:recovery` lane, not the required feedback path. Do not use a full lane as an edit loop; iterate with one file-scoped run and run the relevant lane at the checkpoint. Test fixtures are run-scoped: containers, servers, temporary directories, and anonymous volumes are removed at teardown.
- **Know the expensive suites.** `DatabaseFixture.lifecycle.e2e.ts` spawns child `bun test` processes to prove lifecycle and cleanup; `Database.e2e.ts` includes independent-install and restart cases; `QueryPlanning.e2e.ts` is a measured benchmark; visual E2E starts the Playwright container. Do not use these as inner-loop tests. Select the behavior suite when the change does not touch those contracts.
- **Report the verification boundary.** State which focused checks passed, which completion gate ran, and which suites were deliberately not rerun. Never imply a full suite passed when only a focused file did.

## CI and releases

- **Pull requests** to `main` run `.github/workflows/ci.yml` (ESLint, tests, TypeScript, and the consumer self-install contract). That workflow must pass before merge.
- **After merge to `main`**, `.github/workflows/release.yml` runs. It determines the next semantic version and creates a GitHub release and tag. Downstream repos (for example consumers pinning `github:…/basis#v…`) should use that tag.

## Consumer package surface

- The root `package.json` is the public facade for consumers and its `exports` map is the authoritative inventory of supported entrypoints. Add only source/config facades intended for consumers (`basis/cli`, `basis/configuration`, `basis/codegen`, `basis/eslint`, `basis/logger`, `basis/markdown`, `basis/oauth`, `basis/react`, `basis/react/icons`, `basis/review`, `basis/server`, `basis/tsconfig/*`, `basis/visualization`, and similar supported surfaces). Do not expose internal workspace paths.
- Basis has one import vocabulary: internal code imports the public surfaces by their consumer names (`basis/react`, `basis/server`, …), resolved locally by the root `tsconfig.json` `paths` remap, and imports internal-only workspaces (for example `@basis/utilities`) package-relatively. The published surface must still resolve through `exports` alone, without aliases, inside a consumer. Declare every external runtime dependency in the root `dependencies`.
- Public source must declare every dependency it imports in the root `dependencies`; consumers must not enumerate the ESLint plugin stack themselves.
- Patch files stay in `patches/` and are declared in the root `patchedDependencies` map. The trusted `postinstall` hook (`consumer/install.ts`) applies them to exact `name@version` installs with `git apply` (Bun cannot apply a dependency's patches transitively and exposes no standalone apply command). Do not reintroduce a hand-rolled diff applier; keep it deterministic, idempotent, and loud on drift. The same hook reads the consumer's `basis.hostDependencies`, resolves each declared non-npm capability on `PATH`, and probes the known ones with their version command; anything missing, present-but-broken, or malformed fails `bun install` loudly. Host dependencies are package metadata, never an imperative API.
- `bun run test:consumer` performs a real Git-dependency install into a temporary host app. Run it when changing `exports`, dependencies, presets, or patch handling.

## Repository documentation

- **Read before you change.** Read `README.md` and the durable documentation under `docs/` before planning or modifying code.
- **Invariants are constraints.** Treat documented architectural invariants as constraints. Current implementation may be transitional, legacy, or incorrect and does not override explicitly documented architectural intent.
- **Surface conflicts.** If a local change would move an ownership, security, lifecycle, deployment, or orchestration boundary, surface the conflict instead of silently changing it.
- **Canonical source.** Durable architecture, operational, developer, and consumer knowledge belongs under `docs/` as Markdown/MDX. Validate it with `basis docs check` (`bun run docs:check`). Directory names describe content, not publication mechanism.
