# OPS-01 local owner import

Local-only, reviewed dry-run tooling. The source is `keyif_mobile` with connection-level
and transaction-level read-only guards. The only writable database is
`keyif_ops_import`; the SQL itself rejects every other database name. There is no
live execution mode. No source sessions, subscriptions, interactions or deleted rows
are copied. Product counters are untouched by this tool.

Main worktree must be detached at `e1190a9fed86f106e1cef473878ada9d5be94017`:
`/Users/ulasctmac/projects/keyif-ops-main`. Its lockfile dependencies, built scene
packages and generated Prisma client must already exist. Schemas are imported by
absolute main path; verification constructs main's actual `DesignsService` with
main's Prisma client and invokes `get`, using a read-only target connection. Thus
verification executes the same parse/evaluate/geometry/cost path as the GET endpoint,
without starting an API server or creating a login/session.

```sh
OPS_MAIN=/Users/ulasctmac/projects/keyif-ops-main
node --import "$OPS_MAIN/apps/api/node_modules/tsx/dist/loader.mjs" --test tools/ops/owner-import/core.test.mts
node --import "$OPS_MAIN/apps/api/node_modules/tsx/dist/loader.mjs" tools/ops/owner-import/cli.mts export
node --import "$OPS_MAIN/apps/api/node_modules/tsx/dist/loader.mjs" tools/ops/owner-import/cli.mts seed
node --import "$OPS_MAIN/apps/api/node_modules/tsx/dist/loader.mjs" tools/ops/owner-import/cli.mts snapshot
node --import "$OPS_MAIN/apps/api/node_modules/tsx/dist/loader.mjs" tools/ops/owner-import/cli.mts build
node --import "$OPS_MAIN/apps/api/node_modules/tsx/dist/loader.mjs" tools/ops/owner-import/cli.mts apply
node --import "$OPS_MAIN/apps/api/node_modules/tsx/dist/loader.mjs" tools/ops/owner-import/cli.mts verify
```

Creating the database and running migrations are intentionally outside the tool.
These must target only the authorised local database. Commands above are sequential;
artifact files use exclusive creation and fail on an existing file rather than
overwriting a prior run. Do not blindly re-run stages against completed artifacts.

`seed` uses main's unmodified `pnpm seed` with explicit local database/storage overrides.
It first requires that bucket `keyif-ops-import` does not exist; only a local HEAD 404
allows seeding. It creates and uses that bucket only. It captures seed output in a
protected log, since the upstream seed prints account addresses. Storage is the
local S3-compatible `keyif-s3-1` service (RustFS on port 9000).

All artifacts are confined to `/private/tmp/keyif-ops-import` (0700); files are 0600.
Artifacts contain personal data and a password hash: do not print, commit or upload
them. Runtime output contains counts, numeric reason counters and safe stage/type codes
only. Never cat the JSON/SQL/log files. `apply` regenerates and compares SQL from the
protected canonical inputs, then calls local Docker psql with `-X`, `ON_ERROR_STOP=1`
and `--single-transaction`. PostgreSQL email/plan/count guards abort the whole import.
`verify` reports every imported table's owner-scoped count and every design's GET-path
result. Geometric warnings/blocks are reported separately from execution errors.
Successful verification deletes `import.sql`; no transfer to another machine occurs.
Protected export/transformed/mapped JSON and logs remain for owner-controlled review.

Pure `core.mts` exports `transform`, `mapCatalog`, `generateSql`. Tests use synthetic
fixtures only. The dry run and its numeric results are recorded in
`docs/tasks/mobile/OPS-01-owner-content-import.md`.
