# OPS-01b owner import (schema of main f63e42f and later)

Moves one person's own rooms, captured objects, designs and a premium plan from the local dev database
`keyif_mobile` into a database of the current schema, onto an account that **already exists there**. Spec,
rehearsal evidence and the live runbook: `docs/tasks/mobile/OPS-01b-owner-import-v2.md`.

- The source is read with a read-only connection and a read-only transaction. Nothing is written to it.
- No password hash, session, consent, favourite, interaction event or inquiry is copied (counts in `not-moved.json`).
- The target user is found **by e-mail inside the SQL, at apply time**. The address is never in a file or in the
  SQL: it comes from `OWNER_EMAIL` (export/apply) and reaches psql as `-v owner_email=...`. No account, no import.
- `import.sql` is one self-contained transaction (`\set ON_ERROR_STOP on`, `BEGIN` ... `COMMIT`). It carries a
  database-name guard, a migration-list guard, an "account owns nothing yet" rerun guard, id-collision guards,
  a catalogue-drift guard, a quota guard, owner-scope and global before/after counts (`RAISE NOTICE ImportCounts`).
- `rollback.sql` undoes exactly the imported rows (and refuses if the imported rooms hold work made since).
- Artefacts (they hold personal data) go to `OPS_OUT_DIR`, which must be an absolute path outside this repository
  (created 0700, files 0600). Output on the terminal is counts, safe codes and a hash only.

## Run

Needs `pnpm install --frozen-lockfile` (for `pg`, `zod`, `tsx`). The scene schema is read from this checkout, so
run it from a checkout of the revision that is live.

```sh
export OPS_OUT_DIR=<absolute dir outside the repo> OWNER_EMAIL=<the owner's address>
ops() { node --import ./apps/api/node_modules/tsx/dist/loader.mjs tools/ops/owner-import/cli.mts "$@"; }

ops export                                  # keyif_mobile, read only -> export.json, not-moved.json
ops snapshot keyif_owner_rehearsal          # local rehearsal DB via docker, OR a snapshot file (see below)
ops build --expect-db keyif_owner_rehearsal [--plan user_premium_annual|user_premium_monthly]
          [--rooms all|capture] [--capture-status keep|pending] [--slug-map map.json]
ops apply | rollback | verify-db            # local rehearsal database only (refused for any other)
```

`snapshot <file.json>` takes the output of `snapshot.sql` run on the target (`psql -At -f - < snapshot.sql`);
`build` refuses a snapshot whose `database` differs from `--expect-db`, or whose migration list differs from
`apps/api/prisma/migrations` of this checkout. `--expect-db` is one of `keyif`, `keyif_restore_rehearsal`,
`keyif_owner_rehearsal`.

`build` writes `import.sql`, `rollback.sql`, `mapped.json`, `transform-report.json`, `map-report.json`,
`unmapped-products.json` (which catalogue products could not be mapped, by slug and reason),
`upload-manifest.json` (storage: nothing to upload, see the spec) and `build-options.json`.
`--slug-map` is a JSON object `{"source-slug": "live-slug"}` for products renamed since the local seed.

`verify-api.mts` (rehearsal only, loopback, refuses the app's dev ports) registers a throw-away account
(`register`) and later reads everything through HTTP as that account (`check`): plan, quota, every room and design.

```sh
node --import ./apps/api/node_modules/tsx/dist/loader.mjs --test tools/ops/owner-import/core.test.mts   # 24 synthetic tests
```
