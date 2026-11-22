# RS-03 — Room-scan 3D: SAM 3D integration fixes, ask-only catalogue matching, hull + LiDAR fallback (PR-2)

ClickUp: z8tj1j2x6y. Date: 2026-11-23. Founder approval: 2026-11-23, after the synthetic benchmark (Company OS `docs/ROOMSCAN_BENCH.md`,
commits b817581 and ca4dbcf). Branch `feature/roomscan-chain`, based on PR-1 `feature/roomscan-measure` (#187, still a draft and not merged).
(RS-02 is the depth-capture follow-up, #186.)

## Where the code goes

The only fal client and the only SAM 3D placement code are in `tools/m9-match/m9_match/gen/`. That code lives on the local, unpushed
`feature/m9-1a-detector` branch (worktree `renoda-m9`, head 1c638997). Nothing in `main` or in PR-1 calls `fal-ai/sam-3/3d-objects`.

This PR therefore puts the chain in `apps/worker/src/roomscan/` as pure TypeScript:
- The generator is injected: the fal client on the M9 side, and a recording of the bench's fal outputs in the tests.
- Masks, depth and poses are injected the same way.
- CI downloads no model and makes no network call.

The M9 tool then calls this chain, or ports it. The M9 work that has to follow is listed under "Porting to the M9 branch".

## 1. SAM 3D integration (`gen-align.ts`, `gen-chain.ts`, `gen-config.ts`)

### View choice and number of calls

- **Ranking.** GEN views are ranked by score × sharpness × visibility, as `fullplan.py:47-50` already does. A missing score counts as 1 and a missing sharpness or visibility as 0, exactly as in `fullplan.py`. (The review suggested treating them as 1; that was declined, because the M9 tool's `skip_reason` skips such an object as well.) Only `kind: 'GEN'` crops are eligible. This fixes M9 bug 4: a stale MATCH `input.jpg` can no longer become the input.
- **Number of calls.** The best N views are sent to the generator.
- **Where "best of 4" comes from.** The bench's 2.9 cm is *not* "pick the best view and send it". Sending the best view is what the M9 tool already does, and with the corrected yaw it gives 3.1 cm. The 2.9 cm comes from calling SAM 3D on **all 4** GEN views and keeping the result with the lowest residual to the measured points (`rsb.py stage_sam3d_place`). That costs 4 calls, $0.08 per object instead of $0.02.
- **Cost decision.** The replay of the recorded outputs (table below) shows that best of 4 helps only when the measured points include LiDAR. With the hull alone, 4 views give the same result as 1 view (3.31 cm). This is indicative: those 4 recorded calls were made with the LiDAR pointmap. So `ROOMSCAN_GEN_VIEWS=auto` (the default) sends 4 views when depth is part of the measured points and 1 otherwise. Production has no `sceneDepth` today (#186), so **auto costs $0.02 per object, as today**. Values 1–4 force a count. Depth counts only when at least one valid depth pixel was actually compared, so an empty depth map does not trigger 4 calls. Without any measured points (no masks), one call is made whatever the setting, because there is nothing to choose by.

### Alignment (`measured`, the default)

1. +Y up.
2. Snap the footprint to the box axes with a minimum-area rectangle, in 1° steps.
3. Of the 4 quarter turns, keep the one whose BOX fit has the smallest mean distance to the **measured points**. These are the visual hull of all posed GEN masks plus LiDAR free-space when depth exists; LiDAR points alone are used when carving leaves fewer than 30 points.
4. Apply the editor's BOX fit: bottom centre to bottom centre, every axis stretched to the box.

What the alignment does not use:
- When measured points exist, no azimuth is read, so M9 bugs 1 and 2 cannot happen: the detector azimuth measured in the provisional box frame, and the bin-centre yaw.
- Without measured points (no posed mask), the new chain falls back to the legacy placement, flagged `alignFallback`. It then takes the azimuth from the pose in the saved box frame, which fixes bug 1, but the bin-centre yaw (bug 2) remains, because there is nothing measured to choose by.
- An uncarved hull (fewer than 2 views carved, or more than 80 % of the grid still full) is not used as measured points either: LiDAR points take over, or the fallback above applies.
- fal's `metadata` (scale, rotation, translation) is not used. In the bench, 48 conventions were tried and none placed a mesh better than 24 cm.
- No uniform scale either. It was worse in the bench (3.5–3.9 cm, 8 % dimension error), so the box stays the scale prior.

The output for the M9 tool is a single number, `bakeYaw`: rotate the raw mesh about +Y by it, then BOX fit. This replaces fit.py's `phi + snap + quarter`. A test checks that the two give the same placement.

### Gravity

`cameraPitch` and `undoCameraPitch` remove the phone's downward pitch (from ARKit) for generators that reconstruct as if seen by a level camera. In the bench, SF3D gave 8.7 cm without this step and 3.7 cm with it.

SAM 3D was benchmarked without this step: its canonical output is already upright. So the SAM 3D path does not apply it.

### QA and fallback order

1. A placed mesh whose mean residual is above `ROOMSCAN_GEN_QA_MAX_RESIDUAL_M` (default 0.10 m, **provisional**) is rejected. In the replay this rejects only the one outlier view of a lamp (11 cm residual, 7.3 cm Chamfer).
   - Known limit: the residual is measured from the mesh to the measured points. When the points are LiDAR-only (source `depth`, i.e. the carving failed), the unseen far side counts against the mesh. The review measured a correct bed at 0.09 m (4 views of depth) and 0.17–0.18 m (one view). A trimmed or symmetric distance for that source is a follow-up.
   - An alignment error counts as a failed attempt, never as an abort.
2. Among the accepted meshes, the lowest residual wins.
3. If none is accepted: visual hull (section 3).
4. Otherwise: box/template, the editor's existing fallback.

### Rollback

`ROOMSCAN_GEN_ALIGN=legacy` restores today's whole path: 1 view, bin-centre yaw, min-area snap, footprint quarter turn, BOX fit, no QA, no hull. It is read first, so a bad value in another switch cannot block the rollback.

The legacy path keeps two M9 bug fixes:
- Bug 3: a missing `azimuthDeg` comes from the pose (`azimuthFromPose`, atan2(x, z) in the saved box frame) instead of silently becoming bin 0.
- Bug 4: only GEN crops are eligible.

The legacy port is pinned by the 20-object replay (4.32 cm against the bench's own 4.31 cm for today's chain), not by a unit test against fit.py, because fit.py is not in this repository.

## 2. Catalogue matching: ask only (`similarity.ts`, `match-choice.ts`, web `RetrievalOfferList`)

- **`decideMatch`.** Its default policy is now `ask`: it never accepts automatically.
  - It returns the top 5 with the breakdown: image, dimensions (plus the error), category, and colour (plus ΔE).
  - It also returns `none: 'generated'`.
  - `ROOMSCAN_MATCH_POLICY=threshold` restores PR-1's accept-at-0.75 rule, for rollback.
  - Evidence: 11 of the bench's 12 out-of-catalogue objects scored ≥ 0.75, with top scores up to 0.97, against 0.88–0.97 inside the catalogue. Every threshold with 0 false matches accepted almost nothing.
- **`match-choice.ts`.** This is the choice record used for calibration.
  - It holds ids, ranks and scores only. The strict zod schema refuses extra fields such as a user id. The pick must have been offered at that rank, and there are at most 5 rows.
  - `choicesToCases` turns records into `RetrievalCase`s for `retrievalMetrics` and `calibrateThreshold`. It skips records made with other weights or another model.
  - Bias, documented in the code: a product below rank 5 is never seen, so "none" is an upper bound for "out of catalogue".
- **Web `RetrievalOfferList` and `parseRetrievalOffer`.** The editor's "Bu ürünlerden biri mi?" block.
  - It shows 5 rows with Görsel / Ölçü / Kategori-renk percentages, a "Bu" button per row, and "Hiçbiri — oluşturulan model kalsın". Nothing is pre-selected.
  - The parser is defensive: a malformed row is dropped on its own, and at most 5 rows are kept.
  - tr/en copy is under `editor.match.offer.*`.
- **Not wired yet.**
  - No production run produces this offer, because nothing in production calls `similarity.ts`. So the block is not mounted in `MatchSheet`.
  - The choice record is not stored. Its intended home is the existing match-decisions record (API 2.4 `entries`), which the room and account delete paths already cover. A new table would need a migration and its own purge.
  - Both steps belong to the proposal-wiring PR.
- **Untouched: the production matcher's `ROOM_MATCH_SIZE_AUTO*` tiers.** These are separate owner decisions from 2026-11-15, default off. Whether "never auto-accept" should switch them off too is an **open question for the founder**.
- **Version skew to watch when wiring.** The web `parseEntry` rejects a whole proposal when an entry has more than 3 candidates. The 5-row offer must therefore be an additive field, not more `candidates`.

## 3. Visual hull + LiDAR fallback (`visual-hull.ts`)

This is a CPU port of the bench's torch carving, with the same rules:
- The grid is the box × 1.3, with the floor clipped 2 cm below the box bottom.
- A voxel is carved when it projects inside the crop but outside the mask. Outside the crop it is unknown and kept.
- With depth, a voxel more than 3 cm in front of the measured surface is free space (confidence ≥ 2).
- The output is the surface voxels.

It also includes LiDAR fusion (`depthPoints`) and `measuredPoints`. Depth is optional everywhere, and nothing here captures depth (RS-02, #186).

`hullQa` decides when the hull may replace the box, and rejects it when:
- the carving is empty (< 200 points);
- nothing was really carved: fewer than 2 views carved, or more than 80 % of the padded grid is still occupied (for example a failed all-object mask);
- the result is thin (an axis below 50 % of the box);
- the category is unsafe. With SAM 2.1 masks, the bench's hull lost to the box for lamps (8.6 vs 5.2 cm) and decor (6.0 vs 2.3 cm).

`ROOMSCAN_HULL_FALLBACK=depth` (the default) uses the hull only with LiDAR free-space, the bench-validated path. Without depth the hull lost to the box for 2 of the 3 storage objects and both decor objects in the replay. `always` allows the hull alone; `off` goes straight to the box.

## Numbers

### Benchmark (synthetic, 20 objects, metric Chamfer, clean / occluded)

| Method | Clean | Occluded |
|---|---|---|
| Box proxy | 9.7 | 9.7 |
| SAM 3D, today's chain | 4.2 | 4.3 |
| SAM 3D, measured yaw on the same call | 3.1 | 3.2 |
| SAM 3D, corrected call (LiDAR pointmap), 1 view | 3.2 | 3.2 |
| SAM 3D, best of 4 | **2.9** | **3.1** |
| Visual hull + LiDAR, oracle masks | 3.5 | — |
| Visual hull + LiDAR, SAM 2.1 masks | 4.5 | — |
| Visual hull, no depth | 5.8 | 5.8 |
| SF3D, gravity + measured yaw (not implemented) | 3.7 | 3.9 |

### This PR's TypeScript on the recorded outputs

Command: `node --import tsx src/roomscan/bench/replay.ts <exports>`. Clean, 20 objects, 4,000-point subsamples, so every row reads about 0.1 cm higher than the bench's 8,000 points. On the same subsample, the bench's own point sets give today 4.31, best of 4 3.03 and box 9.74.

| Variant | Chamfer (cm) |
|---|---|
| Legacy (today call) | 4.32 |
| Measured (today call; bench hull + LiDAR points) | 3.19 |
| Measured (today call; hull only, no depth) | 3.31 |
| Measured (corrected call) | 3.30 |
| Best of 4 (bench measured points) | 3.07 |
| Best of 4 (this PR's hull + LiDAR) | 3.05 |
| Best of 4 (hull only) | 3.31 |
| This PR's hull + LiDAR (SAM 2.1 masks at ¼ resolution, 96 cells) | 3.59 |
| This PR's hull only | 5.60 |

The exports come from `harness/export_pr2.py` in the bench directory on ai-server, run in the `roomscan-bench:0.1` image with the bench mounted read-only and no network.

### Latency

- Hull with 96 cells, CPU: 10–86 ms per object.
- SAM 3D on fal: p50 36 s per call (unchanged).

## Tests (CI-safe: no model, no network, no FAL_KEY)

The fixture is `apps/worker/src/roomscan/__fixtures__/roomscan-bench-v0.json` (300 KB). It holds 4 bench objects (chair, bed, lamp, table), derived data only:
- ground-truth surface samples of ABO GLBs (CC BY 4.0);
- surface samples of the recorded SAM 3D outputs (SAM License; no new call);
- SAM 2.1 masks (¼ resolution, RLE);
- simulated LiDAR (64×48).

There are no meshes, no images and no user data.

The new test files:
- `gen-align.test.ts`:
  - a known placement is recovered from a mesh with an arbitrary yaw, scale and offset;
  - legacy depends on the photo's side;
  - `bakeYaw` gives the same placement as the full alignment;
  - `azimuthFromPose` (bugs 1/3) and the pitch helpers;
  - on the recorded outputs, measured beats legacy.
- `visual-hull.test.ts`:
  - analytic ray-cast masks and depth; free-space tightens the hull;
  - the empty, thin and unsafe-category guards;
  - on the recorded views, hull + LiDAR beats the box for the chair and the bed.
- `gen-chain.test.ts`:
  - config defaults, rollback and refusal of bad values;
  - GEN-only ranking;
  - best of 4 is never worse than 1 view (and is better for the bed);
  - auto sends 1 view without depth;
  - measured beats legacy end to end;
  - every fallback branch and QA rejection;
  - no masks leads to the legacy placement, flagged.
- `match-choice.test.ts` and `similarity.test.ts` (updated): ask by default with the breakdown, threshold rollback, the record schema and calibration cases.
- web `RetrievalOffer.ui.test.tsx`: the parser, 5 rows with the breakdown, nothing pre-selected, a pick, "none", and the empty state.

## Porting to the M9 branch (`feature/m9-1a-detector`, local only)

The M9 gen commits that contain the code this replaces:

| Commit | What it holds |
|---|---|
| 6aab948f | gen plan/run/fit/place |
| 4ed6836b | fit: +Y, quarter turn by footprint |
| 91cb644f | the box rule |
| 9397c3ef | enhanced input / SAM 2.1 mask |
| 6a143d61 | full-room plan + watch |
| be4a1aa1 | phone GEN views incl. detector objects (bug 1's azimuth) |
| 48a62c45 | fal fail-closed on OBJECT_PHOTOS_GEN |

Changes on that branch:
1. `fullplan.py:47-50,95,103`: rank only GEN views, send N per `ROOMSCAN_GEN_VIEWS`, and drop `azimuth_bin8`'s bin-0 fallback (bug 3).
   - The ledger whitelist (`ledger.py:48-60`) allows one call per object. It must allow N calls, at $0.02 each.
2. `fit.py:239` and `fit_meshes`:
   - Replace `phi_deg(bin) + snap + quarter` with `bakeYaw` from `alignMeasured`, which also removes bugs 1 and 2.
   - Keep `fit: BOX`, and keep the old code behind `ROOMSCAN_GEN_ALIGN=legacy`.
3. `runner.py:120-121`: never prefer a stale `input.jpg` over the plan's GEN crop (bug 4).
4. `mvrun.py` (`load_views` and `_mask_for`, lines 49-88) already computes and caches a SAM 2.1 mask for every GEN view, for the texture bake. Pass those posed masks to `measuredPoints` (so far only the sent view's mask from `enhance.py` reaches SAM 3D).
5. When the chain returns `hull`, place the hull as the generated model. The editor treats it like any `generatedModel` with `fit: BOX`.

## Not in this PR

- Wiring into production: the M9 tool, the matcher proposal, mounting in MatchSheet, and storing the choice in the decisions record.
- Depth capture (#186, after the CLO review).
- SF3D: a possible future free local fast-preview/fallback generator (0.24 s per object, 6.3 GB VRAM, $0). It needs `undoCameraPitch` and has the Stability AI Community License terms.
- The primary comparison on real captures (≥ 15/20). That evaluation still decides whether any of this reaches production.
- All QA thresholds and the unsafe-category list are provisional: they come from the synthetic bench only.
