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
- `rollback.sql` undoes exactly the imported rows. It refuses unless every imported room and design is still exactly as
  imported (name, `updated_at`, version, document/scene, capture status), the rooms hold no other design, and no share,
  copy invite or inquiry message references an imported design.
- The owner address is set with `\gset` (psql prints nothing) and redacted from the CLI's saved logs.
- Rooms must pass the same semantic validators `RoomsService` runs (`packages/scene-engine`); otherwise `build` refuses.
- Artefacts (they hold personal data) go to `OPS_OUT_DIR`, which must be an absolute path outside this repository
  (created 0700, files 0600). Output on the terminal is counts, safe codes and a hash only.

## Run

Needs `pnpm install --frozen-lockfile` and `pnpm -r build` (for `pg`, `zod`, `tsx`, and the built `scene-schema` that
`scene-engine` resolves). The scene schema is read from this checkout, so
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

`verify-api.mts` (rehearsal only) needs `ALLOW_TARGET_DB=keyif_owner_rehearsal` (or `keyif_owner_it*`), API on
`127.0.0.1` port 3181 or 3190-3199, and proves through a database canary visible at `GET /plans` that the API is backed by that
scratch database before it registers a throw-away account (`register`) or reads everything as that account (`check`).

```sh
node --import ./apps/api/node_modules/tsx/dist/loader.mjs --test tools/ops/owner-import/core.test.mts   # 27 synthetic tests
```

Opt-in integration test (own scratch database `keyif_owner_it*`, dropped afterwards; not in CI):

```sh
OPS_IT=1 node --import ./apps/api/node_modules/tsx/dist/loader.mjs --test tools/ops/owner-import/integration.test.mts
```
