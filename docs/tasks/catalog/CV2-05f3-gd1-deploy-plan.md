# CV2-05f3 G-D1: deploy the bulk importer image to live

Gate 2 of `CV2-05f3-bulk-importer.md` section 8 and step 1 of runbook `CV2-05h-ops-runbook.md` section 9.1. This document is the plan for that one gate. A
go for G-D1 is not a go for anything after it (export, G-P plan, G-R1 upload, G-B1, G-A1, G-A2). Rev 2 after the architect review (section 8); expectations corrected after the run (3.6.1, 3.6.2).

## 1. What is deployed

| | commit | content |
|---|---|---|
| live now | `3aee643d859f` (PR #45, CV2-05f3a, deployed 2026-10-30) | placement widening |
| target | `origin/main` `8323225227c2` (PR #48) | adds PR #46 (bulk importer), #47 (docs), #48 (r4 freeze, P2 pins) |

Diff `3aee643d..8323225` (first-parent: #46, #47, #48; checked with git):

- **No migration**: the newest migration at both ends is `20261031090000_catalog_mount_widening_bulk` (46 on live). No change under `apps/api` or
  `apps/web`, no Dockerfile change, no `infra/deploy.sh` change.
- `apps/worker` (33 files): the importer code (`src/catalog-import/`, `src/catalog/`), used only by the `importer` service (profile `ops`, started by
  `infra/catalog-import.sh` alone). On the running worker's path only `src/glb.ts` changed: it awaits the meshopt decoder/encoder before reading or writing
  a GLB (the #46 CI fix; removes a cold-start race, no output change).
- `packages/catalog-manifest` (24 files): pure code, pins and the two frozen r4 data files. Neither the api runtime nor the worker's `main.ts` path imports
  it (only the CLI tools under `src/catalog*`).
- `infra/catalog-import.sh`: the `--kind bulk` and `--rehearsal` paths. `infra/docker-compose.prod.yml`: one pass-through variable
  `CATALOG_IMPORT_REHEARSAL` on the `importer` service (empty unless the wrapper sets it).
- api, worker, migrate and importer all run the one `renoda/api:<tag>` image; web runs `renoda/web:<tag>`.

Effect on users: `infra/deploy.sh` rebuilds and recreates api, worker, web (and runs migrate, a no-op here). The web recreate briefly takes down both
`renoda.app` and `m.renoda.app` (one Caddy); a worker restart interrupts a running vendor conversion job (checked in 3.1). No data changes; the importer
does not run.

## 2. Already done before the gate (repo, no live access)

- r4 freeze and run 2 verified, P2 pins on main (PR #48; `verify-run2` exit 0).
- 05f3a section 7.0 pure check on the frozen r4 (the open item of `CV2-05f3a-validation.md`): `node apps/api/test/run-mount-widening-bulk.cjs anchors-check
  final-manifest-v1.jsonl packages/catalog-manifest/data/selection-r4-bulk.json` on `origin/main` 8323225, input `6a3f7b82…8958`, selection
  `260d3589…`: **4,306 checked, 0 outside**. Widened mounts used: klima FLOOR 8, dolap WALL 2, vantilator SURFACE 3, vazo-obje WALL 3.
- Runbook 3.2 `self-check` figures checked at 8323225: `smoke.ts` unchanged; the seed pins and the 267 / 1068 / 711783057 / `8381f047…` figures unchanged
  (the diff only adds `BULK_*` constants outside `SEED_DATA`).

## 3. Steps (owner's SSH pane, deployment checkout on the ai-server)

All steps use the runbook preamble (`c`, `stamp`, `precheck`, `BK`). Output goes to `~/cv2-05f3-gd1-<UTC>/` (0700) and is pasted into the validation doc.
Steps 3.2 to 3.4 run as one reviewed `nohup` script with a log; 3.1, 3.5 and 3.6 are typed.

**What 3.2 to 3.4 write:** a dump file in `$BK`, the scratch database `keyif_restore_rehearsal` (dropped after), the image `renoda/api:8323225227c2`, and
the deployment checkout is moved to a detached `origin/main` by the 1.5 block. Nothing on the live database, R2 or the running containers.

### 3.1 Read-only facts (runbook 1.1, 1.2)

1. `git fetch --tags --prune origin`; `git rev-parse --short=12 origin/main` prints `8323225227c2`, else STOP (main moved; re-plan).
2. Checkout `git rev-parse --short=12 HEAD` recorded (expected `3aee643d859f`; verify, do not assume) and `git status --porcelain --untracked-files=no`
   empty.
3. Running images: the `org.opencontainers.image.revision` label of the running `api` and `worker` images is `3aee643d859f`; the `web` container's image is
   `renoda/web:3aee643d859f` (`docker inspect -f '{{.Config.Image}}'`; the web image has no revision label). Anything else: STOP.
4. Container baseline: `c ps --format '{{.Name}} {{.ID}} {{.Image}} {{.RunningFor}}'` and the postgres image id; `docker image ls renoda/api` (the
   3aee643d image is present).
5. `precheck keyif` prints `precheck=ok`.
6. `long_transactions` (1.2) is 0; no unfinished `_prisma_migrations` row; the fingerprint `FP` of the 1.5 block (`count:max(finished_at)`, expected
   `46:…`) recorded with that exact query text.
7. Baseline counts: `products` (all and `deleted_at IS NULL`), `catalog_import_batches`, `product_families`, `category_placement_rules`.
8. The worker has no active job (the bull `active` list length via `valkey-cli` in the valkey container, or the worker log), no demo is running and no
   heavy job (training, Blender inspection) runs on the ai-server (the image build is heavy).

### 3.2 Pre-deploy backup (runbook 1.3)

Named custom-format dump `pre-deploy-<UTC>.dump` in `$BK`; `df` at least 3x the database size free; the newest daily `backup` upload at most about a day
old; dump non-empty; `pg_restore --list` shows the TABLE DATA entries and the four extensions. Record name, size and sha256. Any failure: STOP. This dump is
only the pre-deploy dump; G-B1 and G-A1 take their own fresh dumps.

### 3.3 Restore rehearsal (runbook 1.4)

Restore into `keyif_restore_rehearsal`: exit 0, `products` count equal to live, the five extensions present.

### 3.4 `migrate deploy` rehearsal (runbook 1.5, variant for a no-migration deploy)

The 1.5 block with three additions inside the same `set -euo pipefail` subshell, because its own assertions also pass if an unexpected migration were
applied to the scratch copy:

- `SCRATCH_BEFORE=$(c exec -T postgres psql -U keyif -d "$SCRATCH" -At -c "$FP")` before `migrate`;
- the migrate output is `tee`d to the evidence directory and `grep -q 'No pending migrations to apply'` must match;
- after `migrate`: the scratch fingerprint equals `SCRATCH_BEFORE` and its count is `46`.

Its other assertions stay (the `20261028090000_catalog_import_provenance` row finished, which holds because live already has it; no unfinished row; live
fingerprint unchanged; `precheck` on the scratch copy). The GO line reads `G-D1 GO/NO-GO: GO. No pending migration on the scratch copy, precheck=ok,
live migration history unchanged (...)`. Only that line counts. Then drop `keyif_restore_rehearsal`.

### 3.5 Deploy (G-D1, owner go)

Right before: 3.1.6 (long transactions 0) and 3.1.8 (no active worker job) again. Then `infra/deploy.sh origin/main`, in the foreground of the owner's pane;
exit 0 and the API reported healthy.

### 3.6 After the deploy (runbook 3.1, 3.2; read-only)

1. The running `api` and `worker` images carry revision `8323225227c2`; the `web` container runs `renoda/web:8323225227c2`; `keyif-prod-api-1` health is
   `healthy` and the in-container `/api/v1/health` answers ok; `https://renoda.app` answers **302** (Cloudflare Access, as the 3aee643d
   baseline in `CV2-05f3a-validation.md`); `https://m.renoda.app` answers **200** (not behind Access; rev 2 of this plan wrongly expected 302).
2. `c ps` again: postgres, valkey, backup and cloudflared kept their container ids (only api, worker, web were recreated, migrate ran once).
   **Observed in the run:** postgres and backup were recreated, because `deploy.sh`'s `compose build` rebuilt `postgres.Dockerfile` (PostGIS from apt,
   unpinned) to a new image id. Data persisted in the volume (all 3.6.3/3.6.4 checks equal); see `CV2-05f3-gd1-validation.md` section 4.
3. `precheck keyif` ok; no unfinished migration; `FP` equals the 3.1.6 value (nothing migrated).
4. The 3.1.7 counts are unchanged.
5. `infra/catalog-import.sh self-check`: `"ok":true`, `gitSha` = `8323225227c2`, `records` 267, `objects` 1068, `bytes` 711783057,
   `uploadPlanSha256` `8381f047…` and the seed pins of runbook 3.2. `infra/catalog-import.sh smoke`: `"ok":true`, all 13 checks `true`.
6. Owner phone spot check: the catalogue opens, a product page and the editor load.

## 4. Stop and roll back

- **STOP before 3.5**: live is untouched, but the 1.5 block moved the checkout. Restore it: `git checkout --quiet --detach 3aee643d859f` (the 3.1.2 value)
  and drop the scratch database if it exists. The extra `renoda/api:8323225227c2` image is harmless.
- **`deploy.sh` fails at build**: the old stack keeps running; restore the checkout as above; no retry until the error is understood.
- **Broken stack after 3.5**: `infra/deploy.sh 3aee643d859f` (no migration, no new required variable: the code rollback is complete), then the 3.6 checks
  against `3aee643d859f` and checkout HEAD = `3aee643d859f` (otherwise the wrapper's image/HEAD check mismatches). The pre-deploy dump is only for a data
  problem, through runbook 6.2 (restore first, swap after), never as a first reaction.
- **A stateful service recreated** (3.6.2 fails for postgres or valkey): report to the owner at once; postgres data persists in its volume, valkey loses its
  queue (no persistence), so check the worker's pending conversions.

## 5. Order against later gates

- The evidence docs PR (section 6) merges only after the deploy (3.1.1 would STOP on a moved main).
- After G-D1, docs-only merges to main are fine (8323225 stays an ancestor, the wrapper's containment check passes), but **no `deploy.sh` and no api/worker
  restart from G-A1 until G-A2 ends** (runbook 9.1).
- Any later importer code fix needs a new G-D1 before G-P, G-R1 or G-B1: the wrapper refuses an image whose revision differs from the checkout HEAD.

## 6. Rules and evidence

- No importer mode that writes runs in G-D1 (`self-check` and `smoke` only). Nothing goes to R2; the read-only R2 token is not needed.
- No sudo, nothing under `~/renoda-veri`, the owner's pane only.
- Evidence (outputs, dump name/size/sha, image revisions, container ids, counts before and after) goes into `CV2-05f3-gd1-validation.md` by a docs PR.

## 7. Owner go text

"G-D1: deploy `8323225227c2` (importer, no migration) after `G-D1 GO/NO-GO: GO.` on the restored copy of the pre-deploy dump `<name, size, sha>`."

## 8. Architect review (rev 1 → rev 2)

CHANGES NEEDED, all applied: web image check by tag and HTTP 302 expected (3.6.1); a no-pending-migration proof in the 1.5 variant (3.4); checkout restore
on a STOP (4); container-id proof that only api/worker/web were recreated, active-job and heavy-job checks (3.1.4, 3.1.8, 3.6.2); rollback re-check (4);
order against later gates (5); explicit smoke count and fingerprint query (3.1.6, 3.6.5). The HTTP and container-id expectations were corrected after the run (3.6.1, 3.6.2).
