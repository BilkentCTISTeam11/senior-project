# CV2-05h — ops runbook: backup, restore, preflight and the one-off importer on the ai-server

Spec: `CV2-05b-seed-import-plan.md` rev 3 (row 05h, §2.4, R2-5, R18, Q4, §3.1, §3.2, F21). Written 2026-10-28 against `feature/catalog-v2`, revised the same day after the independent review
(`CV2-05h-review.md`). **Nothing here has been run on the ai-server.** Every command that touches a database was rehearsed on the local `keyif-postgres-1` container (same image family),
through a shim that maps `c exec -T postgres` to `docker exec -i keyif-postgres-1`; the R2, `deploy.sh`, `c build` and `c run` steps could not be rehearsed (no network, no live access) and are marked **untested**.
Evidence: `CV2-05h-validation.md`.

All commands run on the ai-server in the deployment checkout, by the owner or in the owner's pane, as a member of the docker group, never with sudo. Nothing below is authorised by existing; each gate
(G-D1 deploy, G-R1 R2 upload, G-B1 backup accepted, G-A1 live apply) needs the owner's go. Do not run any step during a demo (`docs/ops/deploy-ai-server.md` §5); 1.5 builds an image on the shared machine.

## Preamble (once per shell)

```bash
cd /srv/renoda/app
c() { docker compose -f infra/docker-compose.prod.yml -f infra/docker-compose.tunnel.yml --env-file infra/.env.production "$@"; }
BK=$HOME/backups; mkdir -p "$BK"; chmod 700 "$BK"
set -o pipefail      # a failing left side of `cmd | tee file` must not look like success
set -o noclobber     # `> file` refuses to overwrite an existing dump or evidence file (use a new name, never `>|`)
stamp() { date -u +%Y%m%dT%H%M%SZ; }

# precheck <database>: the CV2-03r surface-integrity precheck (read only). Prints `precheck=ok` and returns 0 only when the
# SQL ran to its final ROLLBACK without an exception. It cannot pass on empty input: the SQL must come out of git non-empty and
# name the preflight, and psql (ON_ERROR_STOP) must print BEGIN, DO, DO and ROLLBACK (the second DO only prints an informational NOTICE on stderr: the number of ACTIVE surfaces outside yuzey-malzemeleri).
precheck() {
  local ref="${PRECHECK_REF:-origin/main}" file out
  file="$BK/precheck-$1-$(stamp)-$RANDOM.sql"
  git show "$ref:apps/api/prisma/preconditions/20261027213000_surface_integrity.precheck.sql" > "$file" \
    && [[ -s "$file" ]] && grep -q 'surface_integrity preflight' "$file" \
    || { echo "precheck: the SQL is not readable from $ref" >&2; return 2; }
  out=$(c exec -T postgres psql -U keyif -d "$1" -v ON_ERROR_STOP=1 -At -f - < "$file") \
    || { echo "precheck: the preflight refused (see the message above: counts and up to 20 ids)" >&2; return 1; }
  [[ "$out" == $'BEGIN\nDO\nDO\nROLLBACK' ]] || { echo "precheck: unexpected output '$out'" >&2; return 2; }
  echo "precheck=ok"
}
```

**No `umask 077` in the preamble (changed 2026-10-29).** An earlier revision set `umask 077` once per shell. Under that shell `git checkout` and `infra/deploy.sh` wrote the tracked files with mode 600, so the importer's operator uid could not read `package.json` inside the image. Do not put a restrictive umask in the shell that runs git, deploy or build steps. Private files are protected by the 700 directories (`$BK`, `$SCRATCH_DIR`); if one more private file is needed outside them, create it in a subshell `( umask 077; ... )` or `chmod 600` it explicitly, never for the whole shell.

`c` is the helper of `docs/ops/deploy-ai-server.md` §5. Secrets stay in `infra/.env.production`; no command below prints them. `precheck` runs the reviewed read-only
`apps/api/prisma/preconditions/20261027213000_surface_integrity.precheck.sql` (the same predicates as the migration preflight of `20261027213000_surface_integrity_on_specs`; a unit test compares the texts), so a pass is a printed
`precheck=ok`, never an empty output. Rehearsed in CI (`test/run-migration-chain.cjs`, scenario S2b) for as long as the base predates the migration: a SURFACE row with stock makes it raise with the row id, and the head deploy then stops at the migration preflight with nothing applied. Once the migration is on the base, S2b retires itself (skips) and S3 keeps the row-level contract covered.

## 0. Order of events

| step | what                                                                                                                                               | gate                              | section |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ------- |
| 1    | pre-deploy read-only checks, **surface-integrity precheck**, DB backup, restore rehearsal, `migrate deploy` rehearsal on the restored copy, R2 inventory | none (read-only, scratch DB only) | 1       |
| 2    | `infra/deploy.sh origin/main` (applies every pending catalogue-v2 migration, forward only)                                                         | **G-D1**                          | 2       |
| 2b   | **bootstrap of the fresh live DB**: plan definitions, room templates, optional admin (`node dist/bootstrap/cli.js` in the api container)           | **G-D1** (same go; writes live)   | 2.1     |
| 3    | post-deploy checks, importer `self-check`, `smoke`, scratch directory, `verify`, `plan`                                                            | none (read-only)                  | 3       |
| 4    | R2 upload of the 1,068 objects (05c)                                                                                                               | **G-R1**                          | 4       |
| 5    | fresh DB backup + restore rehearsal, live apply (05d), verification                                                                                | **G-B1**, **G-A1**                | 5       |
| 6    | kill switch, rollback, restore, break-glass                                                                                                        | as needed                         | 6       |
| 8    | wave 2: attach the ABO siblings of imported anchors as family variants (`--kind attach`), canary, kill switch                                      | G-L/S, G-R1, G-B1, G-A1/2         | 8       |

`infra/deploy.sh` never runs the importer. The importer is the `importer` service (profile `ops`) of both compose files, started only by `infra/catalog-import.sh`, which derives `IMAGE_TAG` from the
checkout, refuses a dirty tree, a missing image, an image whose `org.opencontainers.image.revision` label is not the checkout's commit and (for writes) a HEAD that is not contained in `origin/main`,
prints the image id, mounts the scratch directory read-only, runs as your uid (the scratch directory is `0700`), drops ambient `DATABASE_URL`/`S3_*`/`ASSET_PUBLIC_URL` variables from your shell, and forces `--profile live`.
Never start the `importer` service by hand or with the prod file alone.

## 1. Before the deploy (G-D1): checks, backup, rehearsals

### 1.1 The surface-integrity precheck (read-only)

Live already runs main's `product_surface_specs` (PR #25). Since then vendors can create SURFACE rows that PR #25 accepts but the new integrity rules refuse (product `stock`, a bundle membership or model request on a SURFACE,
duplicate `targets`, a LITRE paint without colour or coverage). The migration `20261027213000_surface_integrity_on_specs` stops the deploy on such a row (fail-closed, before the restart); this check finds it first, so the deploy never starts:

```bash
git fetch --tags --prune origin
git rev-parse --verify --quiet origin/main && git log -1 --format='origin/main %h %ci'          # the ref you are about to deploy
precheck keyif && echo "GO: the surface-integrity precheck passes on live" || echo "STOP: do not deploy"
```

On a hit the deploy stops. The row is inspected and repaired by a separately reviewed forward statement, never by a silent UPDATE inside the migration, and the owner decides (CV2-03r section 12, question 1).
The same precheck must also pass on the migrated scratch copy in 1.5 and again in 3.1.

The informational NOTICE counts ACTIVE surfaces that sit outside `yuzey-malzemeleri` (valid under PR #25). They stay public after the deploy, but a later edit answers 400 `SURFACE_CATEGORY_INVALID` until the vendor moves them
into the subtree (the vendor form offers only that subtree for a surface), so put one line about it in the release note when the count is above 0.

### 1.2 Live read-only facts (history: `CV2-03c-validation.md`, superseded by CV2-03r)

```bash
c exec -T postgres psql -U keyif -d keyif -v ON_ERROR_STOP=1 -At <<'SQL' | tee "$BK/live-facts-$(stamp).txt"
SELECT migration_name, finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS rolled_back FROM _prisma_migrations ORDER BY started_at DESC LIMIT 5;
SELECT count(*) AS unfinished_migrations FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL;
SELECT count(*) AS long_transactions FROM pg_stat_activity WHERE state <> 'idle' AND xact_start < now() - interval '30 seconds';
SELECT count(*) AS products FROM products;
SELECT count(*) || ':' || coalesce(max(finished_at)::text, '') AS migration_fingerprint FROM _prisma_migrations;
SELECT pg_size_pretty(pg_database_size('keyif')) AS database_size;
SQL
```

`unfinished_migrations` and `long_transactions` must be 0 (a failed migration row makes every later deploy fail with P3009; recovery is in `CV2-03c-validation.md`, "If it fails"). Note `migration_fingerprint`: 1.5 compares it
after the rehearsal to prove live was not touched. The `kind` column already exists on live (PR #25).

### 1.3 Manual database backup (new procedure; F21)

The daily `backup` service writes plain SQL to the private bucket. This is a separate custom-format dump on the host, verified with `pg_restore --list`. It is the **pre-deploy** dump; the pre-apply dump of §5 has a different name.

```bash
df -h "$BK" /var/lib/docker | cat                       # at least 3x the database size free
c logs --timestamps --since 72h backup 2>&1 | grep 'backup: uploaded' | tail -n 1     # newest daily upload; its timestamp should be about a day old at most. None: STOP, read `c logs backup`
UTC=$(stamp); DUMP="$BK/pre-deploy-$UTC.dump"
c exec -T postgres pg_dump -U keyif -Fc keyif > "$DUMP"                                # noclobber: an existing file makes this fail
[[ -s "$DUMP" ]] && ls -l "$DUMP" && sha256sum "$DUMP" | tee "$DUMP.sha256" || echo "STOP: the dump is empty or missing"
c exec -T postgres pg_restore --list < "$DUMP" | head -n 5
c exec -T postgres pg_restore --list < "$DUMP" | grep -c ' TABLE DATA '
c exec -T postgres pg_restore --list < "$DUMP" | grep ' EXTENSION - '     # postgis, vector, pg_trgm, unaccent
```

A zero-byte file, a `pg_dump` error or a TOC without the extensions is a failed backup: STOP. Record file name, size and sha256 for the G-B1 text.

### 1.4 Restore rehearsal into a scratch database (rehearsed locally on a dump of `keyif_catalog_e2e`: 482 TOC entries, restore exit 0, row counts equal, scratch dropped)

```bash
SCRATCH=keyif_restore_rehearsal
c exec -T postgres psql -U keyif -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE $SCRATCH"
c exec -T postgres pg_restore -U keyif -d "$SCRATCH" --no-owner --exit-on-error < "$DUMP"; echo "restore exit $?"      # must be 0
for d in keyif "$SCRATCH"; do echo -n "$d products="; c exec -T postgres psql -U keyif -d "$d" -At -c 'SELECT count(*) FROM products'; done   # equal
c exec -T postgres psql -U keyif -d "$SCRATCH" -At -c 'SELECT extname FROM pg_extension ORDER BY 1'                   # pg_trgm plpgsql postgis unaccent vector
```

Never name a database `keyif` here. Keep the scratch database for 1.5.

### 1.5 `migrate deploy` rehearsal on the restored copy (**untested on the server**; this is the G-D1 go/no-go)

The new image must exist before it can migrate, and `infra/deploy.sh` would also migrate live, so build it without deploying. The block is a standalone subshell with `set -euo pipefail` (never put `|| ...` or `&& ...` after its closing parenthesis: bash then ignores `set -e` inside it): any failed assertion stops it **before** the next
command, and it can only reach `migrate` after the URL has been proven to point at the scratch database. The verdict is read from the exit status afterwards.

```bash
(
  set -euo pipefail
  SCRATCH=keyif_restore_rehearsal
  git rev-parse --verify --quiet origin/main > /dev/null
  git checkout --quiet --detach origin/main
  export IMAGE_TAG; IMAGE_TAG=$(git rev-parse --short=12 HEAD)
  c build api                                                                      # renoda/api:$IMAGE_TAG, GIT_SHA baked in (heavy: not during a demo)
  [[ "$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "renoda/api:$IMAGE_TAG")" == "$IMAGE_TAG" ]]

  # the scratch copy exists and live's migration history is recorded before anything runs
  [[ "$(c exec -T postgres psql -U keyif -d postgres -At -c "SELECT count(*) FROM pg_database WHERE datname = '$SCRATCH'")" == 1 ]]
  FP='SELECT count(*) || chr(58) || coalesce(max(finished_at)::text, chr(32)) FROM _prisma_migrations'
  LIVE_BEFORE=$(c exec -T postgres psql -U keyif -d keyif -At -c "$FP")

  # build the scratch URL from the live one and PROVE it names only the scratch database
  LIVE_URL=$(grep -m1 '^DATABASE_URL=' infra/.env.production | cut -d= -f2- | tr -d "\r\"'")
  [[ "$LIVE_URL" =~ ^(.+)/keyif(\?[^/]*)?$ ]] || { echo "STOP: DATABASE_URL does not end in /keyif[?query]" >&2; exit 1; }
  SCRATCH_URL="${BASH_REMATCH[1]}/$SCRATCH${BASH_REMATCH[2]}"
  [[ "$SCRATCH_URL" != "$LIVE_URL" && "$SCRATCH_URL" =~ /keyif_restore_rehearsal(\?[^/]*)?$ ]] || { echo "STOP: scratch URL is not the scratch database" >&2; exit 1; }

  export DATABASE_URL="$SCRATCH_URL"                                                # exported, not on argv: `-e DATABASE_URL` below passes the variable through
  time c run --rm --no-deps -T -e DATABASE_URL migrate                              # the migrate service: prisma migrate deploy against the SCRATCH copy
  unset DATABASE_URL

  # assertions: the migration landed on the scratch copy, live did not move, the data checks pass
  [[ "$(c exec -T postgres psql -U keyif -d "$SCRATCH" -At -c "SELECT count(*) FROM _prisma_migrations WHERE migration_name = '20261028090000_catalog_import_provenance' AND finished_at IS NOT NULL")" == 1 ]]
  [[ "$(c exec -T postgres psql -U keyif -d "$SCRATCH" -At -c "SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL")" == 0 ]]
  [[ "$(c exec -T postgres psql -U keyif -d keyif -At -c "$FP")" == "$LIVE_BEFORE" ]]      # live history unchanged
  precheck "$SCRATCH"                                                               # must print precheck=ok
  echo "G-D1 GO/NO-GO: GO. Migrations applied on the scratch copy, precheck=ok, live migration history unchanged ($LIVE_BEFORE)."
)
if [[ $? == 0 ]]; then :; else echo "G-D1 GO/NO-GO: NO-GO. Read the error above; nothing live was changed by this block."; fi
```

Only the line `G-D1 GO/NO-GO: GO.` counts. A failed migration (a preflight message lists counts and up to 20 ids) is exactly what the rehearsal is for. Afterwards drop the scratch database
(`c exec -T postgres psql -U keyif -d postgres -v ON_ERROR_STOP=1 -c "DROP DATABASE keyif_restore_rehearsal WITH (FORCE)"`) once you no longer need it for inspection. The checkout stays detached at `origin/main`, as after `deploy.sh`.

### 1.6 The plan's key list and the R2 inventory (**untested**: no R2 access from the dev machine)

**Everything R2-related is keyed on the upload plan's 1,068 keys, never on "any uuid under `products/`".** `renoda-demo` is the live asset bucket: live vendors upload to the same prefix
(`products/<id>/images`, `products/<id>/raw`, `products/_stores/...`), so uuid keys that are not ours may exist, appear between two inventories, and must never be listed for deletion.

```bash
UTC=$(stamp)
M="$BK/seed-v2-metadata-$UTC.json"
git show origin/main:packages/catalog-manifest/data/seed-v2-metadata.json > "$M"
python3 -I - "$M" > "$BK/plan-keys-$UTC.txt" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
keys = {r['primary']['key'] for r in d['records']} | {r['mobile']['key'] for r in d['records']} | {i['key'] for r in d['records'] for i in r['images']}
print('\n'.join(sorted(keys)))
PY
PLAN_KEYS="$BK/plan-keys-$UTC.txt"
# asserted, not eyeballed: the metadata is the pinned file and the key list has exactly the pinned count and digest, else PLAN_KEYS is unset and every later step fails
if [[ "$(sha256sum < "$M" | cut -d' ' -f1)" == 4dc646674581ecf313979e37b4e1946874c119bcbed7a99d6b633f74a8b186c5 \
  && "$(wc -l < "$PLAN_KEYS" | tr -d ' ')" == 1068 \
  && "$(sha256sum < "$PLAN_KEYS" | cut -d' ' -f1)" == 200bd88237c28f94b4d33c7098b28652bb44440ca36d1e412b817d6fdc9b8660 ]]; then
  echo "plan keys OK: 1068 keys, sha256 200bd882..., metadata pin 4dc64667..."
else
  echo "STOP: the plan key list does not match the pins" >&2; unset PLAN_KEYS
fi
```

The inventory is evidence, and the base for the collision check. It reuses the `backup` service image and its own awscli install, like that service does (the R2 token it uses is the Object Read & Write token of `renoda-demo` from `.env.production`; it is the same
token the importer uses for `upload`, `probe` and `report`):

```bash
c run --rm --no-deps -T --entrypoint sh backup -c '
  apt-get update -qq >/dev/null 2>&1 && apt-get install -y -qq --no-install-recommends ca-certificates awscli >/dev/null 2>&1 || { echo "awscli install failed" >&2; exit 1; }
  export AWS_ACCESS_KEY_ID="$S3_ACCESS_KEY_ID" AWS_SECRET_ACCESS_KEY="$S3_SECRET_ACCESS_KEY" AWS_DEFAULT_REGION="${S3_REGION:-auto}"
  aws --endpoint-url "$S3_ENDPOINT" s3 ls "s3://$S3_BUCKET/products/" --recursive
' > "$BK/r2-products-before-$UTC.txt"
BEFORE="$BK/r2-products-before-$UTC.txt"
awk '{ n++; b += $3 } END { print n " objects, " b " bytes" }' "$BEFORE"
keys() { awk '{print $4}' "$1" | LC_ALL=C sort; }
echo "plan keys already present before the upload: $(LC_ALL=C comm -12 "$PLAN_KEYS" <(keys "$BEFORE") | wc -l)"     # must be 0
```

**STOP rule:** any of the 1,068 plan keys already present (the count above is not 0) means STOP and ask. Other `products/<uuid>/...` keys are expected (vendor uploads) and are neither a problem nor ours.
The 45 legacy Kenney objects are `products/<slug>/<file>`.

## 2. Deploy (G-D1; not part of this change)

Only with the owner's go, after 1.5 printed `G-D1 GO/NO-GO: GO.`: `infra/deploy.sh origin/main`. It builds the images with `GIT_SHA` baked in, runs `migrate` and restarts the stack. If it fails at a migration, follow
the failure recovery in `CV2-03c-validation.md` ("If it fails").

**Lock timeout of `20261030090000_catalog_family_provenance` (CV2-05v-6a).** The migration runs in one transaction and starts with `SET LOCAL lock_timeout = '10s'`; the foreign keys it adds take SHARE ROW EXCLUSIVE on `products`, so a long write transaction on `products` makes it fail with `55P03 canceling statement due to lock timeout`. Nothing is applied (no column, no table), the old stack keeps serving (`migrate` has `restart: 'no'` and `api` waits for it), and `deploy.sh` fails visibly. Prisma, however, keeps a started-but-unfinished row in `_prisma_migrations`, and **every later `migrate deploy` is refused** (P3009) until that row is resolved. Recovery, through the migrate container with the production env (no sudo, no manual SQL):

```bash
c run --rm --no-deps -T migrate npx prisma migrate resolve --rolled-back 20261030090000_catalog_family_provenance
# then wait for a quiet moment (no long write transactions on products) and redeploy:
infra/deploy.sh origin/main
```

Check beforehand with the `long_transactions` query of 1.2 (it must be 0). Do **not** set `PGOPTIONS='-c lock_timeout=...'` for this migration: its own `SET LOCAL lock_timeout = '10s'` runs later and wins, so the variable has no effect on it (it only bounds the 05v-1 migration `20261029110000_product_families`, which sets none, if that one is still pending). The `migrate deploy` rehearsal of 1.5 should also be run once with a second session holding an open write on `products` to see the failure and the recovery, if time allows.

### 2.1 Bootstrap the fresh live database (after the deploy, before anything else; **untested on the server**)

**Why.** A database that has only had `prisma migrate deploy` has categories, placement rules, placement types and policies (all from migrations) but **no plan definitions**. Registration then answers 500
`No default END_USER plan seeded` (`AuthService.defaultPlan`), a vendor sign-up fails the same way for `VENDOR`, and the importer BLOCKs every record with `plan_vendor_free_missing`.
`pnpm seed` is **not** the answer on live: it also seeds the admin and the legacy demo vendors (`lal-ev`, `mera-form`, `odak-nesne`) with development passwords and products, and uploads to R2.

**What it writes** (`apps/api/src/bootstrap`, rehearsed by `apps/api/test/run-bootstrap.cjs`, including the compiled `dist/bootstrap/cli.js` laid out like the image): the plan definitions of
`apps/api/src/billing/catalogue.ts` (S6: `user_free`, `user_plus_*`, `user_pro_*`, `user_studio_*`, `vendor_application`, `vendor_free`, `vendor_pro_*`, `vendor_business_*`; create-only, an existing row is never overwritten unless `--sync-plans`, which also demotes any other default of the audience) and the six room templates
(`rooms` where `is_template`, 12 `room_openings`; database rows only; a template that differs from the file is overwritten and an admin-deleted one comes back, `--no-rooms` skips them). After the plan writes it checks the **database**:
exactly one default plan per audience, else it exits 1 with the codes (registration would still fail or be ambiguous). It seeds no catalogue, vendor, product or demo user, opens no R2 or Redis connection and does not read `.env` files.
Not needed (verified in code): `system_settings` (a missing key reads as its default) and `home_modules` (none = empty Discover page; admins create them).

**The admin is opt-in.** `ADMIN_EMAIL`/`ADMIN_PASSWORD` are **ignored unless you pass `--create-admin`** (`ADMIN_EMAIL` doubles as the team mailbox and `.env.production.example` ships a placeholder password, so a half-set or placeholder env
must not stop the plans). With the flag both must be set; the password must not be the former dev admin default (refused whatever `NODE_ENV` is), a `<...>` placeholder, or shorter than 12 characters; an existing account is never modified and a non-admin
account is never promoted. Use only letters, digits and `-_.` in a generated password: compose `env_file` expands `$` and treats ` #` as a comment, which would silently change the password. Sign in at once to verify it.

**`exec` sees only the environment the container was created with.** Editing `infra/.env.production` now changes nothing for `c exec -T api ...` (a recreate, `c up -d --force-recreate api`, is a restart of a live service; avoid it). If the
admin pair is not in the running container, run the plan step without `--create-admin` first (that is what fixes registration) and create the admin later after a normal recreate or deploy. `docker inspect` of the api, worker, migrate and
backup containers shows `ADMIN_PASSWORD` while it is in the env file; blanking it takes effect only after a recreate.

Refusal timing: every refusal that can be decided by reading (bad flags, a bad admin pair, a non-admin account on `ADMIN_EMAIL`, `--expect-database` mismatch, missing room templates) happens **before the first write**. The only refusal
after writes is the default-plan count, which is re-checked on every run (re-running is safe).

Gate: the owner's go for G-D1 covers it (it writes plans and templates into a database that has none; take the counts below before the run). Run it right after `infra/deploy.sh` reports a healthy api, from the deployment checkout, never during a demo:

```bash
c ps api                                                                  # api Up (healthy), and it is the image of this checkout (deploy.sh just built it)
c exec -T api ls /app/api/dist/bootstrap/cli.js /app/seed/rooms/index.json   # both exist; if not, the image predates the bootstrap: STOP (redeploy origin/main)
c exec -T postgres psql -U keyif -d keyif -At -c "SELECT (SELECT count(*) FROM plan_definitions) AS plans, (SELECT count(*) FROM users) AS users, (SELECT count(*) FROM rooms WHERE is_template) AS templates"   # expect 0|0|0 on a fresh live DB
c exec -T api node /app/api/dist/bootstrap/cli.js --expect-database keyif 2>&1 | tee "$BK/bootstrap-$(stamp).txt"; echo "bootstrap exit ${PIPESTATUS[0]}"
# later, only if the admin pair is in the running container's environment (see above):
#   c exec -T api node /app/api/dist/bootstrap/cli.js --expect-database keyif --create-admin
```

Expected output (credentials and hashes are never printed; non-bootstrap errors are printed by name and code only): `bootstrap: database=keyif NODE_ENV=production`, `plans: created [user_free, ..., vendor_pro_annual] updated [] kept []`,
`room templates: 6 upserted, 12 openings`, `admin: not requested` (`admin: created` with `--create-admin`). Exit 0. A refusal prints `bootstrap failed: <reason>` and exits 1. `--expect-database keyif` makes a wrong target a refusal
before any write. Re-running is safe: `plans: ... kept [all six]`, `admin: existing`, no row changes.

```bash
c exec -T postgres psql -U keyif -d keyif -v ON_ERROR_STOP=1 -At <<'SQL'
SELECT code || ':' || audience || ':' || is_default FROM plan_definitions ORDER BY audience, sort_order;     -- 6 rows; vendor_free and user_free are true
SELECT count(*) AS room_templates FROM rooms WHERE is_template;                                              -- 6
SELECT count(*) AS admins FROM users WHERE role = 'ADMIN';                                                   -- 1 after --create-admin, else 0
SELECT (SELECT count(*) FROM vendor_profiles) AS vendors, (SELECT count(*) FROM products) AS products;       -- 0 | 0 until the import
SQL
```

A first sign-up on `renoda.app` (the owner's own account) proves registration works.
Undo (before any real user exists): `DELETE FROM plan_definitions` fails once a subscription or vendor references a plan, so use the pre-deploy dump (section 6.2) rather than ad hoc deletes if anything looks wrong.

## 3. After the deploy: importer preflight (read-only)

### 3.1 Live checks

```bash
precheck keyif && echo "GO: the surface-integrity precheck still passes on live" || echo "STOP: do not run the importer"      # confirms 1.1 and 1.5
c exec -T postgres psql -U keyif -d keyif -v ON_ERROR_STOP=1 -At <<'SQL'
SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL;      -- 0
SELECT to_regclass('public.catalog_import_batches') IS NOT NULL AS provenance_tables;               -- t
SELECT count(*) FROM catalog_import_batches;                                                         -- 0 before the first apply
SELECT count(*) AS active_leaves FROM categories c WHERE c.status = 'ACTIVE' AND NOT EXISTS (SELECT 1 FROM categories x WHERE x.parent_id = c.id);  -- plan BLOCKs if any of the 66 used leaves is missing
SELECT count(*) AS vendor_free FROM plan_definitions WHERE code = 'vendor_free';                     -- 1
SQL
```

The importer's `plan` (3.4) is the authoritative preflight for categories, placement rules and `vendor_free` (a database without the plan stops it at once with `plan_vendor_free_missing` and exit 2: run 2.1); the queries above (column names checked against the schema, run read-only on `keyif_catalog_e2e`) only give early sight.

### 3.2 `self-check` and `smoke` (no database, no network, no secrets)

```bash
infra/catalog-import.sh self-check
infra/catalog-import.sh smoke
```

`self-check` must print `"ok":true`, `"gitSha"` equal to `git rev-parse --short=12 HEAD`, `"records":267`, `"objects":1068`, `"bytes":711783057`, and
`"uploadPlanSha256":"8381f04777faadcdd2c4109ba2db5d1881f7ce0956a34eae61ef05d2adadd818"`, plus the pins (selection `7e78ed6c…`, roles `2eb2704c…`, leaves `4ff6a88e…`,
defaults `e0b074d6e5…`, seed metadata `4dc64667…`, heightmaps `5018b532…`). `smoke` must print `"ok":true` with all 13 checks `true`. Any other output: STOP.

### 3.3 The scratch directory (owner scp, sha-verified)

Layout the importer reads (`--scratch`): `in/{manifests,registry,report}.json` (pins `2d1b38d1…`, `caa0e1c0…`, `7c15cbcd…`), `bundle/seed-export.tar` and `.sha256`
(tar sha256 must be `ba21e8523209789517c9180b85741052268a2ac198b98cbda1f32767664731ee`, the one the stage was bound to), `out/` (the stage output including `derived/`).
After CV2-14a the stage was re-run: `out/stage.json` must have sha256 `23dbc210d548f73078cb167edb252cfe52a2f2523c5972f6a28cd8e03a405320` (it binds the new defaults sha; `derived/` and the tar are unchanged). An older copy fails closed at `verify` with `stage_inputs_mismatch`: re-copy `out/`. Never copy `out.pre-cv2-14a`.

```bash
export SCRATCH_DIR=$HOME/catalog-scratch/cv2-05b
mkdir -p "$SCRATCH_DIR" && chmod 700 "$SCRATCH_DIR"
# from the Mac, in the owner's pane (host alias = the one used for the ssh pane; the tar is ~0.7 GB):
#   scp -r ~/catalog-scratch/cv2-05b-3/{in,out,bundle} <ai-server-host>:catalog-scratch/cv2-05b/
( cd "$SCRATCH_DIR" && sha256sum in/*.json bundle/seed-export.tar out/stage.json && cat bundle/seed-export.tar.sha256 )
```

### 3.4 `verify` and `plan`

Evidence files go to a new name per run (`noclobber`); `pipefail` makes a failed importer visible, and the exit code is printed from `PIPESTATUS`.

```bash
infra/catalog-import.sh verify --scratch "$SCRATCH_DIR"       # offline; expect "selected":267 and "bundle":{"sha256":"ba21e852…","files":1063,"bytes":708870254}
UTC=$(stamp)
infra/catalog-import.sh plan --scratch "$SCRATCH_DIR" | tee "$BK/plan-$UTC.json"; echo "plan exit ${PIPESTATUS[0]}"
```

`plan` first prints the target (`{"database":"keyif","schema":"public","port":5432,"bucket":"renoda-demo"}`: anything else exits 5), then
`{"counts":{"CREATE":267,"NOOP":0,"CONFLICT":0,"BLOCK":0},"planSha256":"…","uploadPlanSha256":"8381f047…","objects":1068,"bytes":711783057,"issues":[]}`.
Any CONFLICT or BLOCK is a stop for the owner. The owner approves the live `planSha256` printed here (the plan body carries the defaults sha, fixture types and prices, so no earlier local value applies). `plan` and `snapshot` run in a read-only database session.

Exit codes: 0 ok, 2 gate/pin/bundle failure or BLOCK (no writes), 3 conflicts, 4 stale plan, 5 unexpected target.

## 4. R2 upload (05c, G-R1)

The owner's go quotes: `uploadPlanSha256`, 1,068 objects, 711,783,057 bytes, bucket `renoda-demo`, the `_probe/` key. All steps use the wrapper (the live profile requires the first 12 hex of the digest as `--ack`; that proves
transcription, the owner's go is the consent).

```bash
U=8381f04777faadcdd2c4109ba2db5d1881f7ce0956a34eae61ef05d2adadd818      # the value `plan` printed and the owner approved
UTC=$(stamp)
# 4.1 If-None-Match probe on real R2 (writes the single key _probe/if-none-match twice; the digest args only satisfy the live profile's ack rule)
infra/catalog-import.sh probe --plan-sha256 "$U" --ack "${U:0:12}" --yes; echo "probe exit $?"
# 4.2 upload (resume = rerun; an existing equal object is skipped, a different one is object_exists_different = STOP)
infra/catalog-import.sh upload --scratch "$SCRATCH_DIR" --upload-plan-sha256 "$U" --ack "${U:0:12}" --yes | tee "$BK/upload-$UTC.json"; echo "upload exit ${PIPESTATUS[0]}"
# 4.3 verification: importer report (HEAD of every plan key, sample re-hash through the public URL)
infra/catalog-import.sh report --scratch "$SCRATCH_DIR" --sample 25; echo "report exit $?"
```

`report` before the apply says `ok:false` for the missing product rows; the object lines (`objects.equal` 1068, `missing` 0, `different` 0) and `publicSample` (25 ok, 0 failed) are what 4.3 checks. The
`If-None-Match` probe result decides `--conditional`: if R2 does not enforce it, add `--conditional head-then-put` to the upload.

Post-upload inventory (evidence), repeating the 1.6 listing command into `$BK/r2-products-after-$UTC.txt` (`AFTER=...`):

```bash
echo "plan keys missing after the upload: $(LC_ALL=C comm -23 "$PLAN_KEYS" <(keys "$AFTER") | wc -l)"       # must be 0
echo "plan keys that already existed before: $(LC_ALL=C comm -12 "$PLAN_KEYS" <(keys "$BEFORE") | wc -l)"   # must be 0 (then every plan key was added by this run)
```

The before/after inventories are evidence only. **A purge is never derived from their difference** (vendors write to the same prefix between the two listings).

## 5. Live apply (05d, G-B1 then G-A1)

1. A fresh dump taken after the deploy and the upload, under its own name, then the restore rehearsal of 1.4 into scratch, then drop the scratch database. The owner accepts the dump (G-B1): file name, size, sha256.

```bash
UTC=$(stamp); DUMP="$BK/pre-apply-$UTC.dump"          # a new name; the pre-deploy dump stays untouched
c exec -T postgres pg_dump -U keyif -Fc keyif > "$DUMP"
[[ -s "$DUMP" ]] && ls -l "$DUMP" && sha256sum "$DUMP" | tee "$DUMP.sha256" || echo "STOP: the dump is empty or missing"
# then repeat the 1.4 commands with this $DUMP, and drop the scratch database
```

2. Repeat 3.4 `plan` immediately before the go; the digest must equal the one quoted.
3. Owner go G-A1 quoting: plan sha256, counts (267 CREATE), the pre-apply dump's file name and sha256, the defaults sha256 (`e0b074d6e5a1bd67bb0522a773cb920f0c657c086ba4a2bdd26a118dc3ba591c`), and the sentence
   **"the 267 products become publicly visible immediately"**. Do not apply during a demo.
4. Apply (one transaction, advisory lock; the importer first HEADs one planned object through `https://assets.renoda.app`). Save the digest next to the log: the kill switch needs it.

```bash
P="<planSha256 from step 2>"
UTC=$(stamp)
echo "$P" > "$BK/apply-plan-sha256-$UTC.txt"
infra/catalog-import.sh apply --scratch "$SCRATCH_DIR" --plan-sha256 "$P" --ack "${P:0:12}" --yes | tee "$BK/apply-$UTC.json"; echo "apply exit ${PIPESTATUS[0]}"
infra/catalog-import.sh report --scratch "$SCRATCH_DIR" --sample 25; echo "report exit $?"
```

Expected report: `"ok":true`, `"products":{"present":267,"active":267,"bySource":{"abo":212,"renoda-fixture":27,"renoda-sam3d":28}}`, `"urlsOk":267`, `"vendorsBound":2`,
`"objects":{"checked":1068,"equal":1068,"missing":0,"different":0}`, `"problems":[]`. `apply` is create-only: a rerun is a no-op and writes no batch row. The independent closing verification is §3.2 of the spec
(`CV2-05d-validation.md`).

**DB check after the report (CV2-14 14a; `plan`, `report` and `verify` cannot see this drift, they classify by `recordSha256`).** The seed carries `fixture_type` PENDANT for the three
`plafonyer` and two `tavan-vantilatoru` products and the five whole beds in `yatak` at the `yatak` price band (10,000 to 45,000 TL). Run read-only on the live DB and compare:

```sql
SELECT c.slug, p.fixture_type, count(*) FROM products p JOIN categories c ON c.id = p.category_id JOIN catalog_source_products sp ON sp.product_id = p.id
 WHERE c.slug IN ('plafonyer','tavan-vantilatoru','yatak','yatak-basligi') GROUP BY 1,2 ORDER BY 1,2;
-- expect plafonyer|PENDANT|3, tavan-vantilatoru|PENDANT|2, yatak|NONE|14 (9 beds from A plus the 5 whole beds), and no yatak-basligi row from the seed
SELECT p.id, p.price FROM products p WHERE p.id IN ('8bef46dc-5c1b-55bd-b3be-804e0f33e0ed','ba16a3e2-bf14-57d1-be92-0129c68612f9','596bd265-a81a-593a-816f-57b3b61a7186','58be37f2-1c62-5883-ba67-cf058362a6df','cea79442-ed31-59b2-84a7-b8be97f27cdc') ORDER BY 2;
-- expect 10150, 13800, 17650, 24200, 37950
```

Any other result: STOP (the importer is create-only; do not re-apply, ask for a guarded SQL correction like the migration `catalog_fixture_types`).

## 6. Kill switch, rollback, restore, break-glass

Look up the batch **with its digest** (the commands need `--plan-sha256` of the SEED batch; `rollback.ts` raises `batch_mismatch` otherwise):

```bash
c exec -T postgres psql -U keyif -d keyif -At -F ' | ' -c "SELECT id, kind, status, plan_sha256, created_at FROM catalog_import_batches ORDER BY created_at"
B="<id of the SEED batch>"; P="<its plan_sha256>"
```

Order: **deactivate**, verify, then **rollback** (`rollback.ts` documents "run rollback after deactivate"). Each command prints its exit code:

```bash
infra/catalog-import.sh deactivate --batch "$B" --plan-sha256 "$P" --ack "${P:0:12}" --yes; echo "exit $?"     # hides all 267 at once; reversible
# verify: the public API no longer lists them; then, only if the products must go:
infra/catalog-import.sh rollback   --batch "$B" --plan-sha256 "$P" --ack "${P:0:12}" --yes; echo "exit $?"     # deletes unreferenced products, keeps referenced ones (exit 3), never deletes objects
infra/catalog-import.sh reactivate --batch "$B" --plan-sha256 "$P" --ack "${P:0:12}" --yes; echo "exit $?"     # only products the deactivate itself changed
```

The wrapper refuses `rollback --purge-objects` (local profiles only).

### 6.1 Break-glass: the wrapper refuses during a half-failed deploy

The wrapper refuses a dirty checkout, an image not built for HEAD, a running `api` on another image, a failing `compose ps` and a HEAD outside `origin/main`; these are plausible exactly when the kill switch is needed. In that order of preference:

1. **Remove the cause**: `git checkout --detach origin/main` (or the tag that is serving), `c build api` for that commit if its image is missing, finish or revert the deploy (`infra/deploy.sh <previous tag>`), then use the wrapper.
2. **Containment without the importer**: `c stop web` takes the whole site (renoda.app and m.renoda.app) offline immediately and changes no data; `c start web` reverses it. Use it first if the products must disappear faster than a fix.
3. **Manual deactivate, owner's go, last**: the same statements as the importer's `deactivate` (only `ACTIVE`, not deleted, content version restored so the products do not fall into the moderation queue), and it saves the ids for a manual reactivate.
   This bypasses the importer's audit batch row: record what you did in the incident note.

```bash
UTC=$(stamp)
c exec -T postgres psql -U keyif -d keyif -q -At -v ON_ERROR_STOP=1 -v batch="$B" -f - > "$BK/breakglass-deactivated-$UTC.txt" <<'SQL'
BEGIN;
CREATE TEMP TABLE bg ON COMMIT DROP AS
  SELECT p.id, p.content_version, p.content_updated_at
    FROM products p JOIN catalog_source_products s ON s.product_id = p.id
   WHERE s.batch_id = :'batch' AND p.status = 'ACTIVE' AND p.deleted_at IS NULL
     FOR UPDATE OF p;
UPDATE products SET status = 'INACTIVE' WHERE id IN (SELECT id FROM bg);
UPDATE products p SET content_version = bg.content_version, content_updated_at = bg.content_updated_at FROM bg WHERE p.id = bg.id;
SELECT id FROM bg ORDER BY id;
COMMIT;
SQL
wc -l < "$BK/breakglass-deactivated-$UTC.txt"       # the number of products hidden
```

(Rehearsed locally for syntax and a zero-row batch only. The importer's own `reactivate` does not know about a manual deactivate; to undo it, set `status = 'ACTIVE'` for exactly the saved ids, again restoring `content_version`.)

Once wave-2 siblings are attached (section 8), **never roll the API image back below 05v-2 (`family-read@1`, `family-collapse@1`) while attached siblings are ACTIVE**: the old API would list each of them as its own card. Deactivate the attach batches first (8.7), then redeploy the old tag. The manual statements below hide only the products of `catalog_source_products` (anchors); for siblings use the wrapper's `deactivate --kind attach`, which also works with the api down.

### 6.2 Last-resort database restore (restore first, swap after; the live database is never dropped before a verified copy exists)

Which dump: the **pre-apply** dump matches the running image and schema, so after the swap `c start api worker backup` is enough. The **pre-deploy** dump has the old schema: after the swap redeploy the previous tag
(`infra/deploy.sh <previous tag>`) instead of `c start`, never the new image. The daily plain-SQL backup is a different artefact. Every write since the dump is lost.

```bash
DUMP="$BK/<pre-apply-or-pre-deploy>-<UTC>.dump"; UTC=$(stamp)
(
  set -euo pipefail
  [[ -s "$DUMP" ]] || { echo "STOP: no dump" >&2; exit 1; }
  ( cd "$(dirname "$DUMP")" && sha256sum -c "$(basename "$DUMP").sha256" )
  c exec -T postgres psql -U keyif -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE keyif_restored"
  c exec -T postgres pg_restore -U keyif -d keyif_restored --no-owner --exit-on-error < "$DUMP"
  for d in keyif keyif_restored; do echo -n "$d products="; c exec -T postgres psql -U keyif -d "$d" -At -c 'SELECT count(*) FROM products'; done   # compare by eye with what you expect from the dump; 1.4's checks apply
  read -r -p "swap keyif for keyif_restored? type yes: " ok; [[ "$ok" == yes ]]
  c stop api worker backup
  c exec -T postgres psql -U keyif -d postgres -v ON_ERROR_STOP=1 -c "ALTER DATABASE keyif RENAME TO keyif_broken_$UTC"        # fails (no FORCE) while anything is connected
  c exec -T postgres psql -U keyif -d postgres -v ON_ERROR_STOP=1 -c "ALTER DATABASE keyif_restored RENAME TO keyif" \
    || { c exec -T postgres psql -U keyif -d postgres -v ON_ERROR_STOP=1 -c "ALTER DATABASE keyif_broken_$UTC RENAME TO keyif"; echo "swap failed, original restored" >&2; exit 1; }
  echo "swapped; the old database is keyif_broken_$UTC (keep it for forensics and to undo)"
)
# afterwards: `c start api worker backup` (pre-apply dump) or `infra/deploy.sh <previous tag>` (pre-deploy dump)
```

If the **first** rename fails (a connection remains), the block exits with `api`, `worker` and `backup` stopped, `keyif` untouched and `keyif_restored` left behind: run `c start api worker backup`, drop the leftover
(`c exec -T postgres psql -U keyif -d postgres -v ON_ERROR_STOP=1 -c "DROP DATABASE keyif_restored WITH (FORCE)"`), find what holds a connection (`SELECT pid, usename, application_name, state FROM pg_stat_activity WHERE datname = 'keyif'`) and start over.
If the second rename fails the block renames the original back itself; start the services as above.

Rehearsed locally with scratch databases (restore into `_restored`, counts equal, both renames, rename-back path written but not exercised).

### 6.3 R2

R2 has no restore: uploaded objects are immutable orphans until a row references them, and the default is to leave them. A purge, only with the owner's explicit approval, only after `rollback` removed the rows (never while the batch is
`APPLIED`), and **only of keys that are in the 1,068-key plan list and were absent from the before inventory** (`untested`, outside the importer; run inside the `backup` service image as in 1.6):

```bash
LC_ALL=C comm -23 "$PLAN_KEYS" <(keys "$BEFORE") > "$BK/purge-keys-$UTC.txt"       # a subset of the plan keys by construction; never from a before/after difference
wc -l < "$BK/purge-keys-$UTC.txt"                                                  # expect 1068; read the first and last lines before going on
# each key below is deleted with: aws --endpoint-url "$S3_ENDPOINT" s3 rm "s3://$S3_BUCKET/<key>"   (one at a time, inside the backup-image container as in 1.6)
```

## 7. What the wrapper refuses (for the operator)

`stage`, `generate`, `local-seed`, `cleanup-demo-objects` (Mac/local only); `--profile`, `--tool-commit`; `--metadata` with `apply`/`upload` (the live apply needs the bundle path so `family_original_key` exists, review m10);
`:` or `,` in `--scratch`; `--kind` other than `seed` or `attach`, `--kind attach` with `verify`, `snapshot`, `probe`, `self-check`, `smoke` or `--metadata`, `--max-chunks` outside `apply --kind attach`, `--wave` outside the attach kill switch or together with `--batch`; for `apply --kind attach` also an `api` that is not running on this image or does not report `family-read@1` and `family-collapse@1` (8.6); a dirty checkout; an image that is missing or built from another commit; a write mode without `--yes`; for writes also a running `api` on another image, a failing `compose ps`, an unknown `origin/main`
and a HEAD that is not contained in `origin/main`; a `$` in a value of `.env.production` that the importer reads (compose would truncate it). It unsets ambient `DATABASE_URL`, `S3_*`, `ASSET_PUBLIC_URL`, `CATALOG_IMPORT_LIVE`,
`COMPOSE_PROFILES` and `GIT_SHA` from your shell before compose runs (a variable exported in your shell would otherwise beat the env file), blanks the R2 key pair for modes that never use the store (everything except `upload`,
`probe`, `report`), and runs `compose run` with `-T`. `self-check`, `smoke` and `verify` run with `--network none`, a read-only root filesystem, all capabilities dropped and no environment file.

## 8. Wave 2: attach the ABO siblings to their anchors (CV2-05v-6c; **untested on the server**)

Spec: `CV2-05v-2-6-wave2-spec.md` rev 3b, sections 9 and 11. Evidence of the local rehearsal: `CV2-05v-6c-validation.md`. Every statement below that touches the live host is **untested**; the importer, the wrapper and the capability probe were rehearsed locally (scratch database, loopback fake S3, stub `docker`).

**What it does.** About 2,700 sibling models (717 of the 267 seeded families, about 2,009 of the wave-1 families) become ordinary `Product` rows that are **members of their anchor's `ProductFamily`**; the public API shows one card per family. Nothing existing is updated: anchors, their prices, names, statuses and memberships stay exactly as they are. A family is attached by whole families, a chunk is one transaction.

**The hard invariant: no duplicate cards.** Siblings are ACTIVE products and appear in every listing the moment they are inserted, so the collapse code (`family-read@1` from 05v-2a, `family-collapse@1` from 05v-2b) must be serving **before** the first one exists. The wrapper enforces it (below); and **never roll the API image back below 05v-2 while attached siblings are ACTIVE** (the old API would list every sibling as its own card): run `deactivate --kind attach` first (8.7), then redeploy the old tag.

**Inputs** (`--scratch DIR`, mounted read-only; same sha-verified owner scp as 3.3):

| path | content |
| ---- | ------- |
| `in/manifests.json`, `registry.json`, `report.json` | the pinned run-2 inputs (the report must carry the `bulk` block; the gate is recomputed) |
| `in/sibling_of_seeded.json`, `selection-r4-bulk.json`, `selection-r4-families.json` | the frozen selection and the families file (its sha256 is the **families sha**, see 8.7) |
| `in/variant-labels-r1.json` | option labels, axes, swatch colours, photo-chip and hold flags (owner-reviewed at G-L) |
| `bundle/seed-export.tar` + `.sha256` | the SIBLING bytes only (primary and mobile GLBs, images), same tar format as the seed bundle |
| `out/stage.json`, `out/derived/` | the stage output for the sibling models (height maps, derived mobile files) |

The pins of these files are constants in `packages/catalog-manifest/src/family-attach-types.ts` (`FAMILY_ATTACH_PINS`). **Until a reviewed commit fills them every attach command stops with `bulk_pins_unset` (exit 2) and nothing is read, planned or written.** The producer of the sibling bundle and of `out/` (the 05f3 generalisation of `export-cv2-05b.py` and `stage`) is not part of this change; do not start the sequence below before the pins and the scratch set exist.

### 8.1 Order of events

| step | what | gate | section |
| ---- | ---- | ---- | ------- |
| 1 | `infra/deploy.sh origin/main` with 05v-2a, 2b and the two family migrations; post-deploy checks incl. the capability probe | **G-D1** | 8.2 |
| 2 | the owner reviews the label coverage report and a sample of labels | **G-L** | 8.3 |
| 3 | the sibling smoke sheet (05f section 5, private artifact) is approved for the sibling set | **G-S** | 8.3 |
| 4 | scratch directory, `plan --kind attach` (read-only), STAGED / CONFLICT list reviewed | none | 8.4 |
| 5 | R2 upload of the plan's objects (printed objects and bytes) | **G-R1** | 8.5 |
| 6 | fresh dump and restore rehearsal | **G-B1** | 8.6 |
| 7 | canary: `apply --kind attach --max-chunks 1`, `report`, a phone check | **G-A1** | 8.6 |
| 8 | the remaining chunks: re-plan (new digest), approval, `apply`, `report`, 05f4 verification | **G-A2** (3a, 3b and 4 deployed first) | 8.6 |
| - | kill switch, rollback | as needed | 8.7 |

The 717 siblings of the **seeded** families only need the seed to be live and may run steps 4 to 8 before wave 1; the planner makes both sub-waves one operation (`family_not_bound` stages the siblings of an anchor that wave 1 has not imported yet).

### 8.2 G-D1: deploy and the first checks

Same rehearsal as 1.5 (the `migrate deploy` copy now includes `20261029110000_product_families`, `20261030090000_catalog_family_provenance` and `20261030100000_family_axis_material`; confirm which of them are already applied before wording the go). After `infra/deploy.sh origin/main`:

```bash
# the provenance and family tables exist and are empty
c exec -T postgres psql -U keyif -d keyif -v ON_ERROR_STOP=1 -At <<'SQL'
SELECT (SELECT count(*) FROM product_families) AS families, (SELECT count(*) FROM product_family_members) AS members, (SELECT count(*) FROM catalog_source_families) AS source_families;   -- 0|0|0
SELECT count(*) FROM catalog_import_batches WHERE kind = 'FAMILY_ATTACH';                                                                                                                     -- 0
SELECT count(*) FROM catalog_source_models m JOIN catalog_source_products p ON p.id = m.source_product_id WHERE m.product_id <> p.product_id;                                                   -- 0 (no sibling model yet)
SQL
# the capability probe, by hand: the same call the wrapper makes before every attach apply
c exec -T api node -e 'fetch("http://127.0.0.1:"+(process.env.API_PORT||3000)+"/api/v1/health").then(r=>r.json()).then(j=>console.log(JSON.stringify(j.capabilities)))'
#   expect: ["family-read@1","family-collapse@1"]; anything else (no key, one key): STOP, the running api is not 05v-2a+2b
```

Capture the five golden listing queries of 05v-7 (`GET /api/v1/products` pages) before and after the deploy; total and ids must be equal (zero memberships: the collapse is the identity). The public credits page must be unchanged.

### 8.3 G-L and G-S (owner review, no command)

G-L: the label coverage report of 05v-5 (how many families got colour, material and size words, how many a photo chip, how many members are held for identical photos) and a sample of labels. G-S: the sibling smoke sheet. Held siblings (`label_indistinguishable`) are simply not imported; their count belongs to the G-L text.

### 8.4 The scratch directory and `plan --kind attach` (read-only)

```bash
export SCRATCH_DIR=$HOME/catalog-scratch/cv2-05v-attach
mkdir -p "$SCRATCH_DIR" && chmod 700 "$SCRATCH_DIR"
# owner scp from the Mac (in the owner's pane), then verify the shas as in 3.3:
( cd "$SCRATCH_DIR" && sha256sum in/*.json bundle/seed-export.tar out/stage.json && cat bundle/seed-export.tar.sha256 )
UTC=$(stamp)
infra/catalog-import.sh plan --kind attach --scratch "$SCRATCH_DIR" | tee "$BK/attach-plan-$UTC.json"; echo "plan exit ${PIPESTATUS[0]}"
```

`plan` verifies every pin and the gate recompute first (a wrong input stops with `input_pin_mismatch:*`, `gate_recompute_mismatch`, `anchor_mismatch:<productKey>` and exit 2, before any classification), prints the target (`{"database":"keyif",...}`: anything else exits 5) and then:

* `counts`: `families` and `members` per class (CREATE, NOOP, STAGED, CONFLICT, BLOCK), `codes` (`<CLASS>:<code>` to number), `mountDiffers`, `withheldAnchorInactive`, `createInUnpackedFamilies` (planned but never applied), `waves`;
* `chunks`: chunk 0 is a stratified canary of at most 25 families and 100 new products of the first wave, then chunks of whole families up to 500 products; `canary.covered` and `canary.uncovered` name the strata (axis class, mount, photo chip, mount-differing) it does and does not contain;
* `objects` and `bytes`: the **G-R1 figures**, computed as the sum over the CREATE members of `1 + (mobile ? 1 : 0) + images` objects; `uploadPlanSha256`, `planSha256`;
* `issues`: every BLOCK and CONFLICT member.

Exit codes: 0 ok (STAGED is reported, not an error), 2 gate / pin / BLOCK / `anchor_mismatch` (no writes), 3 CONFLICT, 4 stale plan, 5 unexpected target. **A BLOCK or a CONFLICT anywhere stops the apply** (`plan_blocked`, `plan_conflict`); fix the cause and plan again. STAGED is the normal waiting state: `family_not_bound` (the anchor is not imported yet), `anchor_inactive` (decision OD-3: new siblings wait while the anchor is INACTIVE; already attached siblings are untouched), `anchor_withdrawn`, `anchor_not_object`, `family_category_diverged`, `label_indistinguishable`.

Remedies for the CONFLICT classes (nothing is repaired by the importer, which never updates a row):

* `member_changed` (a bound sibling's `record_sha256` differs from the input): the input changed after the sibling went live. Investigate which file changed; then either restore the pinned input, or roll back that batch (8.7) and plan again, or have the owner approve a re-pin.
* `member_foreign_binding` (the model is bound to another family key or product): provenance and the input disagree. Investigate; the same two options.
* `id_taken`, `slug_taken`, `family_id_taken`, `family_vendor_mismatch`, `family_anchor_not_member`: a row that the importer did not create already holds the deterministic id, slug or family. Inspect it (`SELECT ... WHERE id = ...`), decide with the owner whether it is stale; the importer will not adopt it.

An admin restoring thousands of listings through a quota-checked path (`entitlements.service.ts`, `listing.activate`) can fail for the placeholder importer vendor, because the importer itself bypasses the quota. For a mass restore use `reactivate --kind attach` (8.7), not the admin UI.

### 8.5 G-R1: the R2 upload

The owner's go quotes `uploadPlanSha256`, the object count and the byte total printed by `plan`, bucket `renoda-demo`. The key layout is per sibling (`products/<siblingProductId>/assets/<assetId>.glb`, `.mobile.glb`, `images/<imageId>.<ext>`); no seed or anchor object is touched, and an existing key with other bytes is `object_exists_different` (STOP).

```bash
U="<uploadPlanSha256 from the plan>"
UTC=$(stamp)
# the If-None-Match probe of 4.1 was done for the seed; repeat it when more than a day has passed or R2 settings changed
infra/catalog-import.sh upload --kind attach --scratch "$SCRATCH_DIR" --upload-plan-sha256 "$U" --ack "${U:0:12}" --yes | tee "$BK/attach-upload-$UTC.json"; echo "upload exit ${PIPESTATUS[0]}"
```

`upload` checks the bundle first (exactly the sibling files, sizes and index, `bundle_file_missing` / `bundle_file_extra`) and HEAD-classifies every key before the first PUT; resume = rerun (an equal object is skipped), `--conditional head-then-put` only if the 4.1 probe says R2 does not enforce `If-None-Match`. The final line `{"objects":N,"bytes":B,"uploaded":U,"equal":E}` is the evidence; `objects` and `bytes` equal the plan's figures. Post-upload inventory as in 4 (plan keys only; a purge is never derived from a before/after difference).

### 8.6 G-B1, G-A1 (canary) and G-A2

1. G-B1: a fresh dump after the deploy and the upload, named `pre-attach-$UTC.dump`, and the restore rehearsal of 1.4, exactly as in section 5 step 1.
2. Repeat `plan` immediately before the go; the digest must equal the quoted one.
3. **G-A1** quotes: the plan sha256, the counts, the canary strata, the dump's file name and sha256, and the sentence **"the canary's siblings become publicly visible immediately, as variants of their anchors"**. Do not apply during a demo.

```bash
P="<planSha256 from step 2>"
UTC=$(stamp)
echo "$P" > "$BK/attach-plan-sha256-$UTC.txt"
infra/catalog-import.sh apply  --kind attach --scratch "$SCRATCH_DIR" --plan-sha256 "$P" --ack "${P:0:12}" --yes --max-chunks 1 | tee "$BK/attach-apply-canary-$UTC.json"; echo "apply exit ${PIPESTATUS[0]}"
infra/catalog-import.sh report --kind attach --scratch "$SCRATCH_DIR" --sample 25; echo "report exit $?"
```

**The canary is enforced.** An `apply --kind attach` that would run **more than one chunk** is refused (`canary_required`, exit 2) unless it names, with `--after-canary BATCHID`, a **committed canary batch** (chunk 0 of a plan of this families file, `status APPLIED`, i.e. not rolled back); a batch that is not a canary, is rolled back, or belongs to another families file is `canary_unacknowledged`. So a forgotten `--max-chunks 1` at G-A1 cannot apply the whole plan under a one-chunk approval, and the canary's id (printed by the canary `apply` as `chunks[0].batchId`, also in the batch listing of 8.7) is the explicit acknowledgement for the rest. A run of exactly one chunk (`--max-chunks 1`, or a plan that has only one chunk left) needs none.

Before the first byte is written the wrapper's capability probe runs (below), the importer checks the kill-switch latch (8.7), recomputes the plan from a fresh read-only snapshot (`plan_stale` on any difference), validates the stage facts of **every** chunk it is about to run, and **before each chunk's BEGIN** it HEADs the primary and the mobile GLB **and every image** of **every** CREATE member of the chunk through `https://assets.renoda.app` (about 3-4 HEADs per sibling, 1,500 or more per chunk): one miss, non-200 status or length mismatch stops with `public_object_preflight_failed` before a write. Transient HEAD failures (timeout, dropped connection, 429, 5xx) are retried up to 3 attempts with 1 s then 3 s backoff; a definitive non-200 or a length mismatch still fails at once, and one pathological object can add up to ~64 s to `preflightMs` (the first failing object is printed to stderr as `public preflight: first failure <key> <reason>`). The measured duration of the canary (plan, HEADs and the chunk transaction, which holds the importer lock and `FOR SHARE` on the chunk's anchors the whole time) is the basis for sizing the remaining chunks: note it at G-A1, and if it is more than a few seconds per hundred products ask before G-A2. Inside the transaction (importer advisory lock, `lock_timeout 10s`, `statement_timeout 300s`) the chunk's families are re-planned with `FOR SHARE` and their slice must equal the approved slice; a drift stops that chunk with no write (`plan_stale`, exit 4) and leaves earlier chunks committed.

Expected after the canary: `report` prints `"ok":true`, `"problems":[]`, `families.applied` equal to the canary's family count, `members.attached` equal to its `created`, `members.pending` the rest, `objects` all `equal`, `publicSample` all ok, and one `{productKey, familyId, members}` line per family for the operations log. Then the **manual phone check**: one size family and one colour family: the card appears once, the picker lists the options, the editor swap and its undo work, the credits page shows one credit line per member.

4. **G-A2** (only after 05v-3a, 3b and 4 are deployed, so the pickers and the editor swap exist before the bulk of the siblings appears): `plan` again. The canary is applied, so this is a **resume plan**: `canary.alreadyRun` is true, the canary's members are NOOP, the remaining families are packed in ordinary chunks and the digest is **new** and must be approved again (counts show what remains).

```bash
P2="<the new planSha256, approved by the owner>"
CANARY="<batchId of the canary, printed by the G-A1 apply as chunks[0].batchId>"
infra/catalog-import.sh apply  --kind attach --scratch "$SCRATCH_DIR" --plan-sha256 "$P2" --ack "${P2:0:12}" --yes --after-canary "$CANARY" | tee "$BK/attach-apply-rest-$(stamp).json"; echo "apply exit ${PIPESTATUS[0]}"
infra/catalog-import.sh report --kind attach --scratch "$SCRATCH_DIR" --sample 25; echo "report exit $?"
```

A crashed or stopped run is resumed the same way (plan again, approve the new digest): completed families are NOOP. `apply` is create-only: a rerun with nothing left writes nothing and no batch row. After G-A2 the 05f4 verification is extended with: card count equals family count, every member URL answers 200, one credit line per member.

**The wrapper's capability probe (finding A1).** For `apply --kind attach` (and only for it) the wrapper refuses unless the `api` container is **running**, on **this checkout's image**, and answers `GET /api/v1/health` with both `family-read@1` and `family-collapse@1`; unlike every other mode "api down" is a refusal here. Messages: `it is down`, `it is not` (running), `another image (...)`, `docker compose ps failed`, `does not report family-read@1 family-collapse@1 (...)` (an old image has no `capabilities` key at all), `cannot read GET /api/v1/health` (down, non-200, malformed), `printed no verdict`. It fails closed and runs immediately before the write (one probe, right before `docker compose run`; the plan and the per-chunk HEADs that follow can take minutes). Remedy: finish the deploy of the commit that contains 05v-2a and 2b, wait for the api to be healthy, run the probe of 8.2 by hand, retry.

### 8.7 Kill switch and rollback (`--kind attach`)

Look up the batches with their digests (one `FAMILY_ATTACH` batch per chunk, each carries its wave and chunk index in `counts`):

```bash
c exec -T postgres psql -U keyif -d keyif -At -F ' | ' -c "SELECT id, status, plan_sha256, selection_sha256, counts->>'wave' AS wave, counts->>'canary' AS canary, counts->'chunk' AS chunk, created_at FROM catalog_import_batches WHERE kind = 'FAMILY_ATTACH' ORDER BY created_at"
F="<selection_sha256: the families file's sha256, identical for every batch>"
```

**Stop a running apply first.** `deactivate` and `rollback` act on the batches that exist when they start. The importer also throws a **latch** (below) that the apply checks before its next chunk and again inside the lock, so a chunk that has not started cannot commit after the kill; but a chunk that is **already inside its transaction** finishes first (the switch waits for the importer lock). Interrupt the running `apply` (Ctrl-C in its shell, then confirm with `ps` that no `catalog-import` container is left) before you rely on the result, and **do not resume an apply after a kill switch until the cause is fixed**: a resume plans the missing siblings again and creates them.

**The kill switch is a latch.** `deactivate` and `rollback --kind attach` write a persistent mark (a row of `system_settings`, key `catalog_import.attach_halted.<families sha>.<all|seeded|new>`: `all` when no `--wave`, the wave of the batch with `--batch`). While a mark covers a chunk's wave, `apply --kind attach` stops with `attach_halted` (exit 2) before it reads anything and before each further chunk. `reactivate --kind attach` removes the marks (all scopes without `--wave`; only that wave's mark with `--wave` or `--batch`: a whole-file mark is not lifted by a wave-level `reactivate`, the summary line prints `stillHalted`). To lift the latch after a rollback, run `reactivate` with the same digest (it succeeds when it clears a mark, even if no sibling is left to reactivate). Inspect: `SELECT key, value FROM system_settings WHERE key LIKE 'catalog_import.attach_halted.%'`.

**A switch that matches nothing is an error.** A digest that matches no `FAMILY_ATTACH` batch, or a `deactivate` / `reactivate` that finds nothing to walk (a wave with no batch), exits 2 with `no_matching_batches` and sets nothing; it is never a silent success. The command prints one `{"batch":...}` line per batch as it completes (so a failure on batch *k* still leaves the record of batches 1 to *k-1*) and a final `{"summary":{"batches","halted","cleared","stillHalted"}}` line; a Postgres lock or statement timeout is reported as `lock_timeout` / `statement_timeout`.

Order, fastest first: **deactivate**, verify, then **rollback** only if the siblings must go. `deactivate` and `reactivate` change only `status` of the batch's sibling products (only ACTIVE to INACTIVE, content versions restored, REACTIVATE only for products a DEACTIVATE changed); anchors, families and memberships are untouched. A family with fewer than two visible members stops being a card family and its default falls back dynamically.

```bash
# the wave-level kill switch: every non-rolled-back FAMILY_ATTACH batch of this families file, newest first, one transaction each, idempotent
infra/catalog-import.sh deactivate --kind attach --plan-sha256 "$F" --ack "${F:0:12}" --yes; echo "exit $?"
# only the second sub-wave (the 717 and the 2,009 share the families sha; --wave tells them apart)
infra/catalog-import.sh deactivate --kind attach --wave new    --plan-sha256 "$F" --ack "${F:0:12}" --yes
infra/catalog-import.sh deactivate --kind attach --wave seeded --plan-sha256 "$F" --ack "${F:0:12}" --yes
# one chunk: the digest is THAT batch's plan_sha256
infra/catalog-import.sh deactivate --kind attach --batch "$B" --plan-sha256 "$P" --ack "${P:0:12}" --yes
infra/catalog-import.sh reactivate --kind attach [--wave W | --batch B] ...      # the same arguments
infra/catalog-import.sh rollback   --kind attach [--wave W | --batch B] ...      # exit 3 when a sibling is retained
```

`rollback --kind attach` (one transaction per batch, under the importer lock, ownership from the persisted batch rows only):

1. removes the memberships of **every** sibling the batch created, including the ones that stay;
2. a sibling that anything else references (a saved design scene, favourite, review, inquiry, bundle, model request, ...) is **retained** as a standalone product and **set INACTIVE in the same transaction** (content version restored), so a rollback never leaves a standalone ACTIVE card and does not need a prior `deactivate`; its provenance rows stay; the others are deleted in FK order (images, model, assets, product);
3. a family this importer created that has no member besides its anchor left is removed with its provenance row (only when the creating batch is this one or already rolled back; a family of an otherwise active batch is never deleted because members became invisible; a family without a `catalog_source_families` row is never touched);
4. the batch row is kept: `ROLLED_BACK` only when nothing is retained; the outcome is written to `counts.rollback` (`removed`, `retained`, `familiesRemoved`), the retained ids are printed. A repeat is a no-op (or retries the retained ones once their references are gone).

A retained sibling is never re-attached by a later plan (it stays NOOP and INACTIVE); reconciling the retained ids by hand is the operator's task. The anchors' own batch cannot be rolled back under live siblings (`anchorHasSiblings`). Objects are never deleted by the importer (`rollback --purge-objects` is refused for `--kind attach`); R2 stays as in 6.3, only for plan-listed keys and with the owner. Schema rollback is the last resort and only after the batch rollback.

## 9. Wave 1 bulk: import the ABO anchors (CV2-05f3; **untested on the server**)

Spec: `CV2-05f3-bulk-importer.md` (sections 4 and 8 give the gates; this section gives the commands). One product per ABO family, `--kind bulk`, about 4,300 products,
10-12 GB in R2, canary first. Every command below is `infra/catalog-import.sh <mode> --kind bulk ...`; the wrapper forces the profile (`live`, or with
`--rehearsal` `live-rehearsal`), refuses a dirty checkout or an image of another commit, and never accepts `--profile` or `--tool-commit`.

### 9.1 Order of events (each gate is a separate owner go)

| step | gate | what |
|---|---|---|
| 0 | G-0 | r4 frozen (05f2d), run 2 admissible, pins filled; `05f3a` live first and alone |
| 1 | G-D1 | deploy of the importer image (`infra/deploy.sh origin/main`) |
| 2 | | server, offline: `verify` writes `out/anchors.json`; the exporter writes the shards; `verify` again; `stage` |
| 3 | G-P | `plan` (read-only): counts, per category, chunks, canary, `seedBound`, `placementMigration: present` |
| 4 | G-R1 | `upload` chunk by chunk, R2 inventory after = before + plan objects, `report` |
| 5 | G-B1 | fresh named dump, restore into `keyif_restore_rehearsal`, rehearsal (9.5), performance gate |
| 6 | G-A1 | fresh dump, `apply --max-chunks 1` (the canary), `report`, phone check |
| 7 | G-A2 | `apply --after-canary BATCHID`, `report` |

Rules for G-A1 and G-A2: no deploy and no worker or api restart until G-A2 ends; a fresh named dump right before each session.

### 9.2 The scratch directory

`DIR/in/` (run-2 `manifests.json`, `registry.json`, `report.json`, `sibling_of_seeded.json`, `selection-r4-bulk.json`, `selection-r4-families.json`),
`DIR/bundle/` (the shards and `bulk-export-index.json`), `DIR/out/` (writable by the operator's uid: `anchors.json`, `stage.json`, `upload-KKK.json`).

### 9.3 Server steps, offline (no database, no network; the container sees `out/` read-write and the rest read-only)

```bash
infra/catalog-import.sh verify --kind bulk --scratch DIR      # prints anchorsSha256, writes DIR/out/anchors.json (exactly those bytes)
df -h DIR                                                     # STOP below 30 GiB free after the expected sizes (export ~12 GB + stage + dump + restore)
python3 -I -B tools/catalog-cv2/export-cv2-05f3.py --run-dir RUNDIR --manifests-sha256 M --report-sha256 R --anchors-sha256 A --out DIR/bundle
infra/catalog-import.sh verify --kind bulk --scratch DIR      # now also scans the shards: prints bundle.indexSha256, files, bytes
infra/catalog-import.sh stage  --kind bulk --scratch DIR      # DIR/out/stage.json (canonical bytes); prints stageSha256
```

`RUNDIR` holds `dry-run/manifests.json`, `dry-run/report.json` and `anchors.json` (copy `DIR/out/anchors.json`). The plan binds `stageSha256` and
`exportIndexSha256`; `apply` refuses a plan that does not name the stage and index it loaded (`plan_stage_unbound`, `plan_stage_mismatch`).

### 9.4 Plan, upload, apply, report

```bash
infra/catalog-import.sh plan   --kind bulk --scratch DIR [--chunk-products N]
infra/catalog-import.sh upload --kind bulk --scratch DIR --upload-plan-sha256 U --ack 12HEX --yes [--chunk K]
infra/catalog-import.sh apply  --kind bulk --scratch DIR --plan-sha256 P --ack 12HEX --yes --max-chunks 1           # the canary
infra/catalog-import.sh apply  --kind bulk --scratch DIR --plan-sha256 P2 --ack 12HEX --yes --after-canary BATCHID  # P2 is the plan AFTER the canary
infra/catalog-import.sh report --kind bulk --scratch DIR [--sample N]
```

`--chunk-products N` (1 to 500, default 500) is part of the plan body, so it must be the same on every command of one run; lower it only when the
rehearsal measures more than 60 s per chunk. A rerun after a stop is `plan` again (committed records are NOOP in their unchanged chunks, so the sha
differs), the owner checks the counts, then `apply` with the new sha. Exit codes: 0, 2 BLOCK or stable error, 3 CONFLICT, 4 `plan_stale`, 5 `unexpected_target`.
`canary_too_large` (steps 1-4 of the canary above 100) stops the plan; `slug_duplicate_in_plan` BLOCKs it (a reviewed slug rule, then re-plan).

### 9.5 Rehearsal on the restored live copy (G-B1)

`--rehearsal` selects the `live-rehearsal` profile: database `keyif_restore_rehearsal` (the live URL with only the database name replaced), the
object store through the READ-ONLY R2 token in `~/.config/renoda/r2-readonly.env` (`R2_RO_ACCESS_KEY_ID`, `R2_RO_SECRET_ACCESS_KEY`, file mode 0600; the
directory a real directory of the operator that is not world-writable, 0775 is fine; a missing file is a refusal, never a fallback, and a file that holds the
read-write access key of `.env.production` is `r2_readonly_token_is_readwrite`). The production `DATABASE_URL` may end in `?schema=public`: that one suffix is carried
over to the rehearsal URL, any other query is refused. A rehearsal WRITE needs `HEAD` contained in `origin/main` like a live write (the gates deploy from main before the
rehearsal; a pre-merge rehearsal is not supported); it skips the api image check and the attach capability probe. Allowed: `plan`, `report`, `apply`, `rollback`, `deactivate`, `reactivate`, `snapshot`; refused: `upload`, `probe`,
`verify`, `stage`, `--purge-objects`, `--assets`, `--metadata`. The rehearsal is `apply` canary then all chunks, `report`, rollback of the last chunk and
re-apply, `deactivate --wave` and `reactivate --wave`, then the performance checks of spec 8 step 6.

### 9.6 Kill switch and rollback

```bash
infra/catalog-import.sh deactivate|reactivate|rollback --kind bulk --plan-sha256 BATCH_PLAN_SHA --ack 12HEX --yes --batch BATCHID
infra/catalog-import.sh deactivate|reactivate|rollback --kind bulk --plan-sha256 SELECTION_R4_BULK_SHA --ack 12HEX --yes --wave
```

`--batch` acts on one chunk (the digest is that batch's plan sha). `--wave` walks every not-rolled-back batch of the wave identity (r4 bulk selection sha
and run-2 report sha), newest first, one transaction each, idempotently; its digest is the r4 bulk selection sha. `deactivate --wave` and `rollback --wave`
set the halt latch first: a running `apply` stops before its next chunk commits (`bulk_halted`); `reactivate --wave` removes it. An anchor with siblings or
a reference (favorite, design, inquiry) is retained and reported (exit 3). R2 objects stay after a rollback (immutable, unreferenced); there is no live purge.

### 9.7 Notes for the operator

- **Per-chunk time.** Every chunk in the `apply` output carries `ms` (public-object preflight plus transaction), `preflightMs` and `txMs` (advisory lock, halt latch,
  the full per-chunk re-plan under FOR SHARE, the inserts, COMMIT). G-B1 confirms the 60 s budget per chunk from these numbers; lower `--chunk-products` otherwise.
  `preflightMs` includes HEAD retries (CV2-05f3): transient failures are retried up to 3 attempts with 1 s then 3 s backoff, so one pathological object can add up to ~64 s.
- **The preflight checks status and length, not the sha256 metadata** (a deviation from spec 4.7, on purpose). The sha256 metadata is answered only by the object
  store; `apply` holds no S3 credentials (least privilege, the wrapper blanks them for every mode but upload, probe and report). `upload` HEAD-verifies key, length,
  content type and sha256 metadata of every object, the plan binds the keys, and `report` re-checks every key afterwards.
- **After the canary every further chunk needs `--after-canary`**, also one chunk at a time (`--max-chunks 1` again) and also when the canary chunk itself has no
  CREATE work.
- **`deactivate --wave` on a wave with no batch yet** throws the latch (so an `apply` is refused with `bulk_halted` until `reactivate --wave`) and reports 0 batches.
  `rollback --wave` and `reactivate --wave` on a wave with nothing to act on are `no_matching_batches`.
- **Read-only modes (`plan`, `report`, `snapshot`), live or rehearsal, run only from a checkout whose HEAD is on `origin/main`**, because they receive the live Postgres role (the wrapper itself enforces main for writes only).
- **If the canary chunk has no CREATE work (for example all CONFLICT), the wave cannot continue:** every further chunk needs a committed canary batch. Resolve the conflicts, then `plan` again.

## 10. Surfaces W1a: the paint palette (`--kind surface`, CV2-16b1a; **untested on the server**)

Spec: `CV2-16b1a-surface-apply-paint.md` (§6 the importer, §10 the wave). 60 SURFACE products (`İç Cephe Boyası – …`, RS-001…RS-060, LITRE,
priced "tahmini") of `renoda-studyo` in `boya`, one 512 px WebP thumbnail each (60 objects, about 0.5 MB) under `catalog/surfaces/renoda-paint/<key>/<sha256>.webp`.
Every command is `infra/catalog-import.sh <mode> --kind surface ...` with the bulk rules: the profile is forced (`live`, or `live-rehearsal` with
`--rehearsal`), chunks of 25, canary first, `apply` needs the api RUNNING on this image. The wrapper refuses `generate`, `render`, `--profile scratch` and
`--purge-objects`. The input is the frozen set committed and pinned in the image (`surface-set-cv216-w1a.json`, `SURFACE_SET_PINS.w1a`); the scratch
directory carries only the thumbnails (`objects/<sha256>.webp`) and `out/`.

### 10.1 Order of events (each gate is a separate owner go)

| step | gate | what |
|---|---|---|
| 1 | G-D1 | deploy (M4 + api + worker image) after 16a W0a and W0b are live; backup, restore rehearsal, `migrate deploy` rehearsal with the M4 fingerprint check |
| 2 | | read-only facts (10.2) |
| 3 | | Mac: thumbnails into the scratch directory, `verify`; owner signs `out/sample-sheet.html`; scp to the server (sha-verified) |
| 4 | G-P | server: `verify`, `plan` (60 CREATE, vendor `bound`) — **plan only**: nothing is in R2 yet, so no apply can pass its public preflight |
| 5 | G-R1 | `upload`, then the public HEAD fact (10.2 f) and `report`'s object check |
| 6 | G-B1 | fresh dump, restore into `keyif_restore_rehearsal`; rehearsal: `plan`, `apply` canary + `--after-canary`, `report`, `deactivate --wave`, `reactivate --wave`, `rollback --wave`; drop the copy |
| 7 | G-A1 | fresh dump, `apply --max-chunks 1` (canary), phone check, `plan` again, `apply --after-canary BATCHID`, `report` (60 NOOP, ok) |
| 8 | | owner binding (`POST /admin/vendors/<id>/bind-owner`), inquiry on, quote request check (spec §10 step 7) |

The rehearsal apply HEADs every thumbnail through `https://assets.renoda.app`, so it runs only after G-R1.

### 10.2 Read-only facts (before step 4; on the rehearsal copy before M4, on live after M4)

```bash
c exec -T postgres psql -U "$POSTGRES_USER" -d keyif -At -c "SELECT conname, conkey, pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid='catalog_source_products'::regclass AND contype='c' ORDER BY 1"
#   before M4: exactly catalog_source_products_check {source,product_key} and catalog_source_products_source_check {source} (M4 refuses anything else)
#   after M4:  catalog_source_products_key_check, catalog_source_products_record_sha256_check, catalog_source_products_source_check
c exec -T postgres psql -U "$POSTGRES_USER" -d keyif -At -c "SELECT c.status, p.status, r.allowed_anchors FROM categories c JOIN categories p ON p.id=c.parent_id LEFT JOIN category_placement_rules r ON r.category_id=c.id WHERE c.slug='boya'"
#   expect ACTIVE|ACTIVE|{WALL,CEILING} (parent yuzey-malzemeleri)
c exec -T postgres psql -U "$POSTGRES_USER" -d keyif -At -c "SELECT b.slug, u.email FROM catalog_import_vendors b JOIN users u ON u.id=b.user_id WHERE b.slug='renoda-studyo'"
#   expect renoda-studyo|renoda-studyo@renoda.invalid (bound by the 05b SEED batch)
```

d) `plan` reports no CONFLICT (no collision with the 60 product ids and slugs). e) Both images (api, worker) are the deployed commit.
f) **After `upload`, before any apply** (the public preflight depends on it; the local dev bucket policy publishes only `products/*`):

```bash
curl -sI https://assets.renoda.app/catalog/surfaces/renoda-paint/kar-beyazi/8150efdf15ef11bb5770a7f6d32252675e03b6c70db35a45d30fe2607ea0531f.webp | head -n 5
#   expect HTTP 200 and content-length 18720, content-type image/webp; anything else: STOP (R2 custom domain does not serve the prefix)
```

### 10.3 The thumbnails: Mac only, never regenerated on Linux

The thumbnail shas are pinned in the frozen set and are reproducible only on the machine (libvips/libwebp build) that generated them. **Never run
`generate` or `render` on the server and never re-render on Linux**; the server only `verify`s the bytes it received.

```bash
# Mac, in the checkout of the deployed commit (offline):
node --import tsx apps/worker/src/catalog-import/cli.ts render --kind surface --scratch ~/catalog-scratch/cv216-w1a --repo "$PWD"   # writes objects/, compares with the pins
node --import tsx apps/worker/src/catalog-import/cli.ts verify --kind surface --scratch ~/catalog-scratch/cv216-w1a                  # out/verify.json, sha 0458273b…
# owner's pane: scp -r ~/catalog-scratch/cv216-w1a/{objects,out} <ai-server-host>:catalog-scratch/cv216-w1a/ ; compare `shasum -a 256` of every file on both sides
```

`render` is verify-only: it never rewrites the set or its pin (a regeneration is `generate`, a reviewed code change with a new pin).

### 10.4 Server commands

```bash
infra/catalog-import.sh verify --kind surface --scratch DIR      # out/ must be writable; prints setSha256, verifyReportSha256 (pinned)
infra/catalog-import.sh plan   --kind surface                    # prints planSha256, uploadPlanSha256, counts, vendor state
infra/catalog-import.sh upload --kind surface --scratch DIR --upload-plan-sha256 U --ack 12HEX --yes
infra/catalog-import.sh apply  --kind surface --plan-sha256 P --ack 12HEX --yes --max-chunks 1             # the canary
infra/catalog-import.sh apply  --kind surface --plan-sha256 P2 --ack 12HEX --yes --after-canary BATCHID   # P2 = plan after the canary
infra/catalog-import.sh report --kind surface                    # ok = 60 NOOP, every row and every object (length, sha256 metadata)
```

### 10.5 `BULK_SURFACE` batch rows (columns repurposed for this kind)

| column | holds |
|---|---|
| `selection_sha256` | frozen set sha (`SURFACE_SET_PINS.w1a.setSha256`) — wave identity, part 1 |
| `report_sha256` | its verify-report sha (`verifyReportSha256`) — wave identity, part 2 |
| `manifests_sha256` | `sources-cv216.json` sha |
| `registry_sha256` | `seed-import-defaults-cv216.json` sha |
| `upload_plan_sha256` | sha of the thumbnail object list |
| `metadata_sha256` | `paint-palette-cv216.json` sha |
| `counts` | `{create, families, noop, conflict, canary, chunk, chunks}` (`families` = the family key of this batch; + `vendorFingerprints` only when the batch created the vendor, never on live) |

The wave identity does not move when `sources-cv216.json` grows. Provenance: `catalog_source_products` (with `record_sha256`, the plan's NOOP test) and
three `catalog_source_textures` rows per product (`normal`/`roughness` shared ambientCG CC0, `thumbnail` the object).

### 10.6 Kill switch and rollback

```bash
infra/catalog-import.sh deactivate|reactivate|rollback --kind surface --plan-sha256 SET_SHA --ack 12HEX --yes --wave      # digest = frozen set sha
infra/catalog-import.sh deactivate|reactivate|rollback --kind surface --plan-sha256 BATCH_PLAN_SHA --ack 12HEX --yes --batch BATCHID
```

`deactivate --wave` / `rollback --wave` set the surface latch first (`surface_halted`); `reactivate --wave` clears it. Deactivate first: designs fall back to
their library preset and INACTIVE paints leave the listings and `/credits`. `rollback` only when the rows must go: texture rows, source product, image and
product are deleted (the spec row by ON DELETE CASCADE); a paint used in a saved design (or with a favourite, inquiry, variant) is retained and reported
(exit 3, batch stays APPLIED). R2 objects stay (content-addressed, possibly shared by later waves; `--purge-objects` is refused for this kind and on the
scratch profile); deletion is a separate owner decision. After the owner binding the vendor/user fingerprint changes, so a later rollback of the 05b SEED
batch keeps the vendor. Code rollback: deactivate first; M4 stays (its `--|` inverse is for scratch and rehearsal copies only and refuses while surface rows exist).

## 11. Objects 16c1: the Renoda Stüdyo surface spots (`--kind object`, CV2-16c1; **untested on the server**)

Spec: `CV2-16c1-spot-product.md` rev 5 (§3 the generator, §4 the importer, §7 the wave, §11 sizes and families, §11.10 normative). 9 OBJECT
products of `renoda-studyo` in `spot` (SPOT, CEILING, PIECE, priced "tahmini" by the pinned size table) in **2 SIZE families shown as 2 cards**: the
slim family `renoda-blender:spot-slim` (Ø80/100/120/150/200, default Ø100 = `renoda-blender:spot-slim-100`, the 16c2 default spot) and the cylinder
family `renoda-blender:spot-cyl` (Ø60/75/90/110, default Ø90). Per product 4 objects (primary GLB, mobile GLB, studio and room WebP; 36 objects in
all) under `catalog/objects/renoda-blender/<assetId>/<sha256>.<ext>`. Every command is `infra/catalog-import.sh <mode> --kind object ...` with the
surface rules: the profile is forced (`live`, or `live-rehearsal` with `--rehearsal`), **one chunk = one batch per family** (chunk 0, the canary, is the
slim family; then the cylinder family), `apply` needs the api
RUNNING on this image, the object latch (`object_halted`). The wrapper refuses `freeze`, `--profile scratch` and `--purge-objects`. The input is the
frozen set committed and pinned in the image (`object-set-cv216-16c1.json`, `OBJECT_SET_PINS.c1`); the scratch directory carries only `objects/` and
`out/`. **Until step 1 has run, `OBJECT_SET_PINS.c1` is null and every mode stops with `object_set_unpinned`.**

### 11.1 Order of events (each gate is a separate owner go)

| step | gate | what |
|---|---|---|
| 1 | | ai-server (owner's pane, no sudo, `--network none`): `gen_light.py` → scp `out/` to the Mac, `shasum -a 256` on both sides; Mac: `freeze`, `generate-seed-data`, `verify`; owner signs `out/sample-sheet.html`; set + pin go into the PR |
| 2 | G-D1 | PR (M5 `20261103120000_catalog_object_provenance`, worker, wrapper, data) after 16b1a M4 is live; backup, restore rehearsal, `migrate deploy` rehearsal with the M5 fingerprint check (11.2) |
| 3 | G-P | server: `verify`, `plan` (9 CREATE + 2 family CREATE, vendor `bound`) — plan only |
| 4 | G-R1 | `upload`, then the public HEAD fact (11.2 c) and `report`'s object check |
| 5 | G-B1 | fresh dump, restore into `keyif_restore_rehearsal`; rehearsal: `plan`, `apply --max-chunks 1`, `apply --after-canary`, `report`, `deactivate --wave`, `reactivate --wave`, **`deactivate` then `rollback` per family batch** (`--batch`); drop the copy |
| 6 | G-A1 | fresh dump, `apply --max-chunks 1` (canary = the slim family, 5 sizes), phone check (2 cards, size picker, place Ø100, flush, lamp row, glow, swap a size, "Tahmini"), `plan`, `apply --after-canary BATCHID` (cylinder family), `report` (9 NOOP + 2 family NOOP, ok); 16-0 audit: `spot` ≥ 2 cards |

**Rollback window (spec §7, rev 5).** Once 16c2 ships, every new room's saved scene references the default spot. A family rollback is all-or-nothing,
so the **slim family is then retain-only**; rollback in practice = `rollback --batch <cylinder family batch>` + `deactivate --batch <slim family batch>`.
Rollback is rehearsed (step 5) and the wave accepted (step 6) **before 16c2 deploys**. **Always `deactivate` first**: a retained family's members
otherwise stay ACTIVE.

### 11.2 Facts

a) Before M5 (rehearsal copy) / after M5 (live), read-only:

```bash
c exec -T postgres psql -U "$POSTGRES_USER" -d keyif -At -c "SELECT conname, conkey, pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid='catalog_source_products'::regclass AND contype='c' ORDER BY 1"
#   before M5: catalog_source_products_key_check, _record_sha256_check, _source_check (the M4 set; M5 refuses anything else)
#   after M5:  the same three names; source and key CHECKs now include renoda-blender (key ^renoda-blender:[a-z0-9-]{1,64}$)
c exec -T postgres psql -U "$POSTGRES_USER" -d keyif -At -c "SELECT c.status, p.status, r.allowed_anchors FROM categories c JOIN categories p ON p.id=c.parent_id LEFT JOIN category_placement_rules r ON r.category_id=c.id WHERE c.slug='spot'"
#   expect ACTIVE|ACTIVE|<anchors including CEILING> (a HIDDEN spot or parent is BLOCK category_hidden)
```

b) `plan` reports no CONFLICT (no collision with the nine product ids and slugs, no family drift) and vendor `bound` (the 05b SEED binding).
   After M5: `SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname='catalog_source_families_source_check'` → `source IN ('abo','renoda-blender')`.
c) **After `upload`, before any apply**: `curl -sI https://assets.renoda.app/<primaryKey of the Ø100 record>` → 200, the GLB length,
`content-type: model/gltf-binary` (the local dev bucket does not publish `catalog/*`; R2 serves the whole bucket).

### 11.3 Step 1 in detail (generator and freeze)

```bash
# ai-server, owner's pane (scp the reviewed script and params from the PR checkout first):
mkdir -p ~/catalog-gen/cv216-16c1 && cd ~/catalog-gen/cv216-16c1   # holds gen_light.py and params-16c1.json, byte-equal to the repo
docker run --rm --network none --user "$(id -u):$(id -g)" -e HOME=/tmp -v ~/catalog-gen/cv216-16c1:/work renoda/blender:4.2.3 \
  blender -b --factory-startup --python-exit-code 1 -P /work/gen_light.py -- \
  --params /work/params-16c1.json --out /work/out --image-digest "$(docker image inspect -f '{{.Id}}' renoda/blender:4.2.3)"
find out -type f -exec shasum -a 256 {} + | sort -k2      # compare with the same listing on the Mac after scp
# Mac, in the PR checkout (offline):
node --import tsx apps/worker/src/catalog-import/cli.ts freeze --kind object --repo "$PWD" --gen ~/catalog-gen/cv216-16c1/out --scratch ~/catalog-scratch/cv216-16c1
node packages/catalog-manifest/scripts/generate-seed-data.mjs           # embeds the set into src/object-data.ts
pnpm --filter @keyif/catalog-manifest build                                # REQUIRED: the worker reads the package's built dist/
node --import tsx apps/worker/src/catalog-import/cli.ts verify --kind object --scratch ~/catalog-scratch/cv216-16c1   # out/verify.json, sha = the new pin
```

The build step matters: the worker CLI imports `@keyif/catalog-manifest/object-import` from the package's `dist/`; a `dist/` built before
`freeze` still embeds the null pin, and `verify` then refuses with `object_set_unpinned:stale_build` (seen 2026-11-03 before this step was listed).
`freeze` prints these follow-up commands in its `next` field.

Both flags are required: without `--user "$(id -u):$(id -g)" -e HOME=/tmp` the container cannot write `/work/out` (owned by the operator), and
without `--python-exit-code 1` Blender exits 0 even when `gen_light.py` raised (a failed run would look successful). (The usage line in
`gen_light.py`'s docstring and spec §3 predate this; the command above is the one to run.)

The image digest is pinned: `OBJECT_GENERATOR_IMAGE_DIGEST = sha256:4747ba54bfa368706eb50f062e91326ad2f4e9e31d1646cd6e0187e36ab8b163` in
`object-import.ts`, read by the orchestrator from `docker image inspect -f '{{.Id}}' renoda/blender:4.2.3` on the ai-server on 2026-11-03. A rebuilt
image is a reviewed change of that line; `freeze` refuses any other digest (and `object_generator_digest_unpinned` if it were empty).
`freeze` refuses a receipt that does not name exactly that digest and Blender `4.2.3` (a local dry run with `--allow-other-blender` is refused),
whose params/script shas differ from the repository files or whose outputs changed, params that do not parse (asset ids, unique, Blender), a pin
that is already set (`pin_already_set`), an existing set and a different sample sheet already in `out/`. It re-measures every record (origin
`OBJECT_ORIGIN_RULES`, dims, `Glow` in both GLBs, re-derived mobile, names), writes the pin before the set (restored if the set write fails) and
embeds each receipt in its record (`generator.receipt`, `receiptSha256 = sha256(stableJson(receipt))`, checked when the set loads). The bytes are pinned once; they are never regenerated elsewhere. Then the PR commits the set, the pin and `object-data.ts`,
and the unit test that expects the TODO placeholder (`object-import.test.ts`, "the c1 pin is a TODO placeholder") is flipped to the pinned values.

### 11.4 Server commands

```bash
infra/catalog-import.sh verify --kind object --scratch DIR       # out/ writable; prints setSha256, verifyReportSha256 (pinned), originRules
infra/catalog-import.sh plan   --kind object                     # planSha256, uploadPlanSha256, counts (9 CREATE), familyCounts (2 CREATE), families per chunk
infra/catalog-import.sh upload --kind object --scratch DIR --upload-plan-sha256 U --ack 12HEX --yes
infra/catalog-import.sh apply  --kind object --plan-sha256 P --ack 12HEX --yes --max-chunks 1             # the canary (the slim family)
infra/catalog-import.sh apply  --kind object --plan-sha256 P2 --ack 12HEX --yes --after-canary BATCHID   # P2 = plan after the canary
infra/catalog-import.sh report --kind object                     # ok = 9 NOOP + 2 family NOOP, rows, families (members, anchor default), objects
```

### 11.5 `BULK_OBJECT` batch rows (columns repurposed for this kind)

| column | holds |
|---|---|
| `selection_sha256` | frozen set sha (`OBJECT_SET_PINS.c1.setSha256`) — wave identity, part 1 |
| `report_sha256` | its verify-report sha (embeds `OBJECT_ORIGIN_RULES` and the Glow rule) — wave identity, part 2 |
| `manifests_sha256` | `sources-cv216.json` sha |
| `registry_sha256` | `seed-import-defaults-cv216.json` sha |
| `upload_plan_sha256` | sha of the object list |
| `metadata_sha256` | the generator params sha (`params-16c1.json`) |
| `counts` | `{create, noop, conflict, canary, chunk, chunks}` (+ `vendorFingerprints` only when the batch created the vendor, never on live) |

Provenance per product: `catalog_source_products` (`record_sha256`, contract `catalog_source_products:object`), one `catalog_source_models` row
(`model_key` = product key, licence CC0-1.0, author Renoda, `scale_evidence generator_params:<sha>`, `derivation {generator, originRule, measuredBounds,
receiptSha256, mobile}`) and one `catalog_source_images` row per render (CC0, Renoda, `https://renoda.app/credits`). Renoda's own CC0 output is not
credited: `/credits` groups, items and total stay unchanged. Per family (in the family's batch): `product_families`, one `product_family_members` row per
size (axis `SIZE`, label `Ø<D> mm`, anchor default, sort by diameter) and one `catalog_source_families` row (source `renoda-blender`, the anchor's key).
Plan rules: a family is created only together with all its members; an INACTIVE member is not drift; any other change to a family (label, member,
membership) is `family_drift` and nothing of that family is written.

### 11.6 Kill switch and rollback

```bash
infra/catalog-import.sh deactivate|reactivate|rollback --kind object --plan-sha256 SET_SHA --ack 12HEX --yes --wave      # digest = frozen set sha
infra/catalog-import.sh deactivate|reactivate|rollback --kind object --plan-sha256 BATCH_PLAN_SHA --ack 12HEX --yes --batch BATCHID
```

`deactivate --wave` / `rollback --wave` set the object latch first; `reactivate --wave` clears it (also after a `rollback --wave`, before a re-apply).
These use the model-bound branches (`OBJECT_BATCH_KINDS`, never mixed with another kind): `changeStatus` binds through `catalog_source_models` (all
sizes of the batch's family together). `rollback` handles each family first, all-or-nothing: if any of its sizes is used in a saved design (or has a
favourite, inquiry, variant, …) the whole family is retained (exit 3, batch stays APPLIED, `familiesRetained`); otherwise source images → models →
family provenance → members → family → source products → images → assets → products, of this batch's own products only (a member another batch
created is detached, never deleted). A detached member is recorded in the batch row (`counts.rollback.detached`) and set INACTIVE in the same
transaction, so it never shows as a standalone card. A family none of whose members this batch created, while their batches are still live, is
retained (`familiesRetained`, exit 3).

**Recovery after a detach** (the next `plan` shows the family as CONFLICT `family_member_blocked` and its other sizes as `family_blocked`; nothing of it
is written): (1) `report` / SQL: find the detached product (`counts.rollback.detached` of the rolled-back batch) and the batch that owns it
(`catalog_source_products.batch_id`); (2) if that product is unreferenced, `deactivate` then `rollback --batch <owning batch>` (it is removed; the
family's sizes are then all CREATE again); (3) `plan` → the family is CREATE, `apply` its chunk (`--max-chunks 1` when it is chunk 0, else
`--after-canary`); (4) `report` → all NOOP. If the detached product is referenced (a saved design, …) it stays INACTIVE and the family cannot be
re-created by the importer: an owner decision (attach mode for object families is out of scope, spec §11.4). R2 objects stay (`--purge-objects` refused). Code rollback: deactivate first; M5 stays (its
`--|` inverse is for scratch and rehearsal copies only and refuses while any `renoda-blender` source product, family row or `BULK_OBJECT` batch exists).
Run the inverse as ONE transaction (`BEGIN;` + every `--|` line without its prefix + `COMMIT;` in a single `psql -v ON_ERROR_STOP=1` call): its
last statement re-asserts the restored M4 CHECKs by conkey and RAISEs otherwise, which rolls the whole inverse back.

### 11.7 CV2-04g S3: the recessed ceiling spots (`--kind object --set rec`; **untested on the server**)

Spec: `CV2-04g-recessed-ceiling-spot.md` rev 6 (§6.1 the two families, §9 order, §10.3 slice S3, §11 importer tests). The second object wave: **9 OBJECT
products** of `renoda-studyo` in `spot` (SPOT, CEILING) in **two SIZE families**, set id `cv216-04g-spots`, priced "tahmini" by the 16c1 lumen rule:

| family | key | members (nominal) | default | lumen | price TRY | depth |
|---|---|---|---|---|---|---|
| A fixed round "Gömme Downlight LED Ø<ring>" | `renoda-blender:spot-rec` | `spot-rec-80/100/120/150/200` (nominal = ring Ø) | Ø100 | 700/1000/1400/2000/3000 | 200/250/350/550/800 | 0.057-0.077 |
| B deep anti-glare "Derin Işık Kesici Gömme Spot Ø<cut-out>" | `renoda-blender:spot-rec-deep` | `spot-recd-60/75/90/110` (nominal = **cut-out**, ring = cut-out + 16: 76/91/106/126) | Ø75 | 400/600/800/1200 | 100/150/200/300 | 0.085-0.120 |

Built by `gen_light.py` kinds `spot_recessed` (A) and `spot_recessed_deep` (B: deep can, matte dark tube with 3 baffle rings, lens 60-100 mm above the
plane and >= 10 mm under the top cap) from `params-04g.json` (all nine, one run). Each record carries `recess: {depth, shape: 'CIRCLE'}` (depth = H − 3 mm),
which `apply` writes to `assets_3d.recess_depth` / `recess_shape` in the same transaction (kind contract `assets_3d:object-recess`; every other object
write keeps the base columns); the ceiling cut-out is the ring minus 16 mm (never under the 50 mm floor). **Family B does not fit a flat ceiling** (depth
> 0.08): it places only under a dropped area/frame (minimum drops 5/15/25/40 mm; spec §2). The wave is **independent of the c1 wave**: its own set file
`object-set-cv216-04g.json`, its own pin `OBJECT_SET_PINS.rec` (marked line `OBJECT_SET_PIN_REC`; `freeze --set rec` rewrites exactly that line, the c1 pin
is never touched), its own wave identity (`selection_sha256` = the rec set sha, `report_sha256` = its verify report, which embeds the recess rules) and
the latch/kill switch of that wave. **Chunks: Family A is chunk 0 (the canary, 5 sizes), Family B is chunk 1** (`--after-canary`). **Until step 1 has run,
`OBJECT_SET_PINS.rec` is null and every `--set rec` mode stops with `object_set_unpinned`.** Every mode takes `--set c1|rec` (default `c1`).

Verify rules added for records of this wave (besides origin `bottom-centre`, dims, `Glow` in both GLBs, re-derived mobile, names):
`recess_invalid` (recess present; shape CIRCLE; mount `ceiling`; fixture SPOT; depth in 0.005..1.5 and below the declared and the measured height;
`depth == height − flange` within 1 mm; depth, ring Ø and cut-out equal the pinned row; cut-out >= 50 mm) and `cavity_open` (measured from the primary's
`Housing`: top cap >= 95 % of the can disc; can radius >= cut radius + 4 mm; lowest ring = the ring Ø; flange step at the flange height; a can wall; the
`Glow` lens above the plane at the pinned height, Family B 60-100 mm up and >= 10 mm under the top). A plain c1 size that carries `recess`, or a recessed
size without it, is the static plan BLOCK `recess_invalid`. A later depth or shape change alters `record_sha256` (CONFLICT `source_revision_changed`) and
the pin; both size lists are fixed before the freeze so `family_drift` cannot occur, and **the freeze happens only after the complete nine-asset set is final**.

**Gate and order (spec §9).** The flag `RECESS_ENABLED` is on for CV3-06 first (D12); this wave follows with its own canary and only when the flag is on in
that environment, otherwise the picker hides the products (S1/S2 rule) and the live canary check below is meaningless.

| step | gate | what |
|---|---|---|
| 1 | | owner's pane: `--check-params`, `gen_light.py` for all nine (11.7.1) → scp to the Mac, `shasum -a 256` both sides; Mac: `freeze --set rec`, `generate-seed-data`, build, `verify --set rec`; owner signs `out/sample-sheet.html`; set + pin + `object-data.ts` go into the PR |
| 2 | | Mac (optional, scratch only): `CV204G_REAL_SCRATCH=<scratch> node apps/worker/test/run-catalog-object-rec.cjs` — the DB-check against the REAL committed set |
| 3 | G-D1 | PR merged to `main`, `infra/deploy.sh origin/main`, after a manual backup (the wave writes rows; 1.3) |
| 4 | G-P | server: `verify --set rec`, `plan --set rec` (9 CREATE + 2 family CREATE, vendor `bound`, chunks 2) — plan only |
| 5 | G-R1 | `upload --set rec`, then the public HEAD fact (11.2 c) for the Ø100 primary; `report --set rec`'s object check |
| 6 | G-A1 | fresh dump; `apply --set rec --max-chunks 1` (canary = Family A, 5 sizes); 11.7.2 canary check; then `plan` and `apply --set rec --after-canary BATCHID` (Family B) |
| 7 | | soak 7 days, then the legacy `gömme-led-spot` hide (T1, spec §6) — a separate owner go, never part of this importer |

#### 11.7.1 Generator and freeze (step 1)

```bash
# ai-server, owner's pane (scp the reviewed script and params from the PR checkout first; both byte-equal to the repo):
mkdir -p ~/catalog-gen/cv216-04g && cd ~/catalog-gen/cv216-04g           # holds gen_light.py and params-04g.json (all nine assets in one run; earlier unfrozen 3-asset outputs are not reused)
python3 gen_light.py --check-params --params params-04g.json                # {"ok": true, "paramsSha256": ..., 9 assets}; no Blender
docker run --rm --network none --user "$(id -u):$(id -g)" -e HOME=/tmp -v ~/catalog-gen/cv216-04g:/work renoda/blender:4.2.3 \
  blender -b --factory-startup --python-exit-code 1 -P /work/gen_light.py -- \
  --params /work/params-04g.json --out /work/out --image-digest "$(docker image inspect -f '{{.Id}}' renoda/blender:4.2.3)"
find out -type f -exec shasum -a 256 {} + | sort -k2                        # 9 assets x (<id>.glb, studio.webp, lit.webp, receipt.json); compare on the Mac after scp
# Mac, in the PR checkout (offline; the checkout's gen_light.py and params-04g.json must be the same bytes the server used):
node --import tsx apps/worker/src/catalog-import/cli.ts freeze --kind object --set rec --repo "$PWD" --gen ~/catalog-gen/cv216-04g/out --scratch ~/catalog-scratch/cv216-04g
node packages/catalog-manifest/scripts/generate-seed-data.mjs               # embeds the set into src/object-data.ts (OBJECT_SET_REC_BYTES)
pnpm --filter @keyif/catalog-manifest build                                  # REQUIRED: the worker reads the package's built dist/
node --import tsx apps/worker/src/catalog-import/cli.ts verify --kind object --set rec --scratch ~/catalog-scratch/cv216-04g   # out/verify.json, sha = the new pin
```

Same flags and refusals as 11.3 (the pinned image digest, Blender 4.2.3, params/script shas of the repository files, `pin_already_set` for the `rec` line,
an existing set file, a different sample sheet in `out/`), plus the wave's own: the params must equal the pinned `OBJECT_SIZE_TABLE_REC` including depth
and cut-out columns (`object_size_table_mismatch`), and every record must pass `verify` (`cavity_open`, `recess_invalid` stop the freeze with the asset
id). The sample sheet shows each size's renders, dimensions, "gömme derinliği", price and listing text for the owner's signature. The c1 set, its pin
line and its objects are not read or written. **The generator script changed for this wave** (a new kind and renders): the c1 receipts still name the
script sha of their own run (frozen 2026-11-03); nothing re-verifies them against the current `gen_light.py`, and the c1 bytes are never regenerated. **Never regenerate c1 with this `gen_light.py` version** (its script sha differs from the one in the c1 receipts, and `freeze --set c1` is already pinned anyway); only `params-04g.json` is run with it.

#### 11.7.2 Server commands and the canary check

```bash
infra/catalog-import.sh verify --kind object --set rec --scratch DIR   # out/ writable; prints setSha256, verifyReportSha256 (pinned), originRules, records 9, objects 36
infra/catalog-import.sh plan   --kind object --set rec                  # planSha256, uploadPlanSha256, counts (9 CREATE), familyCounts (2 CREATE), chunks 2
infra/catalog-import.sh upload --kind object --set rec --scratch DIR --upload-plan-sha256 U --ack 12HEX --yes
infra/catalog-import.sh apply  --kind object --set rec --plan-sha256 P --ack 12HEX --yes --max-chunks 1   # the canary = Family A (chunk 0)
infra/catalog-import.sh apply  --kind object --set rec --plan-sha256 P2 --ack 12HEX --yes --after-canary BATCHID   # Family B (chunk 1); P2 = plan after the canary
infra/catalog-import.sh report --kind object --set rec                  # ok = 9 NOOP + 2 family NOOP, rows, families (A 5 members default Ø100, B 4 members default Ø75), objects
# canary facts (api reachable; needs RECESS_ENABLED=true in that environment):
curl -s "https://<host>/api/v1/products/batch?ids=<product ids from plan>"   # each: resolvedRecessDepth = its depth (A 0.057-0.077, B 0.085-0.120), recessEligible true (B only under a drop)
c exec -T postgres psql -U "$POSTGRES_USER" -d keyif -At -c "SELECT p.name, a.recess_depth, a.recess_shape, a.is_current, a.status FROM assets_3d a JOIN products p ON p.id=a.product_id WHERE a.recess_shape IS NOT NULL ORDER BY p.width"
#   expect exactly 9 rows: CIRCLE, 0.057 / 0.065 / 0.069 / 0.073 / 0.077 and 0.085 / 0.095 / 0.105 / 0.120, current VALIDATED
```

Then the owner's smoke in a real editor session (desktop and phone): Family A Ø100 on a flat ceiling (visible hole, closed can, lit lens), size swaps in the editor (depth and height re-pin); Family B Ø75 under a 20 mm drop, refused on a flat ceiling, two overlapping spots refused, spot near the ceiling edge refused, "Tahmini".

Kill switch and rollback are those of 11.6 with `--set rec`: `deactivate|reactivate|rollback --kind object --set rec --plan-sha256 SET_SHA --ack 12HEX --yes --wave`
(digest = the **rec** set sha) or `--batch BATCHID`. `deactivate` first: the family is all-or-nothing, so once a saved design uses a size the whole family is
retained on `rollback` (exit 3) and stays INACTIVE after `deactivate`; placed spots remain valid designs (priced, rendered, "unavailable"). The recess
columns live on the asset rows and go with them on a rollback. With the flag off again, a placed recessed spot renders as an ordinary flush spot (spec §9).
The c1 wave and its latch are independent: `--set c1` (default) commands and `--set rec` commands never touch each other's rows.

Rehearsal on a restored copy (`--rehearsal`, G-B1 pattern of 11.1 step 5) works with `--set rec` unchanged: `plan`, `apply --max-chunks 1`, `report`,
`deactivate --wave`, `reactivate --wave`, `deactivate` then `rollback --batch`; drop the copy. Local rehearsal on a scratch database (no store, no ports; **`CV204G_ENV_FILE=<path to a .env with DATABASE_URL` is required when the worktree has no `.env`** of its own):
`CV204G_ENV_FILE=<env> node apps/worker/test/run-catalog-object-rec.cjs` (fixture set; `CV204G_REAL_SCRATCH=<dir>` for the real one).

## 12. Opening delta: the G1a doors (`--delta openings`, CV2-16g1a; **untested on the server**)

Spec: `CV2-16g1a-door-import.md` rev 2 (§7 overrides §2–§5). 15 OBJECT products of `renoda-studyo` in `kapi` (SINGLE_LEAF doors, mount wall; 5 looks × leaf 76/86/96,
hand `L` only: the right-hand swing is the same model mirrored by the editor) in **5 SIZE families of 3** (one per look × finish, default leaf 86). Batch
kind `SEED` (rollback/report/kill switch work unchanged); the delta's pins (`OPENING_DELTA_PINS`) are separate from the seed pins. 60 objects under
`catalog/...` (15 primary GLBs, 15 mobile GLBs, 30 WebP). Every command is `infra/catalog-import.sh <mode> --delta openings ...`; the delta directory
(`openings-manifest.json`, `openings-selection.json`, `openings-freeze-report.json`, `opening-sources-g1a.json`, `fix-openings-receipts.json`, `objects/<sha256>`)
is passed as `--scratch DIR`, mounted read-only and handed to the importer as `--delta-dir /scratch`. **Until the freeze commit fills `OPENING_DELTA_PINS`,
every mode stops with `opening_delta_unpinned`.**

### 12.1 Order of events (each gate is a separate owner go)

| step | gate | what |
|---|---|---|
| 1 | | ai-server (owner's pane, `--network none`): generator on `renoda/blender:4.2.3`, twice, compare the sha of every output; scp to the Mac |
| 2 | | Mac freeze: `generate-opening-sources-g1a.mjs --receipts DIR --receipts-out F` (sources + aggregated receipts), `convert-openings` (manifest, selection, freeze report, `objects/`), `verify --delta openings --freeze` prints the upload-plan pin; one commit fills `OPENING_DELTA_PINS` and `OPENING_FIXTURE_SOURCES_SHA256` |
| 3 | G-D1 | PR (migration `20261108120000_catalog_family_fixture_source`, worker, wrapper, data) merged to `main`, `infra/deploy.sh origin/main`; backup, restore rehearsal |
| 4 | G-P | `verify --delta openings`, `plan` (15 CREATE) — plan only |
| 5 | G-R1 | `upload`, public HEAD fact, `report` |
| 6 | G-B1 | rehearsal copy: `apply --hidden --only kapi-duz-mese-86`, `plan`, `apply --hidden --after-canary`, `report`, `reactivate`, `deactivate`, `rollback` (12.3); drop the copy |
| 7 | G-A1 | live: backup, canary `apply --hidden --only kapi-duz-mese-86`; owner glance (editor: place the door, flip the hinge side, oblique pervaz/hole gap); on a **physical phone** the frosted glass of `kapi-yarimcam-beyaz-86` (fallback: alpha-only glass, which changes the 3 yarimcam primary and 3 mobile GLB pins); `plan`, `apply --hidden --after-canary BATCHID`; `report`; `reactivate` per batch |

### 12.2 Commands

```bash
infra/catalog-import.sh verify   --delta openings --scratch DIR [--freeze]      # offline; --freeze prints the upload-plan pin
infra/catalog-import.sh plan     --delta openings --scratch DIR
infra/catalog-import.sh upload   --delta openings --scratch DIR --upload-plan-sha256 SHA --ack 12HEX --yes
infra/catalog-import.sh apply    --delta openings --scratch DIR --plan-sha256 P  --ack 12HEX --yes --hidden --only kapi-duz-mese-86          # canary (1 product, no family yet)
infra/catalog-import.sh plan     --delta openings --scratch DIR                                                                              # P2: 1 NOOP + 14 CREATE
infra/catalog-import.sh apply    --delta openings --scratch DIR --plan-sha256 P2 --ack 12HEX --yes --hidden --after-canary BATCHID          # 14 products + the 5 families
infra/catalog-import.sh report   --delta openings --scratch DIR
infra/catalog-import.sh reactivate --delta openings --plan-sha256 BATCH_PLAN_SHA --ack 12HEX --yes --batch BATCHID                          # per batch: canary, then rest
```

`--hidden` creates the products INACTIVE; `--only` and `--after-canary` are two applies with two plan shas (the canary's own sha is `plan_stale` after the
canary). `apply` needs the api RUNNING on this image (the new editor-only picker scope for `kapi` must already serve before the ACTIVE flip).

### 12.3 Families, kill switch and rollback

The families are written by `apply` in the same transaction as the products, **once all three members exist**: the canary writes none (its siblings are not
there yet), the `--after-canary` batch writes all five (the canary product joins its family there). `catalog_source_families` rows use source `renoda-fixture`
(migration `20261108120000`, additive: it widens the CHECK from `abo, renoda-blender` to include `renoda-fixture`) and belong to the batch that completed the family.
Status follows the products (a family has none). A re-apply of the same plan writes nothing.

Rollback order: **`rollback --batch REST` first** (it removes its families, their members and its 14 products), then `rollback --batch CANARY`. Rolling the
canary back first retains its product (it is still a member of a family the rest batch owns) and reports it in `retained`; nothing is lost and the other
order finishes the job. A family any of whose members is in a saved scene, a favourite or another reference is kept whole and its products are retained
(`deactivate` first, as for the object families).

### 12.4 Rehearsal

`--rehearsal` works with `--delta openings` for plan, report, apply, rollback, deactivate and reactivate (the importer treats it as kind `opening-delta`; a plain
`--kind seed` rehearsal stays refused). Rehearsal writes need HEAD contained in `origin/main`, like live writes.

### 12.5 Sets: `--set g1a|g3a` (CV2-16g3a)

Spec: `CV2-16g3a-curtains.md` rev 2 (§9 overrides §2–§6). The delta is a **set registry** (`OPENING_SETS`, `@keyif/catalog-manifest/opening-sets`); every
`--delta openings` mode takes `--set g1a|g3a` (default `g1a`, so every command above is unchanged; an unknown set is refused by the wrapper and the importer).
The live apply shape rules apply **per set**: `--hidden`, exactly one of `--only` / `--after-canary`, and `--only` must equal the set's canary ids.

| | g1a (doors) | g3a (curtains) |
|---|---|---|
| kind | `opening` (door/window; writes `product_opening_specs`) | `textile` (category `perde`; **no** opening block, **no** spec row) |
| assets | 15 (`kapi-<look>-<leaf>`) | 33 (`perde-<look>-<colour>-<cm>`; 4 looks, 11 look × colour pairs, widths 140/200/280, length 250) |
| families | 5 SIZE of 3 (key `g1a:<look>:<finish>`, default 86) | 11 SIZE of 3 (key `g3a:<look>:<colour>`, default 200) |
| canary | `kapi-duz-mese-86` | `perde-santuk-tul-ekru-200` |
| objects | 60 (15 + 15 + 30) | 132 (33 primary + 33 mobile + 66 renders) |
| sources file | `opening-sources-g1a.json` | `opening-sources-g3a.json` (table values only; measured numbers stay in the receipts) |
| price overlay | `seed-import-defaults-openings.json` (kapi 4,000–12,000) | `seed-import-defaults-curtains-g3a.json` (perde 500–5,000 per pair, multiples of 50, strictly increasing 140 < 200 < 280) |
| pins | `OPENING_DELTA_PINS` (filled) | `OPENING_DELTA_PINS_G3A` (**all null**: every g3a mode stops with `opening_delta_unpinned` until the real receipts exist and the freeze commit fills them) |
| gate | role `opening` row, origin `opening-bottom-centre` | role row `opening`, origin from `TEXTILE_ORIGIN_RULES = { perde: { wall: 'bottom-centre' } }` (code-level, registered set records only; `category-roles.json` untouched) |

g3a commands: the same as 12.2 with `--set g3a` and the canary `perde-santuk-tul-ekru-200`; the delta directory holds `opening-sources-g3a.json` instead of
`opening-sources-g1a.json`. Freeze: `node packages/catalog-manifest/scripts/generate-opening-sources-g3a.mjs --receipts DIR --receipts-out F` (refuses a
dry-run receipt, a receipt outside the reviewed width/height/depth/triangle limits, and any sources drift), then `convert-openings ... --set g3a`.
Family rollback and order (rest batch first) are identical; g1a and g3a batches are independent (rolling one back leaves the other's products and families whole).

A pair is **one product**: its two panels cannot be positioned apart or opened, and rails are not included (the description says so). A pair wider than its rail is
centred on it (`curtainCentreOnRail`), never blocked. Tül is `BLEND` at alpha 0.85 with no transmission, so the web treats it as glass (no sun shadow); fon is opaque
with sheen. Canary glance on a phone WebView: one kadife fon (sheen cost) and one tül (blend sorting).
