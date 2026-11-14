# M9-1g: swap the runtime-downloaded detector to the final 65-class model

Status 2026-11-10: code and tests done locally, nothing published. Dev/test builds only; the product gating (M8-09, G3, G4, the
`ROOM_DETECTOR` account flag, the DETECTOR consent, `licenceStatus = INTERNAL_TEST_ONLY`) is unchanged.

## 1. What changes

| | Old | New |
|---|---|---|
| Version (registry key) | `m9-yolox-s-e150` | `yolox-final-2026-11-all60-full-pretrained-v1` (45 chars, matches `^[a-z0-9][a-z0-9.-]{0,63}$`) |
| Run / epoch | `yolox-second-2026-10-all-full`, 150 | `yolox-final-2026-11-all60-full-pretrained-v1`, 150 |
| Public-val mAP50 | 0.321 | 0.451 |
| Classes | 61 | 65 (0-60 as before, 61 `wall_sconce`, 62 `linear_light`, 63 `troffer_light`, 64 `ceiling_light`) |
| I/O | BGR 0-255 640x640, letterbox bottom-right pad 114; `boxes [1,8400,4]` cx,cy,w,h; `scores [1,8400,C]` | unchanged (C = 65) |
| Compute units | `all` (Neural Engine allowed) | **`cpuAndGPU`**: the Neural Engine fails parity (IoU p1 0.862) |

Artifact (verified 2026-11-10 by re-computing the digest): `~/m9-match-data/models/yolox-final-2026-11-all60-full-pretrained-v1/`
with `RenodaDetector.mlpackage` (package digest `522889454d2ee5eb879a57097f2b9a7102855424d21af14bf633f075623cea1e`),
`labels.json` (file sha256 `bc18f8eb...c5e92bb`), `parity.json`.

## 2. How the model is distributed today (unchanged pipeline)

No precompiled `.mlmodelc` is shipped; the phone compiles on the device.

1. `ml/detector-train/tools/make_model_bundle.py` packs the `.mlpackage` into an Apple Archive `<version>.aar` (deterministic; no
   owners, modes, times, xattrs) and writes the sidecar `model.json` (`version`, `archiveSha256`, `bytes`, `classOrderSha256`,
   `labels`, `runId`, `trainingExport`, `epoch`, `contract`). Labels, class-order digest, run id and epoch are read from the
   package's own metadata and must agree with `labels.json` / `parity.json`.
2. `apps/api/src/scripts/detector-register.ts` uploads `models/detector/<version>.aar` to the private bucket (`If-None-Match: *`,
   read-back check) and inserts a `detector_models` row (`version`, `sha256`, `bytes`, `storage_key`, `class_order_sha256`,
   `labels_count`, `run_id`, `training_export`, `licence_status`, `active`). At most one row is active (partial unique index).
   Live: only through `infra/detector-register.sh` (api image, `--expect-database keyif`), after a backup, with the owner's go.
3. `GET /api/v1/capture/detector-model` (flag + capture entitlement + DETECTOR consent) returns the active row with a 300 s
   presigned link. `apps/mobile/src/capture/detectorModel.ts` passes it to the native `ensureDetectorModel`.
4. `DetectorModelStore.swift`: download, size and sha256 check, bounded Apple Archive unpack, `MLModel.compileModel`, contract and
   class-order check (`class_order_sha256` in the model metadata must equal the pin), pin file `model.json`, publish under
   `<sha256>/`, pre-warm. `RoomDetector.start()` loads the newest cached model whose pin matches the JS-pinned version.
   `DetectorReleaseGuard.sh` keeps weights out of Release app bundles (a downloaded model is not a bundle resource, so it is unaffected;
   its synthetic tests are re-run unchanged).

## 3. Registry entry for the new model

Produced by `make_model_bundle.py ... --compute-units cpuAndGPU` (verified here, output in the session scratchpad):

| Field | Value |
|---|---|
| version | `yolox-final-2026-11-all60-full-pretrained-v1` |
| archive sha256 | `abaa786cce3f905bab7b25762ec0b748bfa5d09c416babd12367e4d068c1d0c1` (second run gives the same bytes) |
| bytes | 16,757,027 (limit 64 MB) |
| classOrderSha256 | `e04eded2f85a1eefefb616916ce4587a8a5492d6ec030214898a1e72faf42b9e` (sha256 of the compact JSON of the 65 labels; jest pins it) |
| labelsCount | 65 |
| runId / trainingExport | `yolox-final-2026-11-all60-full-pretrained-v1` (both) |
| epoch | 150 |
| computeUnits | `cpuAndGPU` |
| licenceStatus | `INTERNAL_TEST_ONLY` (unchanged; it is the DB default) |

## 4. computeUnits plumbing (additive, optional, absent = today's behaviour)

Why a registry column: the sidecar `contract` is never stored, and the verified `.mlpackage` must not be re-exported to add metadata
(its digest is the accepted artifact). So one nullable column is unavoidable.

| Hop | Change |
|---|---|
| `make_model_bundle.py` | optional `--compute-units {all,cpuAndGPU,cpuOnly,cpuAndNeuralEngine}`; written to the sidecar only when given |
| `detector-register.ts` | sidecar `computeUnits` (zod enum), printed in the plan, stored; **immutable with the version** (a registered row with other units is refused like another archive) |
| Migration `20261110200000_detector_models_compute_units` | `compute_units TEXT NULL` + CHECK in the four names; existing rows keep NULL |
| API | `DetectorModelResponse.computeUnits?` (OpenAPI + `schema.d.ts` regenerated); the service emits the key only when the row has it |
| Mobile JS | `detectorModel.ts` forwards it with a conditional spread; `DetectorComputeUnits` type in `detectorState.ts` |
| Swift request | `DetectorModelRequest.computeUnits`: optional; an unknown or mistyped value is `INVALID_REQUEST` (fails closed, never a silent `.all`); part of the model identity |
| Pin file + cache | written to the cache entry's `model.json`; `DetectorCachedModel.computeUnits`; a cached copy pinned with other units is rebuilt (downloaded again), so a phone that cached the model earlier cannot stay on the old setting; an unknown value in a pin makes the entry unusable |
| Pre-warm | `verify` on the final path loads with the model's units (the contract check before publishing stays `.cpuOnly`) |
| `RoomDetector.start()` | `detectorEffectiveComputeUnits(model:mode:)`: the model's registry value wins in **every** build (Release too, so a model that fails parity on the ANE never runs there); otherwise today's rule (DEBUG `gpu` switch = `cpuAndGPU`, else `all`). `modelInfo` now reports the effective `computeUnits` and `computeUnitsSource` (`model` or `mode`), so the thermal measurement can be trusted |

Old model: its row keeps NULL, so it runs exactly as before.

## 5. Publish and rollout order (owner runs it; nothing here was executed)

**Server guard for old builds (code review BLOCK).** New builds send the capability marker `caps=computeUnits` (query parameter of
`GET /api/v1/capture/detector-model`, typed in OpenAPI; a comma-separated token list). When the active row has `compute_units` and the
marker is absent, the endpoint answers 404 `DETECTOR_NONE` (after the account and consent gates, so their codes are unchanged). A row
without `compute_units` (the old model) is served to every build. What an old build does on `DETECTOR_NONE`: `fetchAnswer` maps it
to `'disabled'`, `prepare` calls `disable()` and `clearDetectorModel()`: the cache is deleted, readiness is `off`, and a capture runs
without the detector, exactly the existing "no model" path (an old build therefore stops detecting once the new model is active,
instead of running it on the Neural Engine). Install the new build on the test phones before or right after activating. The class-map
flip (section 7) ships in the same build. e2e: row with units + no marker -> 404, with marker -> 200, NULL row + no marker -> 200.

0. Backup, then migrate the dev DB: `cd apps/api && pnpm exec prisma migrate deploy` (restart the dev API afterwards; it needs the new column).
1. Bundle (deterministic): `python3 ml/detector-train/tools/make_model_bundle.py ~/m9-match-data/models/yolox-final-2026-11-all60-full-pretrained-v1/RenodaDetector.mlpackage --version yolox-final-2026-11-all60-full-pretrained-v1 --training-export yolox-final-2026-11-all60-full-pretrained-v1 --compute-units cpuAndGPU --out-dir ~/m9-match-data/models/yolox-final-2026-11-all60-full-pretrained-v1-bundle`
2. Dry run (default; prints database, bucket, active model, object state, plan; writes nothing; refuses non-local endpoints/DBs with `--local-only`):
   `cd apps/api && pnpm exec tsx --env-file=.env src/scripts/detector-register.ts ~/m9-match-data/models/yolox-final-2026-11-all60-full-pretrained-v1-bundle/yolox-final-2026-11-all60-full-pretrained-v1.aar ~/m9-match-data/models/yolox-final-2026-11-all60-full-pretrained-v1-bundle/model.json --activate --local-only --expect-database keyif_m9`
3. Real: the same command plus `--yes`. It uploads to `keyif-m9-private`, reads back, inserts the row and activates it (the old one is deactivated in the same transaction).
4. Check: `GET /api/v1/capture/detector-model` returns the new version, `classOrderSha256` `e04eded2...`, `computeUnits: "cpuAndGPU"`.

`--local-only` is opt-in (the same CLI is the live path); it accepts loopback and this machine's own hostname only.

## 6. Rollback

- Model: `detector-register ... --activate-version m9-yolox-s-e150 --local-only --expect-database keyif_m9 [--yes]`. It needs no archive: it
  checks that the stored object still has the row's size and sha256, then switches the active row (NULL units, so `all` again). Live:
  `infra/detector-register.sh --activate-version <version> --yes`. `--deactivate <version>` is the kill switch (DETECTOR_NONE).
- Phones swap on the next sync (a cache entry with other units or a other sha256 is rebuilt).
- **Rollback caveat:** the model alone does not undo the class map. With the old 61-class model, `ceiling_fan` and `freezer` fire
  falsely again (troffers, a chandelier, cabinets) because they are mapped now. Rolling back the model needs the app build with the
  old `detectorClasses.ts` (both classes `null`), or accept the false marks while testing.

## 7. Class map (`apps/mobile/src/capture/detectorClasses.ts`)

`ceiling_fan` -> `climate.ceiling_fan` (CEILING, catalogue `tavan-vantilatoru`, M8-20) and `freezer` -> `appliances.freezer` (FLOOR,
`buzdolabi`, M8-20) replace `null`. No class is `null` any more. Checked against the M9-1e list: both keys are pickable and
registered; neither is label-only, SURFACE-first or in the surface lane; `DetectorC4.keys` has neither (so C4 does not apply);
`DETECTOR_KEY_LIMITS` gets `climate.ceiling_fan: 3` and `appliances.freezer: 2` (the old caps for the 61-class model are restored); replay tables have no entry for either class; native resolves by name, so no Swift change.
Jest asserts both mappings, that no class is null, that all 65 labels of the model resolve by name in the model's own order, that
indices 61-64 are the era-6 classes, and the class-order digest.
Both classes keep the raised threshold **0.85** (`DETECTOR_THRESHOLDS`) until the first scans with the 65-class model. Owner 2026-11-14: keep 0.85 (re-check after the next scans).
**Owner question:** keep 0.85 for `ceiling_fan` and `freezer` after those scans, or drop to the default 0.7 (the new model has its own
`troffer_light`/`ceiling_light`)? Jest pins the thresholds and caps.

## 8. Thermal note

`cpuAndGPU` may run hotter than the Neural Engine. On the first scans read `stats.inference` (per-frame ms p95), the thermal state
seconds already in the scan JSON (`thermalSeconds`), and `modelInfo.computeUnits`/`computeUnitsSource`. Frames are already skipped
for the depth shadow when the phone is `serious` or `critical`. If inference p95 or heat is unacceptable, the lever is the registry
(`cpuOnly` is slower; a re-exported model that passes parity on the ANE would drop the field).

## 9. Attribution and licence record

The credits screen (`apps/mobile/src/app/credits.tsx`) now lists, **to everyone** (owner review), **YOLOX** (Megvii Technology; code and COCO-pretrained starting weights, Apache-2.0,
`https://github.com/Megvii-BaseDetection/YOLOX/blob/main/LICENSE`) and **COCO 2017 annotations** (COCO Consortium, CC BY 4.0).
Data: `src/capture/detectorCredits.ts`; strings `credits.detector*` in en and tr. The registry's `licence_status` stays
`INTERNAL_TEST_ONLY`.
Provenance (from DETECTOR-FOLDS-02-licence.md): `yolox_s.pth` from the YOLOX release `0.1.1rc0`, sha256 `f55ded71...13a30`; YOLOX code
Apache-2.0, no separate weight licence stated; COCO annotations CC BY 4.0; **COCO images are Flickr content under per-image licences**
and there is no authoritative statement on models trained on COCO. Residual risk: low to moderate. Because the model stays
`INTERNAL_TEST_ONLY`, this does not gate the swap.
The repo had no third-party notice file, so `THIRD_PARTY_NOTICES.md` (root) is new and records YOLOX Apache-2.0 and COCO CC BY 4.0.
**Before `CLEARED`:** the COCO image rights (Flickr per-image licences) must be settled; this is not covered by the annotation licence.

## 10. Tests

API unit (`detector-register.spec.ts`), API e2e (`detector-model.e2e.ts` against `keyif_m9_e2e` only; migration applied there with
`run-e2e-m9.cjs --migrate`), `make_model_bundle` pytest, host Swift (`run-host-tests.sh`, plus the real-bundle test with `--bundle`
pointing at the new bundle: unpack + compile + contract + units pin/rebuild), mobile jest (`detectorModel`, `detectorClasses`,
`credits`, whole suite), `DetectorReleaseGuardTests.py`, `tsc` (api, mobile, api-client), eslint on touched files. Results are in the
hand-off report of this task.
