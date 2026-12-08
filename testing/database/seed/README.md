# Seeded PostgreSQL data

The canonical E2E service loads a deterministic query-plan dataset from `seed.sql` during preparation.

- `generate.ts` emits the deterministic SQL.
- `seed.sql` is the committed generated SQL and is loaded once into the run-owned managed service.
- The dataset is sized to exercise the polymorphic query compiler and its trigram index, not to benchmark PostgreSQL scale.

Regenerate SQL after changing the model:

```bash
bun testing/database/seed/generate.ts
```
