# CV2-05f3 G-P: the live `plan --kind bulk` (read-only)

This is gate G-P from spec `CV2-05f3-bulk-importer.md` section 8 step 4, and runbook `CV2-05h-ops-runbook.md` 9.1 row 3 and 9.4. The owner has given the go for G-P.

A G-P OK is not a go for G-R1 (upload).

Rev 2 applies two reviews of rev 1 (section 9):

- security: APPROVE with minor changes;
- architect: CHANGES NEEDED.

Script: `gp-plan.sh`, sha256 **`69c4b740deb8ed106e83d1737f1f53cb760750a3c2b0610098bb42b6200af2b8`**.

## 1. What `plan --kind bulk` touches (from the code at `8323225`)

| | finding | where |
|---|---|---|
| command | `infra/catalog-import.sh plan --kind bulk --scratch /home/ulas/catalog-scratch/cv2-05f3`. There is no dry-run flag; `plan` is the read-only mode. `--chunk-products` is not passed (default 500), and every later command of the run must also leave it out. | wrapper, `bulk-cli.ts` |
| container | `docker compose … --profile ops run --rm --no-deps -T --user uid:gid -e CATALOG_IMPORT_LIVE=1 -e S3_ACCESS_KEY_ID= -e S3_SECRET_ACCESS_KEY= -v DIR:/scratch:ro importer plan --profile live …`. The container is a one-off named `keyif-prod-importer-run-<id>`. Its image is `renoda/api:8323225227c2` (tunnel overlay, `pull_policy: never`), with `init: true`, `read_only`, `cap_drop ALL` and `no-new-privileges`. `--no-deps` means no other service is started or recreated. | wrapper; compose `importer` |
| env file | The wrapper uses one. Compose reads `infra/.env.production` for interpolation. The container gets `DATABASE_URL`, `S3_*` and `ASSET_PUBLIC_URL`; the R2 keys are blanked. No value is printed. The script's own psql checks use no compose and no env file (`docker exec … keyif-prod-postgres-1`). | wrapper |
| database | `connectTarget(readOnly: true)` checks the target is `keyif`/`public`/5432 (else exit 5), then runs `SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY`. `snapshot()` (not locked) reads `categories`, `category_placement_rules`, `plan_definitions`, `catalog_source_products`, the anchor bindings, `vendor_profiles` + `catalog_import_vendors`, users by vendor email, and product ids and slugs in scope. It also reads `_prisma_migrations`. There are no writes and no locks. | `target.ts`, `snapshot.ts`, `bulk.ts` |
| object store | None. `plan` never calls `connectStore`, so there is no HEAD and no list. | `bulk-cli.ts` |
| files | It reads `in/` (verification and gate recompute), `bundle/bulk-export-index.json` (no shard scan) and `out/stage.json`. It writes nothing; the scratch directory is mounted read-only. | `bulk-set.ts`, wrapper |
| write checks | `plan` is not a mutating mode in the wrapper: no `--yes`, `--ack` or digest, and no api image check. Runbook 9.7 still requires HEAD on `origin/main`, so the script asserts that. | wrapper, runbook 9.7 |
| output | Two stdout lines. First: `{"target":{"database":"keyif","schema":"public","port":5432,"bucket":"renoda-demo"}}`. Second, the summary: `counts`, `byCode`, `byCategory`, `chunks` (index, canary, products, objects, bytes, keysSha256 and per-class counts), `objects`/`totalObjects`, `bytes`/`totalBytes`, `canary` {productKeys, composition}, `seedBound`, `placementMigration`, `planSha256`, `uploadPlanSha256` and `issues`. Exit codes: 0, 2 (BLOCK or error), 3 (CONFLICT), 5 (unexpected target). | `bulk.ts` |
| vendor | The summary does not print the vendor state. An unbound vendor makes every record a BLOCK, and a missing `vendor_free` plan stops the plan (`plan_vendor_free_missing`). Before the plan, the script checks both read-only: the binding with the snapshot's own predicate (one row), and `plan_definitions` `vendor_free` (one row). | `bulk-import.ts:1279`, `snapshot.ts` |
| objects (F1) | Keys are per product, asset and image id (`seedObjectKeys`). An image sha shared by several anchors is one bundle file but one object per anchor. So **objects ≥ 24,310 and bytes ≥ 13.27 GB**. The exact values are Σ len(refs) and Σ bytes × len(refs) of the export index. The step-2 preflight checked about 25.7k paths, so expect objects of that order. The script computes the exact values from the index on the server and requires equality. | `bulk-import.ts` 735-760 |

## 2. Steps (`gp-plan.sh`; same pattern as `s2-export.sh` rev 3.2)

The script is built to be safe to run unattended:

- The whole body is inside `main()`.
- It takes `flock` on `~/.cv2-05f3-gp.lock` and on the step-2 lock.
- At the start it prints and records `pid=… pgid=…` and its own sha.
- Evidence goes to `~/cv2-05f3-gp-<UTC>/` (0700).
- It runs with `umask 002`, `noclobber` and `GIT_OPTIONAL_LOCKS=0`, with the docker and compose variables unset.
- Each phase prints `== [UTC] phase NAME`.

Every psql call is:

```
docker exec -i -e 'PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=15s -c lock_timeout=2s' keyif-prod-postgres-1 psql -U keyif -d keyif -qAt
```

1. **facts**
   - Checkout HEAD is `8323225227c2`, clean, and contained in the local `origin/main`.
   - The image revision label matches.
   - `api`, `worker` and `postgres` are running, and api and worker run the image id.
   - No importer one-off and no offline container exists.
   - The 8 tables used exist in `public` (`to_regclass`).
   - The start state is readable: the **hard set** and the **info set**.
     - Hard set: the migration fingerprint `count:max(finished_at)`, `catalog_import_batches`, `product_families`, `category_placement_rules` and `catalog_source_products`.
     - Info set: products and live products.
   - `MemAvailable` is at least 6 GiB.
2. **live-facts**
   - `pg_locks WHERE NOT granted` is 0, otherwise STOP.
   - The vendor binding has exactly one row.
   - `plan_definitions` `vendor_free` has exactly one row.
   - Migration `20261031090000_catalog_mount_widening_bulk` is finished.
   - The number of long transactions is recorded.
3. **binding** (G-P binding to step 2)
   - `in/`, `bundle/` and `run/` are still not writable.
   - `out/` holds exactly `anchors.json` and `stage.json`.
   - The shas match: index `9d32d555…03f6`, stage `08daa9a7…004b`, the anchors `f44d825b…` in `out/` and `run/`, and the six `in/` pins.
   - **Each sidecar is exactly `<index.shards[i].tarSha256>  <name>\n`, and each shard's file size equals the index's `bytes` (F4).**
   - There are 7 shards.
   - The index facts match step 2: 24,310 files, 13,266,782,024 bytes, 4306 anchors and the anchors sha.
   - The expected objects and bytes come from the refs.
   - `sha256sum -c --strict` passes on all 7 shards (about 13 GB, under `nice`).
   - The r4 table equals `R4_EXPECTED.newAnchorsPerCategory` of the checkout's `r4-freeze.ts` (44 categories, sum 4306).
4. **plan**
   - `MemAvailable` gate.
   - **db1:** the hard set is read right before the wrapper, and is the reference for the finish invariant (F3).
   - The wrapper runs while a sampler logs the one-off's `docker stats` and host `MemAvailable`.
   - Asserted:
     - exit 0;
     - out-of-memory is named;
     - the stderr line `catalog-import: mode=plan image=renoda/api:8323225227c2 id=<image id> revision=8323225227c2`, and no `LIVE WRITE`;
     - exactly 2 stdout lines;
     - the exact target line.
5. **assert.** These are spec 8 step 4's checks. Each one in this list is a STOP:
   - **Counts and issues:**
     - `counts` = {CREATE 4306, NOOP 0, BLOCK 0, CONFLICT 0};
     - `byCode` is `{}` and `issues` is `[]`.
   - **Categories:** `byCategory` has exactly the 44 r4 categories, each with CREATE = the r4 table and every other class 0.
   - **Canary:**
     - 1–100 product keys, sorted and unique;
     - the count equals `composition.size` and chunk 0's products;
     - the canary flag is set on chunk 0 only.
   - **Chunks:**
     - indexes run 0..n−1;
     - each chunk holds 1–500 products, and products sum to 4306;
     - `n = 1 + ceil((4306 − canary)/500)`;
     - every chunk is all CREATE, with a well-formed `keysSha256`.
   - **Objects and bytes:**
     - `objects` = `totalObjects` = index refs = the sum over chunks;
     - `bytes` = `totalBytes` = index ref bytes = the sum over chunks;
     - both are at least the bundle's files and bytes.
   - **Migration:** `placementMigration` is `present`.
   - **Digests:** `planSha256` and `uploadPlanSha256` are 64-hex.

   **HOLD (F2):** if `seedBound` is not 267, the run is not a STOP but a HOLD, and the owner decides. The spec calls it an information line, never a BLOCK.

   The summary is printed with `.get` everywhere, so the `GP_FACTS` line survives a malformed summary (F7).
6. **Invariants**, checked on every exit and part of the verdict:
   - checkout `8323225227c2` is clean;
   - the long-running `keyif-prod-*` containers are unchanged (name, id, image, created). Compose one-offs (`-run-`) are excluded here and checked separately: no importer container may be left.
   - the **hard set equals db1** (or db0 if the run stopped before the plan);
   - the scratch listing hash is unchanged.

   Products and live products are only printed, start and end (information).

**Verdicts** (only the last line counts):

- `G-P PLAN: OK create=… objects=… bytes=… chunks=… canary=… seedBound=267 placementMigration=present planSha256=… uploadPlanSha256=… ack=<12> …`, exit 0;
- `G-P PLAN: HOLD (seedBound N, expected 267; owner decides) <same facts>`, exit 4;
- `G-P PLAN: FAIL (…; <first STOP>)`, exit 1.

## 3. What it writes

It writes only `~/cv2-05f3-gp-<UTC>/` and `~/.cv2-05f3-gp.lock`. Nothing else is touched:

- **Live database:** nothing is written. The importer session is READ ONLY; the psql checks run read-only, with statement and lock timeouts.
- **R2:** nothing is written or read.
- **Scratch directory:** mounted read-only, and its hash is checked.
- **Running containers:** none is touched.
- **Checkout:** nothing is written.

## 4. STOP and abort (S2)

Every assertion is a STOP. A seedBound mismatch is a HOLD. Abort:

1. Find the one-off: `docker ps --filter name=^keyif-prod-importer-run- -q`.
2. `docker stop <id>`. It has `init: true`, so it takes SIGTERM.
3. If it still shows in `docker ps -a`, run `docker rm <id>`.
4. Run `kill -TERM -- -<PGID>`, using the PGID the script printed at its start, **and only if it differs from the pane shell's PGID**.

Never use `docker compose stop/down/kill/rm`, and never a pattern rm. Nothing needs cleaning up afterwards. A rerun is a new run: `planSha256` changes only if the live state moves.

## 5. Run (owner pane, server tmux session)

**Rule (S1): no deploy, migration or manual backup may run concurrently.** The ungranted-lock STOP and the hard-set invariant detect most overlaps, but they do not prevent them.

1. scp `gp-plan.sh` to `~/cv2-05f3-s2-tools/`.
2. Compare its sha256 with the value at the top of this document. Never replace it while it runs.
3. Start it off-peak, because of the 13 GB re-hash:

   ```
   nohup nice -n 10 bash ~/cv2-05f3-s2-tools/gp-plan.sh > ~/cv2-05f3-gp-$(date -u +%Y%m%dT%H%M%SZ).log 2>&1 &
   ```

## 6. What the owner sees, and what goes to G-R1

The owner sees the verdict line, plus in `gp.txt`:

- per-category CREATE;
- **the chunk table (`index:products/objects/bytes`), which G-R1 needs (F7)**, because `upload --chunk K` runs chunk by chunk and its inventory is checked per chunk;
- the canary composition;
- objects and bytes;
- `seedBound` and `placementMigration`;
- the hard set (db0, db1, end) and the products info.

For G-R1, take from this run:

- `uploadPlanSha256` and `--ack` = its first 12 hex characters;
- objects and bytes. The R2 inventory check after the upload is **before + objects** (F1);
- the chunk table;
- the cost line, computed at G-R1 (about 13.3+ GB-month of storage, and class A PUTs plus HEADs).

**G-R1 does not re-hash the shards (F5).** `upload` itself opens and verifies the bundle (`openBulkBundle`/`verifyBulkBundle`), and a scratch fingerprint compared with G-P's is enough. `planSha256` goes to the owner for G-A1 after G-B1. `apply` needs a fresh plan if the live state moved.

## 7. Open questions

- **GP-Q2:** none now. Products moved to information only (F3).
- **GP-Q3:** answered by F5. G-R1 compares the scratch fingerprint and does not re-hash.

## 8. Checks done locally (no server)

- `bash -n` and `shellcheck -S warning`: clean.
- The r4-table cross-check against `r4-freeze.ts` at `8323225`: 44 categories, 4306.
- The assert program was run on synthetic summaries:
  - a passing one gives exit 0 and `GP_FACTS`;
  - `seedBound` 266 gives exit 4 with a `HOLD:` line and `GP_FACTS`;
  - a malformed `[]` gives exit 1 with STOP lines and still prints `GP_FACTS` (with `None` values).
- The heredoc-plus-`||`-continuation pattern used in the binding phase was checked under `set -e`.

## 9. Review findings applied (rev 2)

| finding | where |
|---|---|
| **Security review** | |
| S1 statement and lock timeouts; STOP on ungranted locks; no concurrent deploy, migration or backup | 2, 5 |
| S2 pid/pgid printed; abort with `docker stop`/`docker rm` by id and the verified PGID; no compose stop/down | 2, 4 |
| S3 psql via `docker exec keyif-prod-postgres-1` (no compose, no env file) | 1, 2 |
| S4 `prod()` excludes `-run-` names | 2 |
| S5 log name with a UTC stamp | 5 |
| **Architect review** | |
| F1 objects ≥ 24,310 and bytes ≥ 13.27 GB, exact from the refs; the G-R1 inventory is before + objects | 1, 6 |
| F2 a seedBound mismatch is a HOLD (exit 4) | 2 |
| F3 hard set vs info set; db1 before the wrapper; db0 kept as evidence | 2 |
| F4 sidecar text and shard size against the index | 2 |
| F5 G-R1 does not re-hash | 6 |
| F6 STOP unless `vendor_free` = 1 | 2 |
| F7 summary printing with `.get`; the chunk table goes to G-R1 | 2, 6 |

## 10. Run log

- 2026-11-01 13:24Z run 1: **FAIL** at plan, before the importer started: `open /srv/renoda/app/infra/.env.production: permission denied`.
  - The script was started in a server tmux session whose tmux server dates from 2026-10-20 and lacks the later `renoda-team` group. The env file is `utku:renoda-team 0640`.
  - Nothing was changed: invariants are clean.
- 2026-11-01 13:26Z run 2: **`G-P PLAN: OK`**.
  - **How it was started:** from the owner's pane with `setsid nohup nice -n 10 bash …/gp-plan.sh`, not from tmux. Script sha256 `69c4b740…f2b8`, evidence `~/cv2-05f3-gp-20261101T132609Z/`.
  - **Plan result:**
    - CREATE 4306, NOOP/CONFLICT/BLOCK 0, no issues, 44 categories equal to the r4 table (kanepe 387, koltuk 386, tablo 347, sehpa 302, hali 269, sandalye 252, …).
    - seedBound 267, placementMigration present.
  - **Canary:** 95 products.
    - Composition: 16 widened, 90 with four images, 65 front-unscreened.
    - Mounts: floor 63, wall 19, ceiling 6, surface 7. Covers all 44 categories.
  - **Objects and bytes:** 25,676 objects, 13,681,087,529 bytes (equal to the index refs).
  - **Chunks (index products objects bytes):**
    - 0 95 565 230842259
    - 1 500 2990 1618589224
    - 2 500 2979 1565551052
    - 3 500 2974 1620602955
    - 4 500 2978 1566395239
    - 5 500 2985 1556764765
    - 6 500 2984 1667921210
    - 7 500 2985 1551081783
    - 8 500 2976 1585466442
    - 9 211 1260 717872600
  - **Shas for G-R1:**
    - `planSha256` `1d650e3b4f2b9ef34f81cdff5ef100aab7645a9436e16ee7c0b396f1fb636e72`
    - `uploadPlanSha256` `d2907f16b7113c6f594c3d34d7bca7cba7df06bac84ca4a3dc371a3954f819e6` (ack `d2907f16b711`)
  - **Invariants:** checkout clean at `8323225227c2`; prod containers unchanged; no importer left; live hard set unchanged; products 267 → 267; scratch unchanged.
  - **Rule for later gates:** live-profile importer runs need the `renoda-team` group, so they are started from the owner's pane (setsid), not from the old server tmux.
