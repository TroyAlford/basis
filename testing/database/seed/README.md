# Seeded PostgreSQL fixture

The large PostgreSQL E2E fixture is a prebuilt image instead of per-test data insertion.

- `generate.ts` emits the deterministic SQL used by the image.
- `seed.sql` is the committed generated SQL.
- `image.ts` hashes `Dockerfile` and `seed.sql`; the checksum is the immutable image tag.
- `Dockerfile` initializes a PostgreSQL data directory and loads the seed once during the image build.
- The ordinary database fixture starts that image; the seeded proof selects the `basis_seed` schema transaction-locally.

Regenerate SQL after changing the model:

```bash
bun testing/database/seed/generate.ts
```

Publish the immutable image through the `Database fixture image` workflow. Tests reuse an existing image for the same checksum and never insert the 500,000 rows at runtime. If neither the local Docker cache nor GHCR has the checksum tag, the fixture builds the committed Dockerfile once and reuses that local image on later runs.
