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
`pnpm seed` is **not** the answer on live: it also seeds the admin with the default password and the legacy demo vendors (`lal-ev`, `mera-form`, `odak-nesne`, public password `vendor12345`) and products, and uploads to R2.

**What it writes** (`apps/api/src/bootstrap`, rehearsed by `apps/api/test/run-bootstrap.cjs`, including the compiled `dist/bootstrap/cli.js` laid out like the image): the six plan definitions (`user_free`, `user_premium_monthly`,
`user_premium_annual`, `vendor_free`, `vendor_pro_monthly`, `vendor_pro_annual`; create-only, an existing row is never overwritten unless `--sync-plans`, which also demotes any other default of the audience) and the six room templates
(`rooms` where `is_template`, 12 `room_openings`; database rows only; a template that differs from the file is overwritten and an admin-deleted one comes back, `--no-rooms` skips them). After the plan writes it checks the **database**:
exactly one default plan per audience, else it exits 1 with the codes (registration would still fail or be ambiguous). It seeds no catalogue, vendor, product or demo user, opens no R2 or Redis connection and does not read `.env` files.
Not needed (verified in code): `system_settings` (a missing key reads as its default) and `home_modules` (none = empty Discover page; admins create them).

**The admin is opt-in.** `ADMIN_EMAIL`/`ADMIN_PASSWORD` are **ignored unless you pass `--create-admin`** (`ADMIN_EMAIL` doubles as the team mailbox and `.env.production.example` ships a placeholder password, so a half-set or placeholder env
must not stop the plans). With the flag both must be set; the password must not be `admin12345` (refused whatever `NODE_ENV` is), a `<...>` placeholder, or shorter than 12 characters; an existing account is never modified and a non-admin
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
`:` or `,` in `--scratch`; a dirty checkout; an image that is missing or built from another commit; a write mode without `--yes`; for writes also a running `api` on another image, a failing `compose ps`, an unknown `origin/main`
and a HEAD that is not contained in `origin/main`; a `$` in a value of `.env.production` that the importer reads (compose would truncate it). It unsets ambient `DATABASE_URL`, `S3_*`, `ASSET_PUBLIC_URL`, `CATALOG_IMPORT_LIVE`,
`COMPOSE_PROFILES` and `GIT_SHA` from your shell before compose runs (a variable exported in your shell would otherwise beat the env file), blanks the R2 key pair for modes that never use the store (everything except `upload`,
`probe`, `report`), and runs `compose run` with `-T`. `self-check`, `smoke` and `verify` run with `--network none`, a read-only root filesystem, all capabilities dropped and no environment file.
