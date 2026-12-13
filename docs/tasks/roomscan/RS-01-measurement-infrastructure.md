# RS-01 — Room-scan 3D: measurement infrastructure (PR-1, no production behaviour change)

ClickUp: z8tj1j2x6y (architecture decision), research z8tj1j2wv5. Date: 2026-11-22. Branch `feature/roomscan-measure` from `origin/main` 4a7592a7.

## Decisions this implements (founder, 2026-11-22)

- Target chain: catalogue retrieval → multi-view generation → metric alignment with the ARKit pose/box → automatic QA → parametric/template fallback.
  The production path does not change until the new chain passes the pre-registered primary comparison (≥ 15/20 objects).
- Similarity for "is this the catalogue product?": image-embedding similarity + dimension agreement + category/colour. Above the threshold the
  match is accepted, below it the user is asked. Weights and threshold are calibrated on the 20-object evaluation; the false-match rate is reported.
- Evaluation: 20 objects, pre-registered primary comparison, separate frame roles (condition / selection / evaluation), two alignment modes
  (metric and shape), ≥ 8-object catalogue subset.
- Depth capture (sceneDepth float16 + confidence) behind a default-OFF flag; the "never the camera sample" principle may change, with
  privacy/consent/purge integration designed and CLO review before production. **Not in this PR** (see "Depth capture" below).

## H1–H4: what the code does today (evidence)

Code read: `origin/main` 4a7592a7 (app) and the local, unpushed `feature/m9-1a-detector` 1c638997 (`tools/m9-match/m9_match/gen/`, the only
fal client). Paths below without a prefix are in `tools/m9-match/m9_match/gen/`.

| # | Hypothesis | Verdict | Evidence |
|---|---|---|---|
| H1 | SAM 3D gets one image per object | **Confirmed** | One call per object (`fullplan.py:103`); payload has a single `image_url` with one `mask_urls` entry or one `box_prompts` entry (`runner.py:59-63`); the ledger whitelist refuses anything else (`ledger.py:48-60`). View = max of score·sharpness·visibility (`fullplan.py:47-50`). The other GEN views only feed the texture bake (`mvrun.py`). |
| H2 | Input quality (mask, size, occlusion) | **Confirmed (partly mitigated)** | Crop = `objectRectInCrop` + 3 %; Real-ESRGAN only when the short side < 768 px; SAM 2.1-small mask from box + centre point, sent when coverage is 5–95 %, else the box prompt (`enhance.py:194-242`, `runner.py:31-56`). No occlusion handling in the SAM input. `pointmap_url` (depth) is never sent although fal accepts it. |
| H3 | Intrinsics not updated after crop/resize | **Refuted** | Producer: `roomGenCameraModel` (`RoomCropGen.swift:76-104`) shifts cx/cy by the region offset, scales fx/fy by the per-axis resize (`sx`, `sy`, even-rounded target), applies the plane/resolution ratio and the quarter turn; the host test round-trips box corners to < 0.05 px for 4 orientations × 2 plane sizes (`tests/run-host-tests.sh crop`: PASS, run 2026-11-22). Consumer: column-major read, crop intrinsics, `u = cx + fx·x/−z, v = cy − fy·y/−z` (`multiview.py:69-129`). New server-side guard: DQ-07 in this PR. |
| H4 | Mesh not aligned metrically to the box | **Partial** | `fit.py` ignores `boxToWorld`/`boxSize` and uses the saved document box; yaw from the 45° bin centre (+22.5° quantisation) then a 90° snap; uniform scale = min ratio, then the editor stretches every axis to the box (`fit: BOX`, `capturedProxyModel.ts:110-127`). "13/16 outside 15 %" measures how far SAM 3D's proportions miss the box, not a scale bug. |

Bugs found (all on the unpushed M9 branch, so **not fixed here**; follow-up for that branch):
1. DETECTOR objects: `azimuthDeg` is measured against the phone's provisional box (yaw faces the camera) while the saved box has yaw 0 or the wall
   normal → the generated model is turned in the wrong frame. Fix: recompute the azimuth from `frame·cameraToWorld` against the saved pose.
2. `phi_deg(bin)` uses the bin centre, losing up to 22.5° before the snap (`fit.py:239`). Fix: use `azimuthDeg`.
3. `azimuth_bin8(m)` without fallback gives bin 0 when `azimuthDeg` is missing (`fullplan.py:95`).
4. `ensure_input_v2` prefers a stale `input.jpg` (possibly a v1 MATCH crop) over the plan's GEN crop (`runner.py:120-121`).

No clear bug was found in `origin/main` for H1–H4 (editor placement and the phone camera model are correct), so this PR fixes nothing; it adds
the guard that would catch an H3 regression on real uploads.

Also: MATCH metadata carries no pose or intrinsics (`RoomCropSelection.swift:176`), so in real captures only GEN (or internal) frames can be
evaluation frames; a borrowed runner-up GEN view repeats its own quadrant (no borrow flag in the metadata).

## What this PR adds

1. `apps/api/src/capture/gen-meta-observe.ts` — DQ-01…DQ-10 of the research report for GEN metadata, **observation mode only**:
   `ObjectCropsService.setManifest` runs it after its writes for manifests that contain GEN crops, reads the stored JPEG sizes (one extra
   `findMany` on the room's GEN rows) and logs `object_crops.gen_meta_observed` with counts per rule and the DQ-07 IoU min/median. No ids, no
   values, never throws (failures log `object_crops.gen_meta_observe_failed`), never rejects, response unchanged. DQ-07 re-projects the box
   through the metadata's own pose and crop intrinsics onto `objectRectInCrop` (H3 guard; threshold 0.9 provisional — consistent metadata
   gives ≥ 0.98, a missing offset or resize scale 0.36–0.77 in the tests). DQ-03b: intrinsics width/height = stored JPEG size. DQ-03 does
   not bound cx/cy (the principal point lies outside the crop for off-centre objects). Manifest entries without a stored row are counted as
   `unstored` and not checked. Synthetic check: the benchmark's 32 GEN-like frames (with 1 cm / 0.5° pose noise) are all clean, IoU
   min 0.90 / median 0.96.
2. `apps/worker/src/roomscan/eval-manifest.ts` — the 20-object evaluation manifest (zod): per-frame `role` (condition/selection/evaluation),
   `posed`, source (GEN/MATCH/INTERNAL/SYNTHETIC), tape-measured size, catalogue truth; checks (≥ 20 objects, ≥ 8 catalogue objects, one role per
   frame, evaluation frames posed and never MATCH, at least one condition and one evaluation frame); `leaveOneOutFolds`; `preregistrationHash`
   (sha256 of the canonical pre-registration, cited by every result).
3. `apps/worker/src/roomscan/geometry-metrics.ts` — the metrics hook for the two alignment modes: `evaluateAlignment(pred, gt, 'metric' | 'shape')`
   (Chamfer, accuracy/completeness, F-score @ 2/5 cm; shape = gravity-aligned similarity: RMS-radius scale, centroid, yaw ICP), and
   `dimensionError` in the object frame against the tape size.
4. `apps/worker/src/roomscan/similarity.ts` — the three-part score as a pure library (embeddings injected, no model download): appearance
   (best-photo cosine mapped with the matcher's SigLIP 2 range), dimension agreement at scale 1 (`sizeEval` raw), category compatibility,
   colour (ΔE2000); `rankCandidates`, `decideMatch` (accept ≥ threshold and with visual evidence, else ask with the top 5), `retrievalMetrics` (top-1/top-5, false-match
   rate over accepted, out-of-catalogue accept rate) and `calibrateThreshold`. Weights/threshold provisional. Nothing in production calls it yet;
   the existing matcher (`room-match/core/score.ts`) is unchanged.

## Privacy

No new data is collected or stored. The observation log carries counts only. The evaluation manifest and metrics are offline tooling.

## Depth capture (sceneDepth) — follow-up, not in this PR

Not wired here because it cannot be made safe inside a measurement PR:
- `RoomCropGuardTests.py` pins the files that may name `sceneDepth` and asserts depth never reaches disk (the written privacy principle).
- Uploads are JPEG-only (`inspectJpeg`), the GEN-consent purge filters `/gen-\d+\.jpg$`, the retention sweep is row-driven: a depth sidecar
  would survive a GEN-consent withdrawal unless a row kind, a migration and a purge filter are added.
- The ARKit side cannot be host-tested.

Design for the follow-up (default OFF, internal test accounts first, CLO review before production): new `CropKind` `GEN_DEPTH` (row per GEN
index, key `u/<user>/rooms/<room>/crops/<obj>/gen-depth-<i>.bin`, float16 depth + uint8 confidence, 256×192, ≈144 KiB), validated by a small
binary header check instead of `inspectJpeg`; gated by a new user feature flag and the OBJECT_PHOTOS_GEN consent (or a new DEPTH consent if the
CLO asks); purge: included in the GEN filter (`GEN_CROP_KEY` widened), `withdrawnConsent('OBJECT_PHOTOS_GEN')` sweep, room/account delete and
`GeneratedModelsPurge` unchanged; retention 30 days like the crops; guard tests updated to allow exactly one encoder file that copies the
depth for GEN frames only; privacy notice and KVKK text updated by the CLO. Measured value first: the synthetic benchmark (Company OS
`docs/ROOMSCAN_BENCH.md`) compares depth fusion and SAM 3D `pointmap_url` against image-only methods.

## Checks

- `apps/api`: `vitest run src/capture/gen-meta-observe.spec.ts src/capture/object-crops.service.spec.ts` (55 passed).
- Independent code review (2026-11-22): 6 findings (DQ-03 false positives off-centre, blind auto-accept, strict pre-registration hash,
  unstored entries, DQ-06 rounding at quadrant edges, catch block robustness), all fixed with tests.
- `apps/worker`: `vitest run src/roomscan` (15 passed); `tsc --noEmit` clean for api and worker; eslint clean on the changed files.
- Mobile host test `crop` (H3 evidence): PASS.
