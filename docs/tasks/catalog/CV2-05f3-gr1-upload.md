# CV2-05f3 G-R1: the R2 upload of wave 1

This document covers gate G-R1. Sources:

- spec `CV2-05f3-bulk-importer.md` 4.8 and section 8 step 5;
- runbook `CV2-05h-ops-runbook.md` 1.6, 4.1–4.3 and 9.4.

The owner has given the go for G-R1. It is **the first live write of wave 1**: 25,676 immutable objects go into the public bucket `renoda-demo`. It writes nothing to the database and deletes nothing. A G-R1 OK is not a go for G-B1 or G-A1.

**Rev 2** applies the security review (CHANGES NEEDED, F1–F8) and the architect review (APPROVE with doc fixes, A1–A6); section 10 maps each finding.

Script: `gr1-upload.sh`, sha256 **`49a8173e0d0a81119d3c87659cfa67ce38350dcb206204459a99ae381e7b44b0`**.

**Bound values from G-P** (`gp-plan.md` section 10):

- `uploadPlanSha256` `d2907f16b7113c6f594c3d34d7bca7cba7df06bac84ca4a3dc371a3954f819e6`, `--ack d2907f16b711`;
- 25,676 objects, 13,681,087,529 bytes, 10 chunks.

## 1. What the code does (`8323225`)

**`probe`** (runbook 4.1; `cli.ts` 381, `upload.ts` `probeConditionalPut`). The wrapper calls it without `--kind`.

- **It writes exactly one fixed key, `_probe/if-none-match`, twice**, with `If-None-Match: *`. The key stays and is publicly readable. It is labelled "ours" in `verify`.
- The output is `{enforced, firstStatus, secondStatus}`.
- `probe` is a mutating mode. The wrapper requires `--plan-sha256`, `--ack` and `--yes`; the upload sha is used, and only satisfies the ack rule. The wrapper checks the serving image and that HEAD is contained in `origin/main`. It prints `LIVE WRITE (probe) requested` and passes the R2 key pair.
- On the seed CLI path it opens a **read-write** database session, but only runs `SELECT current_database()…`. The hard-set invariant covers this.

**`upload --kind bulk`** (`bulk-cli.ts`, `bulk.ts` `uploadBulk`, `upload.ts`).

- **It opens no database connection.**
- **Before any write:**
  - it verifies the inputs and recomputes the plan;
  - it requires `--upload-plan-sha256` = `plan.uploadPlanSha256` (`upload_plan_mismatch`);
  - **it fully re-verifies the bundle**: a strict tar scan of the 13 GB of shards, the index sha equal to the stage's, and the formats.
- **Per chunk:**
  - every key is HEAD-classified, 8 at a time;
  - **any `different` refuses the chunk before its first write (`object_exists_different`)**;
  - each missing object is PUT with `If-None-Match: *`, after its bytes are re-hashed against the plan (`upload_source_mismatch`);
  - a 412 means HEAD again (equal is fine). A 501 is `conditional_put_unsupported`, and other PUT or HEAD errors are `object_put_failed` or `object_head_failed`;
  - every write is HEAD-verified, and then the whole chunk is verified again (`object_verify_failed`);
  - then `out/upload-KKK.json` is written through a temp file `out/.upload-KKK.json.<pid>.tmp` and a rename.
- **Idempotent and resumable:** a rerun skips equal objects. It never deletes, lists or overwrites.
- **`--chunk K`** uploads one chunk.
- **Stdout** is 2 lines: the target line, then `{"chunks":[{chunk,objects,bytes,uploaded,equal}],"objects","bytes"}`.

**`report --kind bulk`** is read-only on both sides.

- **Database:** a read-only session.
- **R2:** it HEADs all 25,676 keys into `objects {checked, equal, missing, different}`.
- **`--sample N`:** it GETs N primary GLBs through `https://assets.renoda.app` and re-hashes them.
- **Before G-A1 it reports `ok:false` and exits 2,** because there are no products yet. It is told apart from an error, which also exits 2, by the result line.

**R2 inventory** (runbook 1.6) runs through compose (`backup` one-off, Debian awscli, the read-write asset token, as the architect decided).

- **The aws process runs under `env -i`** with only `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_DEFAULT_REGION`, `S3_ENDPOINT` and `S3_BUCKET`.
- **A listing is refused** if it is empty, if it has no `products/` objects (the seed's 1,068 objects are there), or if any line does not parse.
- **Plan keys** are `products/<productId>/assets/<assetId>.glb|.mobile.glb` and `products/<productId>/images/<imageId>.<ext>`. The key list comes from the `upload-KKK.json` records. Vendors share `products/`, so **a purge is never derived from a difference**.

## 2. Modes and order (`gr1-upload.sh`)

Each mode is one invocation, and each one refuses to run out of order. It is started **from the owner's pane with `setsid`** (not the old server tmux, which lacks the `renoda-team` group):

```bash
setsid nohup nice -n 10 bash ~/cv2-05f3-s2-tools/gr1-upload.sh <mode> > ~/cv2-05f3-gr1-<mode>-$(date -u +%Y%m%dT%H%M%SZ).log 2>&1 < /dev/null &
```

**Before every start, compare `sha256sum ~/cv2-05f3-s2-tools/gr1-upload.sh` with the value above. Never replace the script while it runs.**

| # | mode | writes | asserted |
|---|---|---|---|
| 1 | `preflight` | nothing | No upload record. The full scratch fingerprint equals G-P's `scratch0.txt`. G-P's `gp.txt` names this `uploadPlanSha256`. `report --sample 0`: checked 25,676, missing 25,676, equal 0, different 0, planned 4306, present 0. R2 inventory BEFORE. |
| 2 | `probe` | `_probe/if-none-match` (twice) | A valid preflight marker. exit 0; `LIVE WRITE (probe)`; `enforced` true, second 412, first 200 or 412. If not enforced: STOP, and the owner decides on `head-then-put` (a script change). |
| 3 | `upload 0` | chunk 0: 565 objects, 230,842,259 bytes | Valid preflight and probe markers. The probe run's `finish.txt` is clean, and **the probe is less than 24 h old** (its age is printed). exit 0; `LIVE WRITE (upload)`. The result equals the G-P chunk row; uploaded + equal = objects. The record is **newer than this run's `pid.txt`**, has no key material, and is consistent: 565 unique keys, the bytes, the uploaded count and the key shape. **INFO line if a first run of the chunk finds equal > 0.** |
| 4 | `check` | nothing | `report --sample 0`: equal 565, missing 25,111, different 0, present 0. **A public HEAD** of the canary's primary GLB, mobile GLB and one image per extension (`curl -sI` with `Origin: https://renoda.app`). Status 200 and Content-Length = record bytes are asserted; Content-Type, Cache-Control and Access-Control-Allow-Origin are recorded. Writes the canary-check marker. **Owner pause** (section 4). |
| 5 | `upload 1-9` (or smaller ranges) | chunks 1..9 in order | The same per chunk. K > 0 needs `upload-(K-1).json` and a valid canary-check marker. Stop between chunks with `touch ~/cv2-05f3-gr1.stop`. |
| 6 | `check` (optional) | nothing | equal = the uploaded chunks' objects. **An interrupted chunk has no record, so `check` fails by design: finish that chunk first.** |
| 7 | `verify` | nothing | All 10 records. The BEFORE inventory in the state directory has the sha the preflight marker recorded. `report --sample 25`: equal 25,676, missing 0, different 0, public sample 25/25. R2 inventory AFTER. |

**The `verify` diff:**

- **Asserted:**
  - the union of the records is 25,676 keys, 13,681,087,529 bytes and 4306 product prefixes;
  - every plan key is in AFTER, with its size;
  - **no plan key was in BEFORE**;
  - **no key under any plan product prefix `products/<planProductId>/` that is not a plan key, before or after.**
- **Information only:**
  - the delta line (AFTER − BEFORE = plan + other new − gone);
  - other new keys and gone keys, up to 20 each (vendors);
  - `_probe/if-none-match` (ours).

**State markers (F1).** `preflight.ok`, `probe.ok`, `check-000.ok` and the BEFORE inventory are written into the run's evidence directory first.

- They are moved into `~/cv2-05f3-gr1-state/` (copy + rename) **only after the OK verdict**, which comes after `finish`.
- Each marker carries `U=<uploadPlanSha256>`, `script=<script sha>`, `ev=<evidence dir>`, `epoch=` and, for the preflight, `before_sha=`.
- A later mode accepts a marker only with the same U and the **same script sha**. A script change therefore means rerunning `preflight` and `probe`; the probe rewrites the same key.

**Every mode:**

- runs everything inside `main()`;
- takes `flock` on the G-R1 lock plus the step-2 and G-P locks;
- prints `pid/pgid/sid` and records the script sha;
- writes evidence to `~/cv2-05f3-gr1-<mode>-<UTC>/` (0700);
- sets `GIT_OPTIONAL_LOCKS=0`, unsets the docker and compose variables, and runs with `umask 002`;
- prints a phase line per step and per chunk;
- applies a `MemAvailable` gate of 6 GiB before each wrapper call.

**Facts checked (STOP otherwise):**

- checkout `8323225227c2` is clean and contained in `origin/main`;
- the container list is non-empty and contains `keyif-prod-api-1`;
- api, worker and postgres are running, and api and worker run the image;
- the env file is readable, and `.env.backup` is readable if it exists;
- no one-off container exists;
- no ungranted lock;
- no stop file;
- **no `out/.upload-*` temp file**;
- the index and stage shas are those of step 2;
- `in/`, `bundle/` and `run/` are not writable;
- every existing chunk record is free of key material.

**Secrets (F2, F3).** No key is printed. `nokeys` checks every wrapper stdout and stderr, every listing and every chunk record for:

- the values of `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `POSTGRES_PASSWORD`, `CLOUDFLARE_TUNNEL_TOKEN`, `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY`, `JWT_*` and `DATABASE_URL`, plus the password part of any URL value.
  - The values come from `.env.production` and from `.env.backup` if present, read through a pipe and never stored.
  - Inline ` #…` comments and one pair of surrounding quotes are stripped, and values shorter than 8 characters are ignored.
- credential-like patterns.

**A hit truncates the offending files, lists them in `$EV/REDACTED-<tag>`, and the STOP line says so.**

**Invariants**, on every exit and part of the verdict:

- the checkout is unchanged;
- the long-running `keyif-prod-*` containers are unchanged;
- no one-off container is left;
- the live hard set is unchanged: the migration fingerprint, batches, families, placement rules, source products and source models;
- the scratch fingerprint is unchanged. **The full fingerprint is used in every mode except `upload`**, which leaves out `out/` itself and the upload records.

Products, assets and images are printed only.

**Verdict:** `G-R1 <MODE>: OK …` (exit 0) or `G-R1 <MODE>: FAIL (…; first STOP)` (exit 1). A FAIL promotes nothing.

## 3. Expected sizes, time and cost

- **Objects:** 25,676 objects and 13.68 GB. That is more than the 24,310 bundle files, because shared image shas become one object per anchor.
- **Time:** each upload invocation re-reads the 13 GB of shards (about 22 s in step 2, plus the verification). It then pushes about 1.6 GB per full chunk, at the server's uplink speed, which has not been measured.
- **Cost (R2 list prices):** class A about $0.12, class B about $0.07, egress $0. Storage is about $0.21 a month above the 10 GB free tier.

## 4. Recommendation: canary chunk 0 first, then pause

The order is `preflight` → `probe` → `upload 0` → `check`. The owner then opens the printed public URLs, and gives the go for `upload 1-9` (one invocation) → `verify`. Reasons:

- it proves the real R2 path end to end (conditional PUT, metadata, content type, cache and CORS headers, public read) on 1.7% of the objects;
- chunk 0 is exactly the G-A1 canary;
- a STOP after it leaves nothing referenced.

## 5. Abort and resume (F7, A2)

**Abort, in this order:**

1. `touch ~/cv2-05f3-gr1.stop`, so no further chunk starts.
2. `docker ps --filter name=^keyif-prod-importer-run- -q` (and `^keyif-prod-backup-run-` during an inventory), then `docker stop <id>`. Run `docker rm <id>` if it is still in `docker ps -a`.
3. `kill -TERM -- -<PGID>` with the PGID the script printed. Under `setsid` it is its own session.
4. `docker ps -a` confirms no one-off is left.

Never use `docker compose stop/down/kill/rm`, and never a pattern rm.

**Resume:**

- If an interrupted chunk left `out/.upload-KKK.json.<pid>.tmp`, **the owner removes exactly that file**; the facts phase STOPs while it exists.
- Then `rm ~/cv2-05f3-gr1.stop` and run **the same** `upload K` again. Objects already written are `equal` and skipped, and the record is written at the end. Nothing is ever deleted (spec Q4).

## 6. STOP conditions (A1)

Every assertion above is a STOP. Upload errors are in two lists:

- **Resumable after showing the owner** (rerun the same chunk): `object_put_failed`, `object_head_failed`. These are transient network or R2 errors.
- **Hard STOP** (no rerun; the owner decides): `object_exists_different`, `upload_source_mismatch`, `upload_plan_mismatch`, `stage_bundle_mismatch`, `conditional_put_unsupported`, and `object_verify_failed` unless understood.

The script names the class in the STOP line. Other G-R1 STOPs:

- a plan key present before the upload;
- the probe not enforced;
- a chunk result different from the G-P table;
- a `check` or `verify` count off, including `check` after an interrupted chunk, which fails by design;
- a public HEAD that is not 200, or has the wrong length;
- a foreign key under a plan product prefix;
- key material in an output;
- a stale (> 24 h) or unclean probe;
- a marker from another upload sha or script sha;
- a temp file left by a chunk;
- any invariant.

## 7. What the owner sees

- **Preflight:** missing 25,676 and the inventory BEFORE (objects, bytes, `products/` objects and bytes).
- **Probe:** `enforced` and the statuses.
- **Per chunk:** uploaded, equal, objects, bytes, `durationMs`, the record sha, and the probe age.
- **Check:** equal / missing / different, plus the public HEAD lines (status, content-type, content-length, cache-control, access-control-allow-origin).
- **Verify:** the report counts, the public sample, the plan checks, the foreign-key check, and the information-only delta.

These go into `CV2-05f3-gr1-validation.md` by a docs PR. G-B1 needs its own go.

## 8. Open questions

- **GR1-Q1:** the seed run's (05c) probe result is not in this repo. If R2 does not enforce `If-None-Match`, the script STOPs and the owner decides.
- **GR1-Q2:** settled by the architect: the read-write asset token stays for the listing, under `env -i` (F4).
- **GR1-Q3:** the probe's read-write database session runs a SELECT only. It is accepted and covered by the invariant.
- **GR1-Q4:** `_probe/if-none-match` is public. It is labelled ours in `verify` and listed in the validation doc.
- **GR1-Q5:** the 13 GB are re-read once per chunk. That costs time only, and keeps the stop point between chunks.

## 9. Checks done locally (no server)

- `bash -n` and `shellcheck -S warning`: clean.
- **`nokeys` / `secretvals`** were run against a fake `.env.production` and `.env.backup`:
  - the inline comment and the quotes were stripped;
  - the DB password part was extracted;
  - a clean file passes;
  - files containing the DB password, a JWT secret, the access key id or the backup secret STOP, are truncated to 0 bytes and are listed in `REDACTED-<tag>`.
- **The `verify` diff** was run on a synthetic 4306-product plan:
  - it passes;
  - `_probe` is labelled ours;
  - one added key under a plan product prefix fails as foreign.
- **The public-URL picker** chose the primary GLB, the mobile GLB, `.jpg` and `.png`.
- **The report-count and chunk-record checkers** were tested in rev 1 and are unchanged.

## 10. Review findings applied (rev 2)

| finding | where |
|---|---|
| **Security review** | |
| F1 markers in `$EV`, promoted after the OK verdict; U + script sha; probe `finish.txt` clean | 2 |
| F2 a hit truncates the files and leaves `REDACTED-<tag>` | 2 |
| F3 wider secret set, `.env.backup`, comment and quote stripping, URL password, chunk records | 2 |
| F4 aws under `env -i` | 1 |
| F5 empty, no-`products/` or unparsable listing fails | 1 |
| F7 abort order | 5, script header |
| F8 container list non-empty with api; full fingerprint except upload; record newer than `pid.txt` | 2 |
| **Architect review** | |
| A1 resumable vs hard STOP lists; `check` after an interrupted chunk fails by design | 2, 6 |
| A2 STOP on `.upload-*` temp; the owner removes that exact file | 2, 5 |
| A3 delta as information; foreign keys under plan product prefixes; `_probe` labelled ours | 2 |
| A4 public HEAD of about 4 canary URLs | 2 |
| A5 INFO when a first chunk run finds equal > 0 | 2 |
| A6 probe age printed; STOP over 24 h | 2 |

## 11. Run log (2026-11-01, script rev 2.1 sha256 `49a8173e…44b0`, every mode started from the owner's pane with setsid)

| mode | verdict | facts |
|---|---|---|
| preflight 16:00Z | OK | every plan key missing (25,676); inventory before 1,069 objects / 711,783,062 bytes (1,068 seed objects under `products/` + `_probe/if-none-match`) |
| probe 16:08Z | OK | `{"enforced":true,"firstStatus":412,"secondStatus":412}` (the key already existed from the seed probe) |
| upload 0 16:09Z | OK | 565 uploaded, 0 equal, 230,842,259 bytes, 61 s |
| check 16:10Z | OK | 565 equal, 25,111 missing, 0 different; 3 public canary URLs 200 with `model/gltf-binary` / `image/jpeg`, `Cache-Control: public, max-age=31536000, immutable`, CORS header |
| owner look | ok | owner: "iyi. Tek seferde hallet." |
| upload 1-9 16:27Z | OK | per chunk uploaded = objects, equal 0; 455-569 s per 500-product chunk; chunk 9 (211 products) 180 s |
| verify 17:40Z | OK | all 25,676 objects (13,681,087,529 bytes) in R2 with their sizes, none before, no foreign key under the 4,306 product prefixes; report equal 25,676 / missing 0 / different 0; public sample 25/25 |

The live DB hard set and products (267) were unchanged in every mode. Objects stay unreferenced until G-A1; abandoning wave 1 leaves them (about $0.21/month, no live purge).

## 12. Deploy of PR #51 right after G-R1 (cloudflared security notice + postgres pin)

- Script `ops/cf-deploy.sh`, sha256 `2172ca05…2412` (security review applied), evidence `~/cf-deploy-20261101T175215Z/`.
- Pre-deploy dump: `~/backups/pre-deploy-20261101T175215Z.dump`, 586,544 bytes, sha256 `de3a7af6e4fce7d63b8f7d4e7778d889b684a5753c084990c4f6db36d4f9c8b7`, 64 TABLE DATA entries.
- The previous postgres image was kept as `renoda/postgres:pre-cf-20261101T175215Z` (`46f2661e…`).
- `infra/deploy.sh origin/main` deployed `fcaf4b72238d` (17:52–17:54Z):
  - api and worker are at revision `fcaf4b72238d`;
  - cloudflared went 2026.9.3 → 2026.10.7, with 2 registered connections and restart count 0;
  - api and postgres are healthy;
  - PostGIS: library 3.7.0, extension 3.6.4 (unchanged; the `ALTER EXTENSION` comes after G-A2);
  - renoda.app 302, m.renoda.app 200;
  - fingerprint `46:…` and counts unchanged.
- Consequence for later gates: the deployment checkout and importer image are now `fcaf4b72238d`. Its diff from 8323225 is infra only, and nothing under `apps/` or `packages/` changed, so the G-P plan/upload shas stay valid. G-B1/G-A1 run on this checkout.
