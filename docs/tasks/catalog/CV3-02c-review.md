# CV3-02c — code and operational-safety review

Scope: `git diff ca3eba6..c094abb` (5ef87cd, 004a4a9, c094abb) on `feature/cv3-01a`, checked against
[CV3-02-carcass-geometry.md](CV3-02-carcass-geometry.md) rev 2.1 §11/§12 and [CV3-02-architect-review.md](CV3-02-architect-review.md)
F7/F8. Reviewer: independent Claude code reviewer (read-only except this file), 2026-10-30.

## Verdict: APPROVE WITH CHANGES

No blocking or major defects. The CLI is safe to run against a live database: it refuses the wrong database before any
read beyond `current_database()`, it is a dry run by default, it checks the actor and preconditions before writing, it
refuses every frozen-field conflict before the first write, and the first `--activate` run activates the line only as its
last write. It never deletes or unhides anything and never touches `sku`. The changes below are small. Finding 1 needs a
recorded decision before any live run. Findings 2–5 should land before the live run, and the rest can follow.

What is good:
- The order guard → read-only preconditions → lock → plan under the lock → writes through the real `ConfigLinesService`
  (audit, feasibility, moderation, DB triggers). The plan is printed as JSON, and the same object drives the apply, so
  the dry run shows exactly what will happen.
- `--expect-database` compares `SELECT current_database()` on the Prisma pool that writes. It checks it again on the lock
  connection, so a split URL cannot bypass it.
- Idempotency is keyed on `(line_id, seed_key)` with a DB unique index and a slug-shaped CHECK. Payloads are compared as
  stable JSON after slug→id resolution and after the same `ConfigRevisionPayloadSchema` parse the service uses
  (`parsePayload`, service.ts:574-610), so a re-run is a true no-op (proved in e2e). `template.revise` carries the
  plan's `baseRev` into the service's compare-and-set.
- `mergeLineOptions` reuses `configLineOptionsChangeIssues`. It keeps the admins' labels and hidden flags and reports
  extra entries as notes.
- Partial failure: every service write is its own transaction. The line is created DRAFT, the templates follow and
  `line.activate` comes last, so a crash mid-run leaves a DRAFT line that a re-run completes. A half-seeded line is never
  ACTIVE on the first run.
- `describeSeedError` withholds non-HTTP error details, so no connection string or credential reaches the output.
- The migration follows house style (`SET LOCAL` timeouts, additive nullable column, reviewed rollback with the correct
  order, rollback-chain note, S3 cases for unique/CHECK/NULL repeat/cascade).
- The e2e is fenced to `keyif_cv3_e2e`, compares full snapshots (rows and audit count) to prove "nothing written", tests
  real concurrency with two application contexts, and leaves no residue (verified below).

## Findings

### 1. MINOR (decision before live): the seed reverts admin template edits but keeps admin line edits
`apps/api/src/config-lines/seed/line-seed.ts:261-265`; codified by `apps/api/test/config-line-seed.e2e.ts:180-200`.
If the current revision's payload or the product's default size differs from the data, the plan writes
`template.revise` back to the data. Admin edits to line names, option labels and hidden flags, by contrast, are kept and
reported as notes. The data file is frozen (`v1`), so on live any such difference is an admin edit. A later
`--apply` (for example to add templates) would quietly append a revision that undoes it. This is what spec §11 and F7.4
say literally, so it is not a defect. But the asymmetry is easy to miss in a dry-run listing.
**Fix (either):** (a) record the rule in spec §11 and the runbook ("seed templates belong to the data; admin tuning of a
seed template is reverted by the next apply"); or (b) make reverts opt-in. Without `--revise-templates`, a differing seed
template becomes a note (`template X: current revision differs from the data; kept`), and the e2e at :188-199 then
passes the flag.

### 2. MINOR: the lock connection has no `error` listener, and release can mask the real error
`line-seed.ts:335-353`, `:392-394`.
- The `pg.Client` holding the session lock has no `client.on('error', …)`. If the server drops that connection
  mid-apply (restart, `idle_session_timeout`, network), node-postgres emits `error` with no listener, and the process
  dies with an uncaught exception. The server releases the lock at that moment. The state stays consistent per write,
  but the run stops with a raw stack instead of the CLI's message. If someone later adds a bare listener, the run would
  instead go on unprotected.
- `finally { await release?.() }` runs `pg_advisory_unlock` on that same connection. If it throws, the unlock error
  replaces the refusal or service error the operator needs to see.

**Fix:** `let lost: Error | null = null; client.on('error', (e) => { lost = e; });`. Pass a `assertLocked()` into
`applyPlan` that throws a `Refusal('the seed lock connection was lost; re-run')` before each write. In `release`, catch
and ignore unlock errors (the session end frees the lock anyway) and always `end()`.

### 3. MINOR: `pg_advisory_lock` waits forever
`line-seed.ts:341`. A stuck holder (a hung earlier run, a forgotten psql session) blocks the CLI with no output.
**Fix:** `await client.query("SET lock_timeout = '60s'")` on the lock session before `pg_advisory_lock`. Advisory lock
waits honour `lock_timeout`. Map SQLSTATE `55P03` to `Refusal('another config-line seed run holds the lock')`. The
concurrent e2e (:221-229) still passes, because the second run waits well under 60 s.

### 4. MINOR: the line PATCH takes a fresh `contentVersion` instead of the planned one
`line-seed.ts:291, 319, 328`. `flushLine` and `line.activate` read `contentVersion` at write time, and `line.options`
recomputes the merge from the row at write time (:300-301). An admin PATCH between the plan read and the apply (the admin
API does not take the seed lock) is therefore folded in instead of failing the compare-and-set. In DRAFT, `line.carcass`
would overwrite an admin carcass edit the operator never saw in the dry run. The window is seconds, but the plan should
be the contract.
**Fix:** return the line's `contentVersion` in the plan. Use it as the base of the first line PATCH and the version that
`updateLine` returns for the next one (activate). A changed line then fails with `CONFIG_LINE_VERSION_CONFLICT` and the
operator re-runs the dry run.

### 5. MINOR (before live): no runbook; the image path in the CLI header is wrong; the database name alone is ambiguous
- F7.5 and §11 ("Live runs need the owner's go and a backup") have no ops document yet. Nothing records that an ACTIVE
  line serves `/config-lines/:id/options` and revisions regardless of `CUSTOM_FURNITURE_ENABLED`.
- `apps/api/src/config-lines/seed/cli.ts:14` says `node dist/config-lines/seed/cli.js` for the API image. The image's
  `WORKDIR` is `/app` and the API ships at `/app/api/dist` (`infra/docker/api.Dockerfile:40,54`), so the command is
  `node /app/api/dist/config-lines/seed/cli.js`.
- Live is `keyif` (`infra/.env.production.example:33`), and so is the original local dev database. `--expect-database
  keyif` therefore proves the name, not the server.

**Fix:** add a short runbook (for example `docs/tasks/catalog/CV3-02c-ops-runbook.md`) with these steps:
1. Take a backup (`infra/.env.backup.example` flow).
2. Run `docker compose -f infra/docker-compose.prod.yml -f infra/docker-compose.tunnel.yml --env-file infra/.env.production run --rm --no-deps api node /app/api/dist/config-lines/seed/cli.js --actor-email <admin> --expect-database keyif` as a dry run.
3. Run the same command with `--apply`.
4. After the owner's go, run it again with `--activate`.
5. Record the flag-independent read.

Also print the server host and port (parsed from the URL, credentials stripped) in the `config-line seed: database=…`
header line (`line-seed.ts:369`).

### 6. MINOR: the dev seed's new known-credential account is fenced only by `NODE_ENV`
`apps/api/prisma/seed.ts:49-52, 56`; `apps/api/prisma/dev/perf-kitchen.ts:193-201`.
The dev seed refuses `NODE_ENV=production`, and `tsx` is not in the production image, so the container path is closed.
But the tunnel composition publishes the live Postgres on `127.0.0.1:5433` for host-side seeding
(`infra/docker-compose.tunnel.yml:11,19`), and an operator's shell on the ai-server normally has no `NODE_ENV`.
`docs/ops/deploy-ai-server.md` §4.2 forbids `pnpm seed` on live, but nothing enforces that. This was already true of
the former dev admin default. CV3-02c adds a second fixed-password account (`perf@keyif.local` / a fixed dev default, premium, email-verified)
and activates a catalogue line.
**Fix:** make the perf step opt-in (`SEED_PERF_KITCHEN=1`) and require `PERF_PASSWORD` when it runs (no default), or
refuse the step unless the URL host is `localhost`/`127.0.0.1` on port 5432. Never print the password.

### 7. MINOR: hand-wired dev services can drift from Nest DI
`perf-kitchen.ts:172-185`. The services are built with positional constructors, a `ConfigService` shim that implements
only `get`, and `null as never` for the room-capture queue. Typecheck catches arity and type changes. It does not catch
a new code path in `RoomsService.createRect` that touches the queue, or an `AppConfigService` method that starts using
another `ConfigService` method. `seedPerfKitchen` is covered by the e2e (:257-272); the line seed through these
hand-wired services is not. The flag forcing is correctly scoped: the private config object only, never the API's.
**Fix:** keep it, and add a one-line e2e that runs `runLineSeed` with `devKitchenServices()` in dry-run mode. That
catches drift in the `ConfigLinesService` wiring too. Alternatively, have the dev seed spawn the compiled CLI
(`node dist/config-lines/seed/cli.js --apply --activate`) so it uses the real DI context.

### 8. MINOR: e2e gaps on the live-safety paths
`apps/api/test/config-line-seed.e2e.ts`. Covered: wrong DB, actor rules, missing category, dry run, apply, no-op re-run,
revise, admin option edits, concurrency, perf design. Not covered:
- A failure mid-apply, then convergence. For example, data whose 10th template fails the service's write-time check
  (422). Assert that the line stays DRAFT with 9 templates, that the lock was released (the next run starts), and that a
  run with the good data completes and activates.
- The refusal paths with a before/after snapshot: carcass difference on an ACTIVE line, moduleType change, frozen option
  field change. Only the option case has a unit test.
- The soft-deleted seed template note, and a HIDDEN line with `--activate`.

**Fix:** add these cases. The first is the one the live run relies on.

### 9. NIT: initialisation errors bypass the CLI's error handling
`cli.ts:52`. `NestFactory.createApplicationContext` defaults to `abortOnError: true`. A DI or config error in module
initialisation then calls `process.exit(1)` from `ExceptionsZone` and skips `describeSeedError`. Inside the e2e, it
would kill the vitest worker. Nothing has been written at that point, so this is about predictable output only.
**Fix:** pass `abortOnError: false`.

### 10. NIT: `describeSeedError` mislabels non-database errors
`line-seed.ts:398-404`. A `ZodError` or `Error` from `parseLineData` (the bundled data file) prints
`… (details withheld; see the server logs of the database)`, which points the operator at the wrong place.
**Fix:** print `message` for errors raised by `parseLineData` (wrap them in a `Refusal`). They contain no secrets.

### 11. NIT: the dev seed's `expectDatabase` is tautological
`seed.ts:63-67`. It derives the expected name from the same URL, so the guard can only catch a pooler alias mismatch.
That is acceptable for dev. Add a one-line comment so nobody copies the pattern into a live path.

## Question 3: will `nest build && node dist/...` and the JSON require work in production?
Yes. Verified locally (the image itself was not built):
- swc emits `require("@keyif/catalog-manifest/data/renoda-standard-line.v1.json")` (`dist/config-lines/seed/line-data.js:28`).
- The new `exports` entry makes that subpath resolvable under CJS
  (`require.resolve` from `apps/api` → `packages/catalog-manifest/data/renoda-standard-line.v1.json`).
- `files: ["dist","data"]` puts it in the package (`npm pack --dry-run` lists `data/renoda-standard-line.v1.json`), so
  `pnpm --filter @keyif/api deploy --prod --legacy /out/api` (Dockerfile:33) ships it.
- `@keyif/catalog-manifest` and `pg` are runtime dependencies of `@keyif/api`.
- `tsc -p tsconfig.build.json` (rootDir `src`) passes with the JSON import.
- The compiled CLI ran against `keyif_cv3_e2e` (dry runs only): wrong database → `Connected to database "keyif_cv3_e2e", expected "keyif_cv3"; nothing was written`
  (exit 1); a non-admin actor → `Preconditions failed; nothing was written: - actor: --actor-email is not an admin account`
  (exit 1); an unreachable URL → `PrismaClientKnownRequestError P2010 (details withheld…)` (exit 1). No credentials were
  printed. Prisma's own `prisma:error` line showed only the host.
- The image has `NODE_ENV=production`, so `validateEnv` needs the full production environment. That is satisfied
  inside the `api` service (finding 5's `run --rm --no-deps api`).

## Test evidence (local; `keyif_cv3_e2e`, Redis DB 10, `RATE_LIMIT_ENABLED=false`)
- `vitest run src/config-lines/seed/line-seed.spec.ts`: `Test Files 1 passed (1) · Tests 8 passed (8)`.
- `vitest run --config vitest.e2e.config.ts test/config-line-seed.e2e.ts`: `Test Files 1 passed (1) · Tests 11 passed (11)` (2.93 s).
- Residue after the e2e (queried on `keyif_cv3_e2e`): `config_lines` 0, `product_config_templates` 0, `platform_vendors` 0,
  users `perf@keyif.local`/`cv3c-%` 0, advisory locks held 0.
- `node test/run-migration-chain.cjs` (scratch `chain_*` DBs): S1 PASS (50 migrations), S3 PASS (89 cases), S2 PASS
  (base 023a85522, 45 → 50, fixtures unchanged), S6 PASS, S2b SKIP (retired), S4 PASS (no drift), S5 PASS.
- `tsc --noEmit -p tsconfig.json` and `-p tsconfig.build.json`: clean. `eslint` on the changed files: clean.
- Not run: a Docker image build, and the full API e2e suite.
