# CV2-05b-3 validation: bundle, stage, generate, upload, report, local-seed, purge

Status: code implemented and checked locally after the first review round (`CV2-05b-3-review.md`: CHANGES REQUIRED, M1 to M3 and the minors); **not committed**. A short verification review of the fixes is still due before the commit (the workflow also requires the API-security pass).
Base `02ec1cf` (05b-2). Spec: `CV2-05b-seed-import-plan.md` rev 3, row 05b-3 and every section it references (§2.2, §2.4, §2.8, §2.11, §2.12, §2.15, R2-2, R2-3, R2-4, R2-6), plus `CV2-05b-architect-review.md`.
Authorship: Claude agent work, continuing the committed 05b-1 and 05b-2 work.

**Headline.** On the real S inputs, `verify` and `stage` now pass for **all 267 records**. The three records A could not derive a mobile file for (spec risk R5) are derived by a new deterministic position-weld fallback in `apps/worker/src/glb.ts` (owner decision 2026-10-28), 25 000 triangles each, bounds within 5e-5 m, silhouettes within 0.04 percent over three views. `generate` therefore has everything it needs; it has still **not** been run on real data in this round (hard rule), only its pure part was sized in memory.

## Review fixes (2026-10-28, after `CV2-05b-3-review.md`)

| finding                                                                      | fix                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | evidence                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **M1** bundle path not bound to the committed pin                            | `assertStageBoundToMetadata` (pure, in the package) rebuilds both committed files from `verified + stage` and requires the pinned hashes; called by the CLI before `plan`/`upload`/`apply`/`report`/`rollback --purge-objects` on the bundle path. No-op while the pins are `null` (today), mandatory afterwards. Stable code `stage_metadata_mismatch`; a pin with missing bytes is `seed_metadata_unavailable`, never silently skipped.                                          | package tests (tampered derived sha, tampered height map, pin without bytes); DB-check "M1": genuine stage passes, a hand-edited height map and a forged derived sha are refused for `plan`, `upload` and `apply`, nothing is written                                                                                                                                             |
| **M2** purge deletes by presence; CLI commits the rollback before validating | `purgeObjects` deletes a key only when the object's length and `sha256` metadata equal the plan (otherwise it is counted `foreign`, left alone, exit 3); every plan key must match `^products/<uuid>/(assets\|images)/<file>$` or the whole purge is `upload_plan_mismatch` before the first delete. New `assertPurgePreconditions` (live refusal, bucket, `upload_plan_sha256` equals the plan hash, key shape) and the store are built **before** `rollback` commits.            | DB-check "M2": wrong bucket or non-loopback endpoint leave the batch `APPLIED` with all 3 products; each precondition function case; a replaced object survives (`foreign: 1`, 11 deleted, exit 3)                                                                                                                                                                                |
| **M3** runbook not self-enforcing                                            | New reviewed `apps/worker/scripts/cleanup-demo-data.sql` (single transaction, `ON_ERROR_STOP`, database-name guard, id set compared with the saved file, `RAISE` on every count, generic foreign-key scan, post-condition counts) and the reviewed bucket helper `cleanup-demo-objects` (dry run first, aborts on any non-matching key). Both are rehearsed by the runner.                                                                                                         | runner rehearsal on a scratch database seeded with the owner's shape (267 + 45 products, 1267 events, 9 designs and rooms, decoys with the same names under another owner, a platform template room): 5 negative cases abort with the database unchanged, the positive case deletes exactly the demo set and leaves every decoy. Bucket helper: `transfer.test.ts` and a CLI case |
| m1 `generate` did not re-verify                                              | `generate` re-opens the bundle, requires `stage.inputs.bundleSha256 === tar sha256`, re-runs the measurement and compares height maps, mobile facts and image formats (`recheckStage`: `stage_bundle_mismatch`, `stage_measure_mismatch`)                                                                                                                                                                                                                                          | `stage.test.ts`; on the real data `recheckStage` passes (in memory, nothing written)                                                                                                                                                                                                                                                                                              |
| m2 sidecar optional                                                          | required: `bundle_sidecar_missing` / `bundle_sidecar_mismatch`                                                                                                                                                                                                                                                                                                                                                                                                                     | DB-check CLI hygiene case                                                                                                                                                                                                                                                                                                                                                         |
| m3 workers kept writing after a failure                                      | shared failure flag, `Promise.allSettled`, first failure rethrown                                                                                                                                                                                                                                                                                                                                                                                                                  | `transfer.test.ts` (no PUT after the failure was reported, queue not drained)                                                                                                                                                                                                                                                                                                     |
| m4 equality ignored content headers; probe accumulated keys                  | `equal` also needs the same `Content-Type`; the probe uses the single key `_probe/if-none-match` (a rerun probes the same object)                                                                                                                                                                                                                                                                                                                                                  | `transfer.test.ts`                                                                                                                                                                                                                                                                                                                                                                |
| m5 idle timeout only                                                         | total deadline (180 s default) added next to the socket idle timeout                                                                                                                                                                                                                                                                                                                                                                                                               | code; boundary tests unchanged                                                                                                                                                                                                                                                                                                                                                    |
| m6 committed fields trusted beyond the pin                                   | `loadSeedMetadata` re-derives ids, keys, slug, anchor, fixture type, price and vendor from the record's own keys and the embedded defaults (`metadata_derivation_mismatch`); object keys must match the committed shape in the schema                                                                                                                                                                                                                                              | package tests (every field tampered with both pins re-stamped)                                                                                                                                                                                                                                                                                                                    |
| m7 CLI input and mode behaviour                                              | `--sample`/`--limit` must be decimal counts; `local-seed` without `--yes` runs in a read-only session; `--yes` without the digest is `mutation_ack_required`; a second `stage` is `stage_exists`                                                                                                                                                                                                                                                                                   | DB-check CLI hygiene case                                                                                                                                                                                                                                                                                                                                                         |
| m8 test quality                                                              | exact codes instead of `not.toBe('no error')`; dist cap now `400 000 + 2 x actual metadata bytes + 50 000`; privacy assertions look for the `private_name` key and specific tokens instead of the word "private"; determinism compared as serialised strings; the missing tests the review listed were added                                                                                                                                                                       | the test files                                                                                                                                                                                                                                                                                                                                                                    |
| m9 height-map headroom                                                       | **decided now, with real numbers**: serialised on the real S data the single file would be 1 830 995 bytes (1 093 575 without maps), over the 1.5 MB cap, and integer-millimetre encoding is still 1.61 MB. So the spec's own contingency is implemented: height maps are a sibling committed file `seed-v2-heightmaps.json` with its own pin line, embedded constant and 1.5 MB cap. Real sizes: **metadata 1 093 575 B, height maps 738 911 B**.                                 | package tests; real-data in-memory sizes                                                                                                                                                                                                                                                                                                                                          |
| m10 family key on the live path                                              | recorded in `CV2-05b-seed-import-plan.md` §3.2 (05d prerequisites): the live apply runs the bundle path, or the key must be committed with owner consent                                                                                                                                                                                                                                                                                                                           | doc                                                                                                                                                                                                                                                                                                                                                                               |
| n1, n2                                                                       | dead code removed (`fsutil.ts`, `inspect-core.ts`, dynamic import in `stage.ts`); the pin rewrite is atomic (temp file plus rename); `measure.ts` no longer re-reads a model it already measured; `report` checks that each product belongs to the bound vendor of its source                                                                                                                                                                                                      | code                                                                                                                                                                                                                                                                                                                                                                              |
| Deviation 1 conditions                                                       | (a) path-vs-buffer equality test and "no `format` key on the path variant" in `src/catalog/inspect-equivalence.test.ts` (same facts for the same file, same read-cap code, same error code for garbage); (b) note added to `CV2-05f-bulk-abo-pipeline.md` §6: the inspection bundle is rebuilt from the commit that contains 05b-3 and its sha256 recorded, the S-run bundle `f5c6a8c8…` is historical evidence only; (c) the worker tests ran against the rebuilt package (below) | tests, doc                                                                                                                                                                                                                                                                                                                                                                        |

### Owner decisions applied (2026-10-28)

1. **R5 mobile derivation: weld before simplify** (`apps/worker/src/glb.ts`, also used by production `mobile-backfill`). Diagnosis (real data): the three meshes are triangle soup, 6 vertices per position (toilet: 83 738 vertices for 13 952 unique positions, a closed manifold), every normal equal to its face normal (100 percent for toilet and basin, 97 percent for the coffee machine), UVs identical across wedges at about 73 percent of positions. meshoptimizer treats every such corner as a locked seam, so nothing collapses (not even with `lockBorder` off, not even after the standard `weld`, whose key includes the normals).
   Fix: only when the standard attempt cannot reach the budget, the original is retried on a clone with `simplifyWelded`: corners with the same position and the same value of every attribute except the normal are welded (UV seams, colours and extra UV sets stay separate vertices); a primitive that is flat-shaded (at least 95 percent of triangles carry their face normal) has its normal dropped for the simplification and exact per-triangle face normals are rebuilt afterwards (flat stays flat); otherwise the normal is part of the weld key (distinct normals stay distinct). UVs enter the simplifier's error metric. Float32 output, first-use ordering, no randomness. Models the standard path already handles are untouched (`report.weldedFallback` is absent). Morph targets, skinning and non-triangle modes keep the original failure.
   Tests (`src/mobile-weld.test.ts`): a 60 k-triangle flat-shaded unwelded sphere (bounds within 2 mm, ≤ 25 000 triangles, flat normals rebuilt, UV seam kept, surface still closed: every position-welded edge shared by exactly two triangles, deterministic bytes), a smooth-normal soup (normals preserved), a model on the plain path (no fallback), morph targets (still the original error). On the real records, with the production builder:

   | record                    | triangles before | after  | bounds max abs delta (m) | silhouette mismatch, front + side + top | mean shade difference | derived file sha256 (first 12) | bytes   |
   | ------------------------- | ---------------- | ------ | ------------------------ | --------------------------------------- | --------------------- | ------------------------------ | ------- |
   | `toilet-close-coupled`    | 27 920           | 25 000 | 4.6e-5                   | 0.02 % of 140 417 px                    | 0.0035                | `e3a7569f9ce8`                 | 927 288 |
   | `coffee-machine-espresso` | 49 668           | 25 000 | 1.8e-5                   | 0.04 % of 221 154 px                    | 0.0090                | `8a49099ddc5d`                 | 912 704 |
   | `basin-pedestal`          | 29 802           | 25 000 | 1.9e-5                   | 0.04 % of 156 002 px                    | 0.0063                | `d5febeddf334`                 | 932 968 |

   Texture sizes stay 1024; two independent `stage` runs gave identical file hashes (deterministic on this arm64 machine; across machines the shipped file is the pinned artefact, as §2.15 says). The render evidence (flat-shaded orthographic front/side/top, original left, derivative right) is in `~/catalog-scratch/cv2-05b-3/render/*.png`; the toilet sheet was inspected and the two columns are visually indistinguishable. Reduction is only 10 to 50 percent, which is why the error stays tiny. No new dependency (it uses the already pinned `meshoptimizer` 1.2.0 `simplifyWithAttributes`).

2. **Local profiles accept exactly `ulass-macbook-pro.local`** (plus loopback) as the `ASSET_PUBLIC_URL` host: `LOCAL_PUBLIC_HOSTS` in `profile.ts`, also in the loopback HTTP policy. Never for `live` (pins `https://assets.renoda.app`), never for `--assets remote`, no other `.local` name (tests: other `.local` names, a look-alike suffix and `live` are refused). The S3 endpoint stays loopback only.
3. **`interaction_events` of the demo products are deleted** in the cleanup transaction with a count check of exactly 1267.

## Isolation (kept)

- Tests used synthetic bundles only. Databases: `keyif_catalog_e2e` through `node apps/worker/test/run-catalog-import.cjs` (it forces e2e, creates a uniquely named scratch DB and drops it). **No statement was written to `keyif_catalog`.** Its only contact in this task was one read-only session (SELECT only) before the first round, to count the rows the cleanup deletes.
- Storage: a loopback fake S3 server inside the test process, and fresh scratch buckets on the local RustFS (`cv2-05b3-<uuid>`) created and deleted by the test. A bucket and database listing after the runs shows no `cv2-*` leftovers. **The existing `keyif-catalog` bucket and every other bucket were never written.** No R2, no network beyond localhost, no tmux pane, dev servers untouched, no `prisma generate`.
- The package `dist/` **was rebuilt** this round (`pnpm --filter @keyif/catalog-manifest build`). Checked first: no source file of `apps/api/src`, `apps/web/src` or `apps/mobile` imports `@keyif/catalog-manifest`, the running API (`apps/api/dist/main`) contains no reference to it, and only the worker and the package itself declare it. So no running dev server loads that directory and the earlier temp-dir workaround (aliases, a second build directory) is gone; the plain commands run now.
- Real-data scratch moved out of `/private/tmp` to `~/catalog-scratch/cv2-05b-3/` (0700): `in/`, `bundle/` (export tar, sidecar), `out/` (stage and the 3 derived files), `render/`.
- `CV2-03-assets-handoff.md` and `docs/tasks/catalog/assets/` untouched. No new dependency, so no new licence to record. Files changed outside the 05b-3 scope: `CV2-05f-bulk-abo-pipeline.md` and `CV2-05b-seed-import-plan.md` (one note each, above).

## Delivered

| spec item                                                      | file(s)                                                                                                                                                                                                                                                                                      |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. strict tar reader (F9)                                      | `apps/worker/src/catalog-import/bundle.ts`                                                                                                                                                                                                                                                   |
| 2. `measure` (F8, F18)                                         | `measure.ts`; buffer variants `inspectModelBuffer` / `inspectImageBuffer` in `apps/worker/src/catalog/inspect-core.ts`                                                                                                                                                                       |
| 3. `derive-mobile` (D7) and the weld fallback                  | `derive-mobile.ts`, `apps/worker/src/glb.ts`                                                                                                                                                                                                                                                 |
| 4. `generate`: committed metadata, height maps, both pin lines | `stage.ts`; pure part in `packages/catalog-manifest/src/seed-import.ts` (`buildSeedMetadataFile`, `buildSeedHeightMaps`, `loadSeedMetadata`, `assertStageBoundToMetadata`, `assertMetadataDerivations`, `pinSeedMetadataSource`, serialisers); embed script `scripts/generate-seed-data.mjs` |
| 5. `upload`, store probe                                       | `upload.ts`, `target.ts`                                                                                                                                                                                                                                                                     |
| 6. `report`                                                    | `report.ts`                                                                                                                                                                                                                                                                                  |
| 7. `local-seed`, `mirror`, `pnpm seed:v2`                      | `local-seed.ts`, `mirror.ts`, `public-http.ts`, root `package.json`                                                                                                                                                                                                                          |
| 8. CLI `apply` wired through stage/bundle inputs               | `cli.ts`, `apply.ts` (source-agnostic)                                                                                                                                                                                                                                                       |
| 9. `rollback --purge-objects`                                  | `rollback.ts`, `cli.ts`                                                                                                                                                                                                                                                                      |
| 10. dist cap                                                   | `seed-import.test.ts` (cap grows with the actual embedded metadata size only)                                                                                                                                                                                                                |
| M3 tooling                                                     | `apps/worker/scripts/cleanup-demo-data.sql`, `demo-cleanup.ts` (CLI mode `cleanup-demo-objects`), `test/cleanup-demo-rehearsal.cjs`, `test/run-catalog-import.cjs`                                                                                                                           |
| tests                                                          | `bundle.test.ts`, `stage.test.ts`, `transfer.test.ts`, `boundary.test.ts`, `profile.test.ts`, `src/mobile-weld.test.ts`, `src/catalog/inspect-equivalence.test.ts`, `seed-import.test.ts`, `test/catalog-import.db-check.ts`, `test/support/{tar,fake-s3,bundle-scenario,glb-variants}.ts`   |
| lint boundary                                                  | `apps/worker/eslint.config.mjs` (network modules only in `public-http.ts`), `boundary.test.ts` (deletes only in `rollback.ts` and `demo-cleanup.ts`, listing only in `demo-cleanup.ts`)                                                                                                      |
| CLI modes                                                      | `verify`, `stage`, `generate`, `snapshot`, `plan`, `upload`, `apply`, `report`, `local-seed`, `probe`, `cleanup-demo-objects`, `rollback [--purge-objects]`, `deactivate`, `reactivate`                                                                                                      |

Design points worth reviewing: one plan from two sources (verified manifests or committed metadata), so `local-seed` rows equal the bundle-path rows (DB-checked) except `family_original_key` (NULL); the committed files are written by a custom serialiser (sorted keys, scalar arrays on one line) and listed in `.prettierignore`; `fetch` is banned everywhere, `public-http.ts` is the only network file (no redirects, host allowlist per call, deadline); `connectStore` demands a loopback endpoint for local profiles and the R2 shape for `live`; every input is read and checked before a connection opens.

## Real-data findings

Inputs (read-only copies): `manifests.json` `2d1b38d1…eb749`, `registry.json` `caa0e1c0…a5dd`, `report.json` `7c15cbcd…dde9`: all three equal `SEED_IMPORT_PINS`. The content-addressed tar was built from the local assets with the real export tool's own `export()` (wrapper `~/catalog-scratch/cv2-05b-3/export_local.py`): 1063 files, 708 870 254 bytes, tar sha256 `ba21e852…31ee` (1065 paths, two ABO images shared by two records each).

1. `verify`: **PASS** (267 selected, gate recomputed equal to the report, F1 identity, bundle 1063 files).
2. `stage`: **PASS for all 267** with final code. 531 GLBs and 532 images re-measured equal to the manifest (F18), 267 height maps, the three derivations above; about 8 s. A second run fails with `stage_exists` until `out/` is cleared.
3. In-memory sizes of what `generate` will write (nothing written to the repo): `seed-v2-metadata.json` **1 093 575 B**, `seed-v2-heightmaps.json` **738 911 B**, each under the 1.5 MB cap. `recheckStage` (the `generate` precondition) passes.
4. `files.sha256`, `seed-local-20261027.tar` and `products.json` in `seed-local/` are not used by the importer.

## Checks (2026-10-28, final tree, `/Users/ulasctmac/projects/keyif-catalog-v2`)

| check                                           | command                                                                                   | result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| catalog-manifest typecheck                      | `pnpm --filter @keyif/catalog-manifest typecheck`                                         | exit 0                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| api typecheck                                   | `pnpm --filter @keyif/api typecheck`                                                      | exit 0                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| worker typecheck                                | `pnpm --filter @keyif/worker typecheck`                                                   | exit 0 (against the rebuilt package)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| lint                                            | `npx eslint . --max-warnings 0` (whole repo)                                              | exit 0, no output                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| prettier                                        | `npx prettier --check` on every file I touched or added                                   | clean, except pre-existing `apps/worker/src/glb.ts` (my edit follows its style and does not reformat it) and the two long-standing unformatted docs; `CV2-05b-3-review.md` is not mine                                                                                                                                                                                                                                                                                                                                          |
| catalog-manifest tests                          | `pnpm --filter @keyif/catalog-manifest test` (dist assertions run against the real build) | 6 files, **253 passed** (251 after round 1)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| worker unit tests                               | `pnpm --filter @keyif/worker test`                                                        | 23 files, **289 passed** (274 after round 1; +5 weld, +4 inspector equivalence, +updated transfer/stage/boundary/profile)                                                                                                                                                                                                                                                                                                                                                                                                       |
| runner DB-check, default                        | `node apps/worker/test/run-catalog-import.cjs`                                            | `dbCheckExit` 0; 25 tests: **23 passed, 2 skipped** (legacy seed, RustFS probe); e2e fingerprint equal, 58 tables; scratch dropped                                                                                                                                                                                                                                                                                                                                                                                              |
| runner DB-check, full                           | `node apps/worker/test/run-catalog-import.cjs --rustfs-probe --with-legacy-seed`          | `dbCheckExit` 0; **25 of 25 passed**; e2e fingerprint equal; scratch migration preservation `true` (32 migrations); RustFS probe `enforced: true` (200 then 412), scratch bucket deleted; cleanup-SQL rehearsal below                                                                                                                                                                                                                                                                                                           |
| cleanup SQL rehearsal (inside both runner runs) | scratch DB seeded with the owner's shape                                                  | wrong database name, ids file one short, ids file with a foreign id, a favourite on a demo product, a vendor member on a demo vendor: **all abort (psql exit 3) with the database unchanged**; positive run: products 312 to 45, designs 10 to 1, rooms 12 to 3, users 7 to 5, vendors 5 to 3, events 1272 to 5, images 312 to 45 (decoys: another owner's "Renoda Vitrin" design, a platform template room with that name, the owner's other room, `demo@renoda.local`, the 45 legacy products and 5 legacy events all intact) |
| Python export tests                             | `python3 -I -B -m unittest discover -s tools/catalog-cv2 -p 'test_export_cv2_05b.py'`     | 26 passed (tool untouched)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| real data                                       | `cli verify` and `cli stage --scratch ~/catalog-scratch/cv2-05b-3`                        | PASS, 267 (see above)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

`--manifest-src` (runner flag, `CV2_05B_MANIFEST_SRC=1`) still exists for a checkout whose package dist is stale; it is not needed now.

### DB-check additions (`keyif_catalog_e2e`, fake S3 on loopback)

1. Bundle path through the CLI (`verify`, `stage`, `plan`, `upload`, `apply`, `report --sample`, `rollback --purge-objects`) with the refusals listed in the first round (digest, anonymous public fetch 403, tool commit, request log HEAD and PUT only).
2. Purge: retained product keeps its objects (`foreign: 0, gone: 8` on rerun), foreign object left in place, preconditions before the rollback commits (M2).
3. M1 binding: genuine stage passes; hand-edited height map and forged derived sha refused for plan, upload and apply.
4. m6 height-map validation in `apply`; m3 one-pass scene scan.
5. `local-seed` row-for-row equal to the bundle path (now with both committed files), `--limit`, empty source, remote refused for e2e.
6. CLI hygiene: sidecar, `--sample`/`--limit`, `--yes` needs the digest, plan-only `local-seed` leaves the database fingerprint unchanged, `cleanup-demo-objects` refuses `live` and an out-of-window count without deleting.
7. RustFS probe: on a fresh scratch bucket the second `If-None-Match: *` write returned 412 PreconditionFailed, so RustFS enforces the condition (R2-6 satisfied for documenting `local-seed`); upload, idempotent rerun and foreign-object refusal pass there too.

## Deviations from the spec (and why)

1. **`inspect-core.ts` edited, kept** (review recommendation: KEEP, conditions met above). The inspector bundle built from this commit has different bytes than the S-run bundle `f5c6a8c8…` (recorded in the 05f spec).
2. **No `fetch` anywhere**, `node:http`/`node:https` in the single file `public-http.ts`.
3. **`local-seed --only mobile` is not implemented** (every row carries a primary URL); `--limit n` is.
4. **`family_original_key` is NULL on `local-seed` rows** (never committed, R2-4); the live apply runs the bundle path (plan §3.2).
5. **Two committed data files, custom serialisation, `.prettierignore`**: the 1.5 MB cap is per file and the real size of the combined data is 1.83 MB (m9), so the spec's contingency (height maps separate) is implemented.
6. **`generate` writes into the repo** (`--repo`): both data files (exclusive create, `generate_exists` otherwise) and both pin lines (atomic rewrite); it does not run the `seed-data` embed step (a named runbook command; a package test fails until it was run).
7. **`rollback --purge-objects` needs the plan inputs** (scratch set or embedded metadata) because the batch row only stores the hash.
8. **The upload digest** is the upload-plan digest (`--upload-plan-sha256`).
9. **05b-2 test fixture changed** (real height-map shape) and the 05b-2 "apply without verifier" test replaced.
10. **Mobile derivation changed for production**: `buildMobileDerivative` gained a fallback (owner decision). It only runs when the standard path misses the budget, so every model that worked before produces the same bytes; `mobile-backfill` models that used to fail now get a derivative.
11. **Not done from the 05b-2 review**: m8 (migration hygiene), n1 to n3. (m9 is done, below.)

### m9 applied (orchestrator decision 2026-10-28): per-vendor random password hash

`apply` no longer writes a constant hash. For each importer vendor it creates (state `absent`) it draws 32 bytes from `crypto.randomBytes`, hashes them with argon2id using the API's scheme (`randomUnusablePasswordHash` in `apply.ts`: `hash-wasm` `argon2id`, 64 MiB, 3 passes, 4 lanes, 16-byte random salt, 32-byte tag, encoded `$argon2id$v=19$m=65536,t=3,p=4$...`, the parameters and format of `apps/api/src/auth/password.ts`) and stores only the hash. The plaintext exists only as an argument inside that function; it is never returned, logged, written to the batch row or any file. The hashes are computed before `BEGIN` (hashing is slow) and a re-apply after a rollback draws new ones. There is no environment variable or config for it.

- **New dependency in the worker:** `hash-wasm` 4.12.0 (MIT), the same pinned version `apps/api` already uses (already in the pnpm store; `pnpm-lock.yaml` gained the importer entry). The worker cannot import API code, and `crypto.argon2Sync` needs Node 24.7+ while the images run Node 22.
- **Login stays impossible:** DB-check asserts each vendor user has its own hash of that format and that the API's own `verifyPassword` returns `false` (no throw) for the empty string, several passwords and the hash itself.
- **Rollback protection unchanged in effect:** the vendor fingerprint is `md5` of the whole profile and user rows taken right after the insert, so it covers the random hash; any later change to the credential (or any other column) still protects the vendor. The old explicit comparison against the constant was redundant and is removed (the existing "changed password keeps the vendor" test passes through the fingerprint).
- Checks after the change: `pnpm --filter @keyif/worker typecheck` exit 0, `eslint apps/worker` exit 0, worker unit tests 289 passed, default runner DB-check `dbCheckExit` 0 with 23 passed and 2 skipped (e2e fingerprint equal).

## Open questions

1. ~~m9~~ **Closed (orchestrator decision 2026-10-28):** the fixed `IMPORT_PASSWORD_HASH` constant is gone; see "m9 applied" below. Nothing to answer.
2. The weld fallback changes a shipped derivative path. It is deterministic and tested, but a reviewer should look at `simplifyWelded` (about 200 lines in `glb.ts`) and at the render sheets before the commit.
3. The 05b-2 notes stand: `reactivate` and vendor-protection choices unchanged.

## Owner decision 2026-10-28 (recorded): replace the demo data with the real import

The 267 ad-hoc demo products in `keyif_catalog` and the demo designs are **deleted** and the products are re-imported with the real importer. Deletion covers the vendors `renoda-acik-katalog` and `renoda-studyo` (created by the ad-hoc loader `scratchpad/seed-local/load-seed.cjs`), their products, their `interaction_events` (decision 3) and their objects under `products/<id>/` in the local `keyif-catalog` bucket. After the import the demo designs ("Renoda Örnek Daire", "Renoda Vitrin") are rebuilt against the new product ids.
Live counts (read-only session): 312 products (45 legacy: `lal-ev` 16, `mera-form` 24, `odak-nesne` 5; 212 `renoda-acik-katalog`; 55 `renoda-studyo`), both vendors with 0 `vendor_members`, 9 designs (7 "Renoda Vitrin ...", 2 "Renoda Örnek Daire ...") on 9 rooms of the same names (15 rooms and 9 designs in total) all owned by `demo@renoda.local` (kept), **1 267 `interaction_events`** on the demo products, and `catalog_import_batches` does not exist yet in `keyif_catalog` (the 05b-2 migration is not applied there).

## Owner runbook (nothing below has been run against `keyif_catalog` or the live bucket)

Run from `/Users/ulasctmac/projects/keyif-catalog-v2` unless stated. The postgres client tools run in the container (`docker exec ... keyif-postgres-1`, user `keyif`); there is no host `psql`.

```bash
export CV2_05B=$HOME/catalog-scratch/cv2-05b-3        # 0700, outside the repo, holds the only built tar and the derived files
```

### A. Inputs

| need                                                       | where                   | status                                                                                                                       |
| ---------------------------------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `manifests.json`, `registry.json`, `report.json`           | `$CV2_05B/in/`          | present, hashes equal the pins (`report.json` came from `scratchpad/05a7d-S2/back/report.json`; `seed-local/` has no report) |
| export tar + sidecar                                       | `$CV2_05B/bundle/`      | present, built from `seed-local/assets/` with the export tool's `export()`, `verify` passes                                  |
| the three derived mobile files                             | `$CV2_05B/out/derived/` | **now produced** by `stage` (weld fallback), pinned by sha256 once `generate` has run                                        |
| `files.sha256`, `seed-local-20261027.tar`, `products.json` | `seed-local/`           | not needed by the importer                                                                                                   |

Nothing has to be scp'd from the ai-server for the local step.

### B. Environment

```bash
cd apps/worker
C="node --env-file=../../.env --import tsx src/catalog-import/cli.ts"
export GIT_SHA=$(git rev-parse --short HEAD)
export ASSET_PUBLIC_URL=http://ulass-macbook-pro.local:9000/keyif-catalog   # or http://localhost:9000/keyif-catalog; exactly these hosts
# DATABASE_URL must be keyif_catalog on localhost:5432 (profile local-catalog), S3_ENDPOINT http://localhost:9000 (loopback only),
# S3_BUCKET=keyif-catalog, S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY from the repo .env. Variables already exported win over --env-file.
```

### C. Backup, migration (first, with the target checked)

```bash
docker exec keyif-postgres-1 psql -U keyif -d keyif_catalog -Atc "select current_database(), inet_server_port()"   # must print keyif_catalog|5432, else STOP
docker exec keyif-postgres-1 pg_dump -U keyif -Fc keyif_catalog > "$CV2_05B/keyif_catalog-before-05b3.dump"
pnpm --filter @keyif/api exec prisma migrate status            # only the 05b-2 migration may be pending
pnpm --filter @keyif/api exec prisma migrate deploy            # applies 20261028090000_catalog_import_provenance (DATABASE_URL = keyif_catalog)
# do NOT run prisma generate (it rewrites apps/api/src/generated under the running API)
```

### D. Cleanup of the demo data (reviewed script, enforced counts)

1. Save the ids (database first, the bucket step needs them; **do not edit the file**):

```bash
docker exec keyif-postgres-1 psql -U keyif -d keyif_catalog -Atc "select p.id from products p join vendor_profiles v on v.id=p.vendor_id where v.slug in ('renoda-acik-katalog','renoda-studyo') order by p.id" > "$CV2_05B/demo-product-ids.txt"
wc -l < "$CV2_05B/demo-product-ids.txt"          # exactly 267
```

2. The transaction (`apps/worker/scripts/cleanup-demo-data.sql`; rehearsed on a scratch database by the runner):

```bash
docker exec -i keyif-postgres-1 psql -U keyif -d keyif_catalog -v ON_ERROR_STOP=1 \
  -v expect_db=keyif_catalog -v ids="$(paste -sd, "$CV2_05B/demo-product-ids.txt")" -f - < apps/worker/scripts/cleanup-demo-data.sql
# prints "cleanup committed: 267 products, 1267 events, 9 designs, 9 rooms, 2 vendors, 2 users" and nothing else on success
```

What it enforces before any delete (every mismatch `RAISE`s, so COMMIT is unreachable): database name equals `expect_db`; exactly 2 users and 2 vendor profiles by e-mail/slug and the profiles belong to those users; 267 products and the id list passed in equals that set in both directions; `demo@renoda.local` exists once and owns exactly 9 designs and 9 rooms (`is_template = false`, same names), every design in a demo room; exactly 1267 events on the demo products; and a **generic foreign-key scan from the catalog itself**: any other table pointing at a demo product, vendor, user, design or room (favourites, reviews, questions, inquiry threads, vendor members, campaigns, bundle members, model requests, import provenance, ...) aborts the run. It then deletes events, designs, rooms, products (images and assets cascade), vendor profiles and users with `GET DIAGNOSTICS` count checks, and finally compares whole-table counts with a snapshot taken before the first delete (products −267, designs −9, rooms −9, users −2, vendor profiles −2, events −1267). Not matched by any predicate: the 45 legacy products and their three vendors, `demo@renoda.local`, the other rooms, a platform template room or another owner's design with the same name.

3. Bucket objects (after the database step; dry run first, nothing is deleted without `--yes` and the exact count the dry run printed):

```bash
$C cleanup-demo-objects --profile local-catalog --ids-file "$CV2_05B/demo-product-ids.txt"
# prints {"dryRun":true,"ids":267,"objects":N,...}; N is expected about 1068 (window 900..1200, else cleanup_count_unexpected)
$C cleanup-demo-objects --profile local-catalog --ids-file "$CV2_05B/demo-product-ids.txt" --yes --expect-objects N
```

It lists `products/<id>/` for each id (ids must be 267 distinct lower-case uuids), aborts before the first delete if any listed key is not `products/<that id>/(assets|images)/<file>`, deletes, then lists every prefix again and requires it empty (`cleanup_leftover`). Legacy objects are `products/<slug>/...` and can never match an id prefix.

### E. Real import (bundle path; local `keyif_catalog`)

```bash
$C verify --scratch "$CV2_05B"       # already PASSES on these inputs
$C stage  --scratch "$CV2_05B"       # already PASSES for all 267 (out/ is filled; `stage_exists` on a rerun: clear out/ deliberately)
$C generate --scratch "$CV2_05B" --repo /Users/ulasctmac/projects/keyif-catalog-v2
#   re-checks the stage against the bundle, then writes packages/catalog-manifest/data/seed-v2-metadata.json (about 1.09 MB)
#   and seed-v2-heightmaps.json (about 0.74 MB), refuses over 1.5 MB each, and rewrites BOTH pin lines in seed-import.ts
pnpm --filter @keyif/catalog-manifest seed-data      # embeds both files; the package tests fail until this was run
pnpm --filter @keyif/catalog-manifest test           # real-file assertions: pins equal, embedded equal, no private data, cap
pnpm --filter @keyif/catalog-manifest build
# review of the two data files and the pin diff, then the commit (data files + pins + seed-data.ts); the dist cap rule is already in the test

$C plan   --scratch "$CV2_05B" --profile local-catalog       # from here the stage is bound to the committed pins (stage_metadata_mismatch otherwise); expect CREATE 267 (212 abo / 27 fixture / 28 sam), no CONFLICT/BLOCK
$C upload --scratch "$CV2_05B" --profile local-catalog --yes --upload-plan-sha256 <uploadPlanSha256>
$C apply  --scratch "$CV2_05B" --profile local-catalog --yes --plan-sha256 <planSha256>
$C report --scratch "$CV2_05B" --profile local-catalog --sample 20     # ok:true, 267 products, 534 images, 1068 objects equal, 20 GLBs re-hashed through the public URL
```

Evidence to record for the real run (spec §2.13): printed target, `verify` hashes, `plan` counts, the derived-file measurements (above), `report` output, 267/2/267/534 row counts, and an editor smoke of one floor, one wall, one ceiling item, one `plafonyer` (state that it can be lowered), one hob on a `tezgah` host, plus one of the three derived-mobile products on a phone.
The legacy-seed survival run on e2e passed this round (`node apps/worker/test/run-catalog-import.cjs --rustfs-probe --with-legacy-seed`); repeat it right before the first real apply.

### F. After the import

- `pnpm seed:v2` (no flags) prints the metadata plan only. On this machine the objects already exist locally, so the matching mode of a rebuild is `--assets none`; `--assets mirror` needs 05c (objects on R2). `report` cannot validate rows written by `--assets remote` (the profile demands a loopback URL); note for 05c.
- Rebuild the designs with `scratchpad/seed-local/design.cjs` and `showcase.cjs` after regenerating their `products.json` from the new rows (`select id, name, slug from products where vendor_id in (the two importer vendors)`); a placement the server validator blocks is reported, not moved.
- Rollback of the whole local import: `$C rollback --scratch "$CV2_05B" --profile local-catalog --batch <id> --plan-sha256 <planSha256> --yes --purge-objects` (all preconditions are checked before anything is committed; unreferenced products, untouched vendors and exactly the batch's upload-plan objects of removed products go; referenced products and any foreign object are kept and reported, exit 3). Review m10: rollback deletes **all** `assets_3d` and `product_images` rows of a removed product, including ones a vendor added later, and those objects stay orphaned.
- Kill switch without deleting: `deactivate --batch <id> ...` / `reactivate`.

## Temporary files

All temporary tsconfigs, vitest configs and exploration scripts are removed (`apps/worker/tmp/` is empty). Work and evidence outside the repo: `~/catalog-scratch/cv2-05b-3/` (real-data scratch set and render sheets) and `/private/tmp/cv2-05b-2-<id>/` (runner evidence of each DB-check run).

## Real generate (2026-10-28, runbook step E1, `/Users/ulasctmac/projects/keyif-catalog-v2` at `b0ec2c5`)

Scope of this run: the real-data `generate` and the embedding, nothing else. No database, no bucket, no network, no migrate/upload/apply/cleanup, no `prisma generate`, no dev server or tmux pane touched, **not committed**. Run by a Claude agent on the owner's request.

**Inputs.** `verify --scratch ~/catalog-scratch/cv2-05b-3` passed again (manifests `2d1b38d1...`, registry `caa0e1c0...`, report `7c15cbcd...`, 267 selected). The existing stage was reused (`out/stage.json` sha256 `46d1acbb0298db5dc0ec3466ea2ddcc158befeb08a2553a0152d10d7dab718e1`, 3 derived files in `out/derived/`); `stage` was not rerun (it would be `stage_exists`, and no stage source file changed after it was written). `generate` re-opened the bundle and `recheckStage` passed (height maps, mobile facts, image formats reproduce).

**Command.** `cd apps/worker && node --import tsx src/catalog-import/cli.ts generate --scratch ~/catalog-scratch/cv2-05b-3 --repo /Users/ulasctmac/projects/keyif-catalog-v2` (no env file needed, the mode never opens a connection). Output: `{"ok":true,...,"bytes":1093575,"heightMapBytes":738911,"sha256":"58d60b63...","heightMapsSha256":"f003abe6...","pinned":true,"records":267}`.

| file | bytes | cap | sha256 |
| --- | --- | --- | --- |
| `packages/catalog-manifest/data/seed-v2-metadata.json` | 1 093 575 | 1.5 MB | `58d60b63228595d8f7bfbf474855d5e8c29f02660d2a5ff7a9fd38bb8a210aab` |
| `packages/catalog-manifest/data/seed-v2-heightmaps.json` | 738 911 | 1.5 MB | `f003abe628cf4154bd06dc09898469cc6db6acd17fe2fe6d850a65e67e69d875` |

Both sizes are exactly the in-memory sizes predicted in review fix m9. 267 records. `derivedFrom.manifestPartSha256` = `6e0d79d8fc8ff35ce80d28e33c9cda9262bf1c119d5ff3e2577e7a6ea6bfdb71`.

**Pins** (`packages/catalog-manifest/src/seed-import.ts`, diff is exactly these two lines, `null` before):

```
seedMetadataSha256: '58d60b63228595d8f7bfbf474855d5e8c29f02660d2a5ff7a9fd38bb8a210aab',
seedHeightMapsSha256: 'f003abe628cf4154bd06dc09898469cc6db6acd17fe2fe6d850a65e67e69d875',
```

**Embedding and build.** `pnpm --filter @keyif/catalog-manifest seed-data` updated `src/seed-data.ts` (+4/-2 lines; `seed-data:check` passes afterwards). `pnpm --filter @keyif/catalog-manifest build` succeeded. Nothing running imports the package dist (checked earlier in this document), so no restart was needed.

**Checks.**

| check | result |
| --- | --- |
| `pnpm --filter @keyif/catalog-manifest test` (before and after the build) | 7 files, 254 tests passed, 0 skipped; with `dist` present the three dist tests ran: "dist/index.* contain none of the embedded constants and stay under their cap", "no module reachable from dist/index.* carries embedded data (graph level)", "the seed-import entry carries the data and stays under its cap"; also "the committed files, when present, equal the embedded bytes and their pins" and "seed-data.ts equals data/* byte for byte" |
| `pnpm --filter @keyif/worker test` | 23 files, 289 tests passed |
| `pnpm typecheck` (`pnpm -r typecheck`, all packages incl. catalog-manifest, worker, api, web, mobile) | passed, no errors |
| determinism | a second `generate` against a scratch copy of the repo root (original `seed-import.ts` with the `null` pins, empty `data/`, because `generate` refuses to overwrite with `generate_exists`) gave byte-identical `seed-v2-metadata.json`, `seed-v2-heightmaps.json` and an identical pinned `seed-import.ts` (`cmp` clean, same sha256 values and byte counts) |
| privacy scan of the committed files | `private_name`: 0, `/Users/`: 0, `/home/`: 0 (both files). `http` strings in the metadata are the licence/attribution block (CC licence URLs, ABO/Open Images source pages and image URLs, SAM 3D repo/fal.ai terms); no server or R2 URL |

**Dist caps hold.** The cap rule is `400 000 + 2 x (metadata + height-map bytes) + 50 000` = 400 000 + 3 664 972 + 50 000 = **4 114 972 B** for `dist/seed-import.js` and `.cjs`. Actual sizes: `seed-import.js` 1 968 794 B, `seed-import.cjs` 2 016 171 B (both under the cap and containing the embedded markers). `dist/index.js` (81 997 B) and `dist/index.cjs` (136 575 B) stay under their 400 000 B cap and carry no embedded data, and nothing reachable from them does.

**Changed files (uncommitted).** `packages/catalog-manifest/data/seed-v2-metadata.json` (new), `packages/catalog-manifest/data/seed-v2-heightmaps.json` (new), `packages/catalog-manifest/src/seed-import.ts` (2 pin lines), `packages/catalog-manifest/src/seed-data.ts` (embedded constants); `dist/` rebuilt (ignored by git). `docs/tasks/catalog/CV2-03-assets-handoff.md` and `docs/tasks/catalog/assets/` untouched.

**Next (not run here).** Review of the two data files and the pin diff, then the commit, then runbook `plan` / `upload` / `apply` / `report` as listed in section E.

## Local operation 2026-10-28 (runbook C to F, `keyif_catalog` and bucket `keyif-catalog`, HEAD `21c4318`)

Run by a Claude agent on the owner's instruction (delete the 267 ad-hoc demo products and the two demo designs, re-import with the real importer, rebuild the designs). Only `keyif_catalog` and the local `keyif-catalog` bucket were written; no R2, no live system, no other database, no tmux pane, the API watch process on 3100 was not touched or restarted, no `prisma generate`, nothing committed. Backup taken beforehand: `~/catalog-scratch/backups/keyif_catalog-pre-05b3-20261028T1029.dump`. Target check: `current_database()` = `keyif_catalog`, port 5432; `ASSET_PUBLIC_URL=http://ulass-macbook-pro.local:9000/keyif-catalog`, `GIT_SHA=21c4318`.

### 1. Migration

`prisma migrate status`: 32 migrations, exactly one pending, `20261028090000_catalog_import_provenance`. `prisma migrate deploy`: "All migrations have been successfully applied." (only that migration).

### 2. Database cleanup (`apps/worker/scripts/cleanup-demo-data.sql`)

Ids saved to `~/catalog-scratch/cv2-05b-3/demo-product-ids.txt` first (`wc -l` = 267). The script ran through the documented `docker exec -i ... -v ON_ERROR_STOP=1 -v expect_db=keyif_catalog -v ids=...` path and printed exactly:

```
cleanup committed: 267 products, 1267 events, 9 designs, 9 rooms, 2 vendors, 2 users
```

### 3. Bucket cleanup (`cleanup-demo-objects`, profile `local-catalog`)

- dry run: `{"target":{"bucket":"keyif-catalog"},"dryRun":true,"ids":267,"objects":1065,"deleted":0}` (inside the 900..1200 window, tool aborts on any key that is not `products/<id>/(assets|images)/<file>`; none did)
- real run with `--yes --expect-objects 1065`: `{"target":{"bucket":"keyif-catalog"},"dryRun":false,"ids":267,"objects":1065,"deleted":1065}`

Legacy `products/<slug>/` keys were never matched (the helper only lists `products/<id>/` prefixes).

### 4. Import (bundle path, profile `local-catalog`)

- `plan`: target `{"database":"keyif_catalog","schema":"public","port":5432,"bucket":"keyif-catalog"}`; `{"counts":{"CREATE":267,"NOOP":0,"CONFLICT":0,"BLOCK":0},"planSha256":"a710030f3156dc811498f64798657bcecc2c71ab4c53226326b0c9e419de8b6a","uploadPlanSha256":"8381f04777faadcdd2c4109ba2db5d1881f7ce0956a34eae61ef05d2adadd818","objects":1068,"bytes":711783057,"issues":[]}`
- `upload --yes --upload-plan-sha256 8381f047...`: `{"objects":1068,"bytes":711783057,"uploaded":1068,"equal":0}` (8 s)
- `apply --yes --plan-sha256 a710030f...`: `{"batchId":"f3c21fa7-5227-4c90-b1bc-f9c6d609389c","counts":{"CREATE":267,"NOOP":0,"CONFLICT":0,"BLOCK":0}}`
- `report --sample 20`: `{"ok":true,"target":{"database":"keyif_catalog","bucket":"keyif-catalog"},"planned":267,"products":{"present":267,"active":267,"bySource":{"abo":212,"renoda-fixture":27,"renoda-sam3d":28}},"urlsOk":267,"vendorsBound":2,"objects":{"checked":1068,"equal":1068,"missing":0,"different":0},"publicSample":{"requested":20,"ok":20,"failed":0},"problems":[]}`
- Row counts afterwards: 312 products (45 legacy + 267), 2 importer vendors, 267 `catalog_source_products`, 534 `product_images`, 267 `assets_3d` for the imported products.

Raw outputs: `~/catalog-scratch/cv2-05b-3/{plan,upload,apply,report}-output.json`.

### 5. Smoke check (API 3100, assets fetched through localhost:9000)

- `GET /api/v1/products/batch?ids=...` for all 267 new ids (5 requests of at most 50): 267 products returned; every `asset.glbUrl` and `asset.mobileGlbUrl` starts with `http://ulass-macbook-pro.local:9000/keyif-catalog/products/<that product id>/` (0 outside); every product has a mobile URL.
- HEAD on all 534 GLB and mobile GLB URLs (rewritten to localhost:9000): 534 x 200, 0 other.
- Derived mobile GLBs, content sha256 (first 12) equal to the values in "Owner decisions applied" 1: `toilet-close-coupled` (`e5c38260-953c-532e-a8be-a0a97f54a4ec`) `e3a7569f9ce8`, `coffee-machine-espresso` (`05ae9214-de35-5dc2-b2b3-b92706a2bd1d`) `8a49099ddc5d`, `basin-pedestal` (`6daf1b4a-0ea2-56c3-8f7e-3459f4efe07e`) `d5febeddf334`; each `.mobile.glb` returns 200.

### 6. Demo designs rebuilt (as `demo@renoda.local`, server validator decides)

`scratchpad/seed-local/products.json` was regenerated from the new rows (267 entries, same fields; previous file kept as `products.old-20261027.json`). Compared with the old file by name, leaf, top, anchor type, carries, allowed anchors and all dimensions: identical except for the ids. `design.cjs` ottoman entry changed to x=1.55, z=5.25 (owner's saved v3), nothing else.

`showcase.cjs` (deletes all designs of the demo user, creates "Renoda Vitrin"): round 0, 266 items laid out, 3 blocked (`ANCHOR_SURFACE`, surface items the validator does not accept on their host: two `kutu-sepet` and one `ocak`), those dropped, round 1 blocked 0.

```
{"roomId":"01a1816d-4e61-71fd-b208-bca198241609","designId":"01a1816d-4e6d-773b-a1ab-471f66c52b96","items":263,"distinctProducts":263,"of":267,"version":2}
```

Not in the Vitrin (4 of 267):

| product | leaf | why |
| --- | --- | --- |
| Classic Stoneware 3-Piece Labeled Canister Set, White with Blue Lid | kutu-sepet | ANCHOR_SURFACE blocked (dropped) |
| Foldable Storage Cubes (6 Pack), Navy | kutu-sepet | ANCHOR_SURFACE blocked (dropped) |
| Hob Ceramic 77 | ocak | ANCHOR_SURFACE blocked (dropped) |
| Tufted Outdoor Square Seat Patio Cushion, Pack of 2, Black Floral | kirlent | never laid out (the script found no free carrying host big enough; 266 of 267 in round 0) |

`design.cjs` ("Renoda Örnek Daire"): no validator issues printed (no WARN, no BLOCK), saved.

```
{"roomId":"01a1816d-63ef-73fe-85f4-5dc06886e5cb","designId":"01a1816d-63f9-7079-a49f-d4e40cf65169","items":38,"version":2,"total":322500}
```

Database check: `demo@renoda.local` owns exactly these two designs (Vitrin 263 items, version 2; Örnek Daire 38 items, version 2); the ottoman is stored at `{"x":1.55,"y":0,"z":5.25}`. Script outputs are in `scratchpad/seed-local/showcase-out.txt` and `design-out.txt`. Both scripts also created their rooms ("Renoda Vitrin", "Renoda Örnek Daire"); the earlier rooms were removed by the cleanup.

Not done / unchanged: no commit, no repo source file modified (only this section appended), `CV2-03-assets-handoff.md` and `docs/tasks/catalog/assets/` untouched, the editor smoke and phone check listed in section E were not part of this run.


## Addendum 2026-10-28 (CV2-14 14a): pins re-issued

The defaults file, the seed metadata and the height maps were re-pinned by CV2-14 14a (fixture types, beds to `yatak`, bed prices). The shas quoted above are the history of the first generate and are NOT the current ones. Current: defaults `e0b074d6e5a1bd67bb0522a773cb920f0c657c086ba4a2bdd26a118dc3ba591c`, seed metadata `4dc646674581ecf313979e37b4e1946874c119bcbed7a99d6b633f74a8b186c5`, height maps `5018b53205e1d85fc4b51a17755933c73f49cc13f23d79ce81a9c03d08a19493`. Unchanged: `uploadPlanSha256` `8381f047...`, key digest `200bd882...`, report `7c15cbcd...`. See `CV2-14-validation.md` "CV2-14a validation".
