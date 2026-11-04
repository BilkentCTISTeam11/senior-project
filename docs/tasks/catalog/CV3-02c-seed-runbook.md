# CV3-02c — runbook: seeding the Renoda standard line (`config-line:seed`)

Spec: [CV3-02-carcass-geometry.md](CV3-02-carcass-geometry.md) §11. Review: [CV3-02c-review.md](CV3-02c-review.md) (findings 1–5).
Status: not run on live. **Every live step needs the owner's go**, and the backup (step 1) comes first.

## What the seed does
- It seeds the frozen line `packages/catalog-manifest/data/renoda-standard-line.v1.json` (line `renoda-standart`, 17 templates) through `ConfigLinesService`. Audit, write-time feasibility, moderation and the DB triggers all apply.
- It is a **dry run unless `--apply`**.
- It refuses before any write when:
  - the database is not `--expect-database` (the refusal and the plan header name host:port and database, never credentials);
  - a precondition fails (bootstrap plans, the `mutfak-modulu` leaf, the appliance categories `firin` / `bulasik-makinesi` / `buzdolabi`, an active ADMIN with catalogue write access);
  - the data conflicts with a frozen field (carcass defaults after DRAFT, a template's module type, an option's colour / material key / tier).
- It is idempotent:
  - the line is found by slug and templates by `(line, seed_key)`; a re-run with nothing to do prints `nothing to do`;
  - it never deletes a template and never unhides an option;
  - it never overwrites admin labels or hidden flags, and keeps extra options and templates (printed as `note:` lines);
  - it never writes `sku`.
- **Admin edits to seed templates are kept by default** (review finding 1). If a seed template's current revision payload or default size differs from the data, the run prints `note: template <key>: current revision N differs from the data (…); kept` and writes nothing for it. Only `--revise-templates` appends one revision per such template back to the data (a compare-and-set on the planned `baseRev`). On live, use the flag only when the owner decides to undo those edits.
- **Concurrency:**
  - Runs serialise on a session advisory lock. A run waits at most 60 s for it, then refuses (`Another config-line seed run has held the seed lock …`).
  - The line PATCHes start from the planned `contentVersion`. If an admin changed the line after the plan was read, the run stops with `The line renoda-standart changed after the plan was read (409 …); nothing more was written`. Run the dry run again.
  - Every write is its own transaction, and the line is created DRAFT and activated last. A failure part-way leaves a DRAFT line that the next run completes.

## Live (ai-server, `/srv/renoda/app`)
The API image runs from `/app`; the compiled CLI is `/app/api/dist/config-lines/seed/cli.js`, and the line data ships
inside the image (`@keyif/catalog-manifest/data`). It runs inside the `api` service, so it has the production
environment (`NODE_ENV=production`, the live `DATABASE_URL`).

```bash
cd /srv/renoda/app
c() { docker compose -f infra/docker-compose.prod.yml -f infra/docker-compose.tunnel.yml --env-file infra/.env.production "$@"; }
SEED() { c run --rm --no-deps -T api node /app/api/dist/config-lines/seed/cli.js --actor-email "$ADMIN" --expect-database keyif "$@"; }
ADMIN=<an active SUPER_ADMIN / MODERATOR / VENDOR_OPS e-mail>
```

1. **Backup first.** Take the manual custom-format dump of [CV2-05h-ops-runbook.md](CV2-05h-ops-runbook.md) §1.3 under a new name (`pre-cv3-seed-$UTC.dump`). Verify it with `pg_restore --list`, and record its file name, size and sha256. A failed backup means STOP.
2. **Dry run:** `SEED | tee "$BK/cv3-seed-dry-$UTC.txt"`.
   - Expect `config-line seed: database=keyif server=postgres:5432 mode=dry-run …` and `preconditions: ok`.
   - On a first run, expect `plan: … line renoda-standart (new), 18 writes` (`line.create`, 17 × `template.create`) and the note `line: stays DRAFT`.
   - Any refusal, or any write you did not expect, means STOP and ask.
3. **Apply (line stays DRAFT):** `SEED --apply | tee "$BK/cv3-seed-apply-$UTC.txt"`.
   - Expect `applied: line created (<id>), 17 templates created, …, status unchanged`.
   - A re-run of step 2 must then show `0 writes`.
4. **Activate (separate go):** run `SEED --apply --activate`. Expect exactly one write, `{"op":"line.activate","from":"DRAFT"}`.
5. **Record:**
   - the outputs and the line id;
   - the activation time;
   - that `SELECT count(*) FROM product_config_templates WHERE seed_key IS NOT NULL` returns 17.

`--revise-templates` is never part of these steps. It needs its own owner decision after a dry run that lists the `template.revise` writes.

### F7.5: an ACTIVE line is readable regardless of the flag
Once the line leaves DRAFT (ACTIVE, and HIDDEN too), `GET /api/v1/config-lines/:id/options` and the pinned revision read `GET /api/v1/config-templates/revisions` serve it to any signed-in user, whatever `CUSTOM_FURNITURE_ENABLED` says. The `products/batch` read also marks its products as templates. The editor's stored designs and shares need these reads. The data is harmless: line options, carcass defaults and template payloads, with no prices.

`CUSTOM_FURNITURE_ENABLED` still gates the palette (`GET /api/v1/config-lines/:slug`, 05a; ACTIVE lines only) and every new or changed configured item in a save or check. So nobody can place the modules until the flag is turned on. Activating while the flag is off therefore publishes catalogue data only.

## Local
- **CLI** (builds first; the Nest context needs decorator metadata):
  `pnpm --filter @keyif/api config-line:seed --actor-email admin@keyif.local --expect-database keyif_cv3 [--apply] [--activate] [--revise-templates]`.
- **Dev seed** (`pnpm --filter @keyif/api seed`, never on live, refuses `NODE_ENV=production`):
  - It runs the same seed with `--apply --activate` semantics (without `--revise-templates`), as the dev admin.
  - The 02b perf design "CV3 perf — U mutfak" is **opt-in**: `CV3_PERF_SEED=1 PERF_PASSWORD=<password> pnpm --filter @keyif/api seed`.
  - It runs only against a `keyif_cv3*` database on localhost:5432.
  - It creates the END_USER `perf@keyif.local` with that password (premium plan) and prints the editor URL.
