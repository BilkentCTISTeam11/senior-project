# OPS-01 implementation task (Codex) — owner content export, transform, SQL, local dry run

Read first: `docs/tasks/mobile/OPS-01-owner-content-import.md` (spec + "Architect review" section —
all eight required changes are mandatory). Owner authorised (2026-10-24) creating the local database
`keyif_ops_import` and running `main`'s migrations on it. Nothing else.

## Where

- New main-tracking worktree (create it): `git -C ~/projects/keyif-mobile worktree add --detach
  ~/projects/keyif-ops-main origin/main` (commit e1190a9), then `pnpm install --frozen-lockfile` there.
  It provides `main`'s Prisma schema/migrations, `@keyif/scene-schema`, `@keyif/scene-engine` and seed.
- Tool code lives in `~/projects/keyif-mobile/tools/ops/owner-import/` (this M7 worktree; untracked
  until reviewed). Run TypeScript with the main worktree's `tsx` so the **main** packages are used.
- Output (contains personal data and a password hash): `/private/tmp/keyif-ops-import/` with mode
  0700 dir / 0600 files. Never print hashes, emails or document contents; logs show counts only.

## Steps

1. `export` — read-only from `keyif_mobile` (Docker `keyif-postgres-1`, user `keyif`): user
   `ulascete12@hotmail.com` (allowlisted columns, email lowercased), consents (no `text_version`),
   non-deleted rooms (no `capture_report`/`capture_status`), designs whose room is copied, product id →
   slug and variant id → (slug, variant name) for every referenced item. Never write to `keyif_mobile`.
2. `transform` — parse every room document / design scene with main's zod schemas and keep the
   returned value; report and skip what fails; enforce `scene.roomId == room_id`; build room_openings
   from `document.openings`; floor_polygon/ceiling_height from the document; clear local
   `capturedObjects[].textureUrl`; thumbnail_url NULL.
3. `map` — input: a live-catalogue snapshot JSON (slug → product id, current assetVersion, variants by
   name), produced by a read-only query against the target DB. Remove unmapped items together with
   SURFACE children (`parentItemId`) and lighting references; recompute item_count; report removals.
4. `sql` — one transaction, plain INSERTs (no ON CONFLICT), explicit `updated_at`, subscription with
   `gen_random_uuid()` on the default END_USER plan (`ai_allowance_remaining = plan.ai_allowance`),
   preceded by a guard that aborts if the email exists and followed by count checks that `RAISE` on
   mismatch. Quota check of the target plan (room/design) reported, not enforced.
5. `verify` — after applying: counts per table, and every imported design re-read from the DB and run
   through main's parse + `evaluate` (scene-engine) as `designs.service` does on GET.

## Local dry run (required before any live run)

1. `createdb keyif_ops_import` in `keyif-postgres-1`; `prisma migrate deploy` from the main worktree
   with `DATABASE_URL=…/keyif_ops_import?schema=public`.
2. Seed it with main's `pnpm seed` (plans, categories, catalogue). If the seed needs object storage,
   use the local MinIO with a **new bucket `keyif-ops-import`** only (never `keyif-mobile`,
   `keyif-catalog` or any live bucket); report this.
3. Snapshot → map → sql → apply with `psql -v ON_ERROR_STOP=1 --single-transaction` → verify.
4. Report: counts, skipped/removed items with reasons, quota numbers, verify result, test output.

## Restrictions

No live server/DB/R2 access, no writes to `keyif_mobile`, `keyif_mobile_e2e`, `keyif_catalog*`, no
migrations elsewhere, no commits, no push. Do not touch M8/catalog worktrees. Add focused unit tests for
transform/map/sql generation (fixtures without real personal data). Stop and report on any ambiguity.
