# M9-4 P1b: independent ML / correctness review

Scope: `git diff 12d93e55..HEAD` at `f765d22e` on `feature/m9-5-matcher` (TypeScript port in `apps/worker/src/room-match/core/*.ts`, `engine.ts`,
`photo.ts`, `proposal.ts`, `catalogue.ts`, `onnx-embedder.ts`, the golden test). Reference: `tools/m9-match/m9_match/{colour,families,embed,gates,run}.py`
and `trial/{group,score,plan,objects,products,crops}.py`. Golden data: `~/m9-match-data/trial/01a1c1dc-.../plan.json` (numbers and JSON only; no
image, crop or frame was opened).

Note on the working tree: while reviewing, `git status` showed uncommitted edits by someone else in `core/objects.ts` (cap logic), `photo.ts`,
`onnx-embedder.ts`, `engine.ts`, `crop-reader.ts`, `vectors.ts`, and `core.test.ts > objectsFromRoom` failing against them. Findings below refer to the
committed HEAD; none of those edits touches findings 1 to 7 (the JPEG re-encode in `tightCrop` is still there in the working copy).

Method: read both sides line by line; ran `pnpm exec vitest run src/room-match/core` (41 tests pass at HEAD); re-derived group results by hand from
`plan.json`; ran 37 single-line mutations of the ported constants and rules against the golden + unit tests in a scratch copy (scratchpad
`/private/tmp/claude-501/-Users-ulasctmac-projects-renoda-m9/ee6e8038-d4aa-4d4a-a48a-bec803cfa856/scratchpad/mut`, not kept, never in the repo); replayed the fixture under the production configuration (SigLIP 2 only, no material, raw ranking) to measure
what the notes call "accepted" deviations.

Summary: 2 BLOCK, 5 SHOULD, 11 NIT (an earlier draft had a family-order finding; withdrawn, `product_family_members.product_id` is the primary key). The product colour feature and the R1/R4 vertical test are wrong in ways the golden cannot see. The algorithm port
itself (colour maths, grouping, size_eval, weights, family de-dup, curtain inheritance, decisions, embedder resampling) is faithful.

---

## BLOCK

### 1. BLOCK. The product colour is the background colour of the photo (not the reference's foreground colour)
`apps/worker/src/room-match/vectors.ts:46-55` (`dominantLab`), consumed by `catalogue.ts:51-55` (`COLOUR_SQL`) and `core/score.ts` `colourScore`.

The reference (`colour.py` `foreground_mask` + `dominant_colour`, via `features/images.jsonl`) removes the border-connected background (median of the
border ring, dE threshold 10), clusters the foreground pixels (k-means, k=3) and flags low-confidence products. The port takes sharp's
`stats().dominant`, which is the most frequent 16-level histogram bucket of the **whole** image, after flattening transparency to white. Catalogue
photos are mostly on white, so the "dominant colour" is the background.

Evidence (throwaway script, sharp from the worktree): a brown (100,60,30) object covering 39 % of a white-background photo gives
`dominant = {r:248, g:248, b:248}`. So for white-background products `lab` is about (97, 0, 0) whatever the product is.

Consequences:
- colour = `exp(-dE2000/30)` between the RoomPlan colour and white. A dark or saturated object scores about 0.2 against every white-background product
  and 0.9+ against a white object, independent of the product. The component has weight 0.10 in PHOTO mode and 0.25 in no-photo mode (SIZE pass, or an
  object without crops), where the threshold is 0.70. Systematic bias against dark and coloured objects, and against products shot on a
  tinted/lifestyle background compared to white ones.
- Note 11.2 item 3 says "expect small colour-score differences". That is not what the code does for the common case.
- `insertVector` is `ON CONFLICT (image_id, model, revision) DO NOTHING` (`vectors.ts`), so rows written with the bad `lab` cannot be corrected without a
  new revision or an UPDATE path. The vector table is empty on live today, so this is the cheap moment.
- The golden test uses the reference's own colours (note 11.1), so it cannot see this.

What it blocks: the first live backfill (which is gated on the licence answer anyway) and the P1d calibration session, because rows written
with `DO NOTHING` cannot be repaired and the calibrated thresholds would absorb the bias. It does not block merging P1b with the flags off.

Fix: compute `lab` with the reference method (border-ring background removal + k-means, or at least the mode of the non-background pixels, with the
`low_confidence` fallback) before the first live backfill; or drop the colour component for products whose dominant bucket equals the border colour. Add a
test: a coloured object on white must not yield L > 90.

### 2. BLOCK. R1 and R4 treat `position.y` as the box centre; in the room document it is the box bottom
`core/objects.ts:180-182` (R1) and `:242` (R4).

Evidence for the convention: `apps/mobile/src/capture/normalizeCapture.ts:648` stores RoomPlan objects as `position: { x, y: point.y - height / 2 - floorY, z }`
(bottom), and `:576` stores DETECTOR marks as `y: clamp(wy - floorY - size.height / 2, ...)` (also bottom; floor things 0, ceiling things
`ceilingHeight - height`), so R4 compares two bottoms. `packages/scene-engine/src/stairFromScan.ts:15` documents it and `capturedPairs.ts:111` uses
`top = position.y + height`. The port computes `bottom = hood.y - hood.h/2`, `top = c.y + c.h/2`, and for R4
`o.y - o.h/2 >= host.y - host.h/2 - G && o.y + o.h/2 <= host.y + host.h/2 + G`. The unit tests were written in the same (wrong) convention, so they pass.

The error in R1 is `gap_port = gap_true + (c.h - hood.h)/2`. A RoomPlan stove box is only about 0.1 m tall (salon 5 scan: 0.63 x 0.10 x 0.60; it sits on
top of a separate 1.2 m "oven" box), a hood about 0.5 m, so `gap_port = gap_true - 0.21`. Scratch test with a stove at y 0.9, h 0.1 and a 0.52 m hood:

| hood bottom (m) | true gap to stove top (m) | spec window 0.5 to 1.2 | port |
|---|---|---|---|
| 1.4 | 0.40 | out | QUESTION |
| 1.5 | 0.50 | ok | **QUESTION (false R1)** |
| 1.6 | 0.60 | ok | **QUESTION** |
| 1.7 | 0.70 | ok | **QUESTION** |
| 1.8 | 0.80 | ok | ok |
| 2.2 | 1.20 | ok | ok |
| 2.3 | 1.30 | out | ok (missed) |

The usual installation height (hood 0.65 to 0.75 m above the hob) falls in the false zone, so a normal kitchen would get a "Hangisi?" card for its
hood. The effective window is about 0.7 to 1.4 m. R4: a 0.4 m plant sitting at 1.0 to 1.4 m inside a 0 to 2.0 m tall bookcase returns `null` (not
nested, so not demoted), the same plant at 0.1 to 0.5 m returns the host; the window is shifted down by `(host.h - o.h)/2`.

Both rules "only demote", so the damage is false questions and missed demotions, but R1 is the salon 5 regression the spec names, and the test that is
meant to pin it uses a 0.9 m tall stove at centre height 0.45, a shape RoomPlan does not produce.

What it blocks: P1c consuming R1/R4 questions in the editor (it would show false "Hangisi?" cards); not the P1b merge with flags off.

Fix: `bottom = hood.y`, `cookTop = c.y + c.h`, `gap = hood.y - (c.y + c.h)`; R4: `o.y >= host.y - G && o.y + o.h <= host.y + host.h + G`; the AC distance
can stay (both are bottoms) or use centres consistently. Rewrite the fixtures with bottoms and RoomPlan-shaped stoves (h 0.1 on a counter, oven box
below), and add boundary tests (gap 0.49 / 0.51 / 1.19 / 1.21).

---

## SHOULD

### 3. SHOULD. Dropping DINOv2 and the material term shifts every score and the top-1 product; the 0.60 / 0.70 starting values were set on the reference configuration
`core/score.ts` (APP_RANGE, weights), `engine.ts` (`appearance` passes `siglip2` only, no `materialFor`). The notes call this accepted; ML soundness
needs the size of the effect, which I measured on the fixture (63 groups, replay of the recorded top-3 per group, so top-1 changes are a lower bound):

| configuration | decision flips vs reference | top-1 product changes | benzer |
|---|---|---|---|
| reference (scaled, SigLIP 2 + DINOv2 + material) | 0 | 0 | 38 |
| scaled, SigLIP 2 only, no material | 2 (1 up, 1 down) | 16 / 63 | 38 |
| raw, reference features | 11 (1 up, 10 down) | 13 / 63 | 29 |
| raw, SigLIP 2 only, no material (production) | 10 (1 up, 9 down) | **24 / 63** | 30 |

From plan.json components: the mapped SigLIP 2 cosine averages 0.796 over the 67 recorded candidates, the mapped DINOv2 cosine 0.727, so removing
DINOv2 raises appearance by about 0.07 on average; dropping the material term (0.10) and renormalising changes the rest. Mean total-score shift over the
23 photo groups: +0.037 (range -0.046 to +0.115). Concrete flip: lighting.chandelier G29 reference 0.595 (keep-box, threshold 0.60) becomes 0.666
(benzer) without DINOv2.

So production is more permissive on look and re-orders candidates in 38 % of groups, and none of it is validated by the golden test (it replays the
reference configuration). It is defensible (DINOv2 is view-sensitive, the vision-only ONNX has no text tower) but the thresholds are then unproven.
Suggestions: (a) say in 11.2 that thresholds must be re-derived in P1d for this configuration, not carried over; (b) consider re-mapping
`APP_RANGE.siglip2` so the mean mapped appearance matches the two-model mean (about -0.07), or raise T_choose until P1d; (c) the spec text "material
moves to appearance" and the code (proportional renormalisation) differ; keep the code, fix the spec sentence.

### 4. SHOULD. Q2a "approximate" proposes the best-scoring product, not the nearest-size one, with no floor
`core/plan.ts:147-148` (`approximate = true` for any score below the bar or any non-fit), `proposal.ts:129`.

The owner's answer (spec, "Owner answers" Q2a) is "the nearest-size catalogue product, marked yaklasik". The port keeps `top[0]` of the score ranking
(appearance weighs 0.40 in PHOTO mode) and applies no floor. On the fixture's 23 keep-box groups, the reference top candidate has a raw size score <=
0.37 in six of them: TV G23 (box 1.62 x 0.98 m, product 0.91 x 0.55 m, size_raw 0.00), plants G15 / G17 (box 1.4 x 2.6 / 2.0 m, product 0.77 x 0.71 m,
0.19 / 0.23), wall art G20 (2.59 m box, 1.53 m product, 0.37), chandeliers G28 / G29 (0.36 / 0.24). Under the production replay about 33 of 63 groups
are keep-box before Q2a, so these become "yaklasik" cards.

Fix: when approximate, order the candidates by `rawErr` (nearest size) among the compatible products, and require a floor (for example `sizeRaw >= 0.5`,
or `fitsRaw` with a doubled tolerance) before offering one; below it fall through to GENERIC or KEEP. State the floor in the spec.

### 5. SHOULD (spec conflict, not a port bug). Spec 3.5 R1 and C4 L8 disagree, and the port follows 3.5, which loses the salon 5 case
`core/objects.ts:187`. Spec 3.5 R1 says "defaulting to the AC when an AC mark or shadow track lies within 0.8 m"; the port does exactly that, else
`none`. C4 rev 2.6 (section 14, L8 `hoodNoCooktop`) says: a hood with no stove/oven within **1.2 m** (centre distance) and a box centre more than 1.6 m
above the floor defaults to `air_conditioner`, because the salon 5 hood **is** the AC (the alternative "has no cluster of its own").

Evidence from the salon 5 scan JSON (numbers only): the detector has one `range_hood` cluster that would be marked (`ae6587b8`, n=8, 0.98 x 0.52 m at
processed (4.15, 0.69, 6.32)); the AC clusters near it are 962837a8 (0.41 m, rejected `keyLimit`), a60473ad (0.16 m, rejected `duplicate`) and be9c8378
(1.48 m, rejected `observations`). None of them is a captured object, so in the room document the hood has no AC object within 0.8 m and the port's
default is `none` ("Hicbiri"), not the AC the spec names as the regression fact. The unit test passes only because it adds a synthetic separate AC.
The radius also differs (1.5 m in 3.5, 1.2 m in C4). Raise with the architect/owner: either amend 3.5 to the C4 L8 rule (default AC when no cooking
appliance qualifies and the hood centre is above 1.6 m, AC object or not) or accept `none` and drop the salon 5 claim. Implement after finding 2 is fixed.

### 6. SHOULD. The tight crop is re-encoded as JPEG q92 (4:2:0) before embedding, unlike the reference's pixel crop
`photo.ts:44` (`.extract(...).jpeg({ quality: 92 })`). The reference `tight_crop` crops decoded pixels (PIL) and embeds them directly. The extra lossy
generation (measured: `sharp(out).metadata().chromaSubsampling` is `4:2:0` for a q92 output whose 4:4:4 input is re-encoded) is not what the P0 parity run measured (200 catalogue images, no crops). Also unmeasured:
sharp converts an embedded ICC profile to sRGB while Pillow ignores it (iPhone crops are often Display P3), and `.raw()` on a 16-bit input would return
16-bit samples (the `info.channels` check at `onnx-embedder.ts:110` does not catch it; assert `data.length === width*height*3`).
Fix: re-encode as PNG (lossless) or decode once and pass the raw RGB to the embedder; run the 200-image parity once with crops cut this way (use
non-private test images). The ICC difference is arguably an improvement (both sides go through the same sRGB path), so record it rather than remove it.

### 7. SHOULD. The golden test cannot see the production configuration, the gallery logic or several constants
Not vacuous for the arithmetic (verified against plan.json, see "verified equivalent"), but:
- It replays the reference's recorded cosines and materials for the group's own top-3 and gives every other product appearance 0. `Gallery`,
  `appearanceSims` (best photo per product, mean over members, "all members must have the product") and the `mapped.push(0)` branch are exercised only
  by two small unit tests; mutations `every -> some` and removing the `0` branch survive all three test files. (With one gallery per category the
  "all members" rule is always true in production, so it is dead code rather than a risk; the `0` branch is a no-op with a single model.)
- It cannot find a size/colour bug that ranks a product the reference did not list above the top-3.
- Mutation survivors against golden + unit tests (HEAD), 14 of 37: `SIZE_TOL` 0.10 to 0.12, `SIZE_FLOOR_M`, `COLOUR_DE` 25 to 20, `TAU` 0.80 to
  0.78, the best-fit key of the greedy placement (size distance and mean similarity, both), `FIT_ABS`, `HEIGHT_STRICT` (`heightOff` is never asserted),
  `SCALE_STEPS` 31 to 21, the scale tie-rule, the `top*30` window before family de-dup, `best.score < thr - 0.02`, and the two appearance mutations above.
  The threshold comparison is masked: the nearest scores (G29 -0.005, G08 -0.006, G31 -0.013 from the bar) all fail the fit gate as well.
- Line 85 `expect(got.stats.weights).toBe(cond ? 'photo' : got.stats.weights)` is a tautology when the condition is false; the fixture has
  `scoredWithPhoto`, assert it. Line 74 checks only that every slug the port returns is in the fixture, not the reverse (the one real difference,
  `kitchen.sink` now maps to `evye`, is expected and invisible).
- The "raw never gains a match" assertion compares counts only; in the replay one group does gain (a different top-1 under raw, legitimate), so the notes'
  wording is a little too strong.
Fix: add a production-configuration replay (SigLIP 2 only, no material, raw) with the 4-row table of finding 3 as a regression snapshot, a boundary test for
`score == thr` and `thr - epsilon`, and assert `scoredWithPhoto`, `candidateCount` and the compat key sets both ways.

---

## NIT

8. `proposal.ts:69`: `memberSize(dims, c.ev)` for a merged curtain leader uses the single box's width while the group was scored on the run's width, so
   `sizeDeltaCm.w` can read +80 cm for a two-panel window. Use `place.width` for a leader.
9. `core/score.ts:254`: `heightOff` is computed from the scaled product (`ev.scP`) in raw mode; it should use `ev.rawP` there.
10. `core/score.ts` `sizeEval` always evaluates the full 31-step scaled grid even in raw mode (roughly 30x the raw work per product); only needed for
    `scoreScaled`/`scoreTinted`, which production does not use.
11. `core/score.ts` (`ctx.compat[p.slug] ?? 0`): a slug named `constructor` or `toString` would read a prototype member. Use a Map or `Object.hasOwn`.
12. `photo.ts` `boxOfMeta`: `Number(null)` and `Number('')` are 0 (finite), the reference's `float(None)` / `float('')` fall back to the whole crop; an array of
    five numbers uses the first four where the reference rejects it. Edge cases only.
13. `core/group.ts` `dot`: accumulates float32 products in double; the reference's float32 BLAS dot differs by about 1e-7, relevant only for a pair exactly at
    TAU. Floating differences elsewhere are immaterial: JS `Math.round(x*1e4)/1e4` against Python `round(x, 4)` matched in 2 million random trials; the
    scale grid differs from `np.linspace` by at most 2.2e-16 at six of 31 points; `toFixed(2)` in reason strings differs from Python's `:.2f` only on exact ties.
14. Spec L1 "RoomPlan attributes refine the category (table shape, storage type, chair type)" is not implemented and is not in the deviation list.
15. `objectsFromRoom` caps to 64 before the plausibility rules run, so an unlucky cap can drop the hob that supports a hood (R1 false question). (The
    uncommitted edit counts only replaceable objects toward the cap; the context list is capped separately.)
16. `photo.ts`: crops are the first 8 by index and objects are processed in id order until the 90 s budget; the reference used all crops. Prefer a
    deterministic quality order (largest visible share) once the budget matters.
17. R3: the matcher spec says "a curtain box over a door is dropped"; the port restricts it to DETECTOR boxes (listed in 11.2 item 7). Fine, but a
    ROOMPLAN curtain over a door is then not demoted either.
18. Golden fixture ties: six identical chairs only reproduce the reference partition because of a 1e-6 m nudge on one box (verified by hand below). This is
    inherent to the reference's volume-then-id tie-break on rounded sizes and harmless on unrounded live data; record it.

---

## Judgement of the listed deviations

| deviation | verdict |
|---|---|
| Raw ranking and `fits_raw` instead of best scale within +-15 % | Sound. The editor never scales (`PlacedItem` "Scale is always 1"), so scaled scores would promise sizes it cannot place. Costs 11 of 63 decisions on the fixture (38 to 29 benzer), which the Q2a tier is meant to absorb: see finding 4, it needs a floor. Thresholds must be re-calibrated on raw scores (P1d). |
| Material term dropped, proportional renormalisation | Equals the reference behaviour for a missing component; sound. Its effect is mixed in with finding 3; the spec wording should change, not the code. |
| DINOv2 not shipped | Defensible, but not neutral: finding 3 (about +0.07 appearance, 38 % of top-1 products change). |
| Colour sources (colorHex object side, catalogue `lab` product side) | Object side fine (RoomPlan colour is the reference's first choice; the masked-crop fallback needs GEN crops). Product side is not "small differences": BLOCK 1. |
| Q2a approximate tier | Product decision, but implemented as best-score instead of nearest-size and without a floor: finding 4. |
| Families from `product_family_members`, extra catalogue filters, no `variantId`, tiers, 64-object cap | Fine (`product_id` is the primary key of `product_family_members`, so one family per product and the `DISTINCT ON` is deterministic); NIT 15 for the cap. |

Unlisted deviations found: findings 1 (colour method), 2 (y convention), 4 (not nearest-size), 5 (R1 default), 6 (crop re-encode), NITs 14, 15, 16.

---

## Verified equivalent (checked against the reference, line by line unless noted)

- `colour.ts`: sRGB to Lab (D65 matrix, white point, epsilon/kappa, order of operations), CIEDE2000 (G prime, hue wrap, T, delta theta, R_C, S_L/S_C/S_H,
  R_T sign; hbar branches including the zero-chroma case), hex parsing (`#` strip, 3-digit expand, 6 digits, skip on invalid). Sharma pairs 1, 2, 5, 11,
  17, 20 are in the test. Negative-angle `mod360` equals numpy `%` except at about 1e-15.
- `group.ts`: `size_similar` (axes, floor, 1e-12, swap), `link` order (category, size, colour, embedding), colour skip on bad hex, single SigLIP model,
  complete linkage, ordering key `(category, -volume, id)`, best-group key `(round4(mean size distance), -mean sim, group index)`, output order
  `(category, -len, min id)`, ids `G01..`, `basis` and `inherited` rules, `min_sim`. Hand check on plan.json: the six identical chairs (321fcc2f, 3b76161a,
  69e499df, 72c92105, 777d5e76, d4a2c21f) with pair cosines 777d-321f 0.779, 777d-72c9 0.752, 777d-d4a2 0.774, 321f-72c9 0.951, 321f-d4a2 0.927 and
  vector-less 3b76/69e4: with 777d first the greedy run gives A = {777d, 3b76, 69e4} (size-only joins take the earlier group index) and B = {321f, 72c9,
  d4a2}, exactly plan.json's G36 / G35 with `inherited = [3b76161a, 69e499df]`; with plain id order the partition would differ, which is why the fixture
  nudge is needed and correct.
- `score.ts`: constants and weights; `axis_err`, `weighted_err`, `size_score_from_err`; `fits` (tolerance form, 1e-12); `size_eval` orientation rule
  (`|w-d| > 1e-6`, swap only when allowed), scale grid (31 steps, +-15 %, middle exactly 1.0), tie rules (first best for raw; error then `|s-1|` then
  iteration order for scaled), `fits_*` on the chosen product; `width_eval` (width error only, scale 1, always fits, `_raw_p = prod`); weighted mean over
  the components that exist (`vals.get(k) is not None`), `WEIGHTS_NO_PHOTO` when photos exist but no gallery, `score_tinted` override only when a colour
  exists; appearance mapping (`clip((c-lo)/(hi-lo))`), product without vector scores 0 per model, best-photo-per-product, mean over members, best member's
  image as thumbnail; sort `(-score, scaled_err, product_id)` with the raw error in raw mode; family de-dup on the first `top*30` rows.
  Hand check, G58 curtain candidate 1: siglip 0.7312 maps to 0.8034, dinov2 0.3736 to 0.7817, mean 0.7925; (0.1*1 + 0.4*0.7925 + 0.1*0.8024 + 0.3*0.8804) / 0.9
  = 0.8460 = plan.json `score`; size_raw 0.8804 = 1 - (|2.139-2.011|/2.139)/0.5.
- `plan.ts`: threshold 0.60 and +0.10 without photo, decision order (inherit, flex without photo, no candidate, score, fit), `thresholdUsed`, photographed
  curtain groups first (stable sort), `room_flex` update only for a photographed `benzer` group with a higher score, curtain inheritance (family of the source
  product, else the product itself, same ctx, `benzer` regardless of score), colour from members' colorHex else crop Lab.
- `curtains.ts`: `_panels`, union-find clusters (the evaluation order of `parent[root(j)] = root(i)` differs between Python and JS but cannot change roots),
  sort along the wall axis, run span, 2.8 m split, `run_place` rounding.
- `families.ts`: `dedupe_family_candidates` (first of a family stays, rows without family id never merge).
- Golden fixture: `golden-salon2-plan.json` equals plan.json for all 63 groups (members, decision, threshold) and all 168 candidates (`product_id`, `score`,
  `score_raw`, `score_tinted`, `size_raw`): zero differences, so the expected values come from the reference and are not self-generated. Of 37 mutations,
  20 are killed by the golden test (COLOUR_SCALE, both axis-weight changes, DIM_FLOOR, ERR_AT_ZERO, both weight tables, both APP_RANGE bounds, both FIT_TOL
  axes, SCALE_RANGE, the swap rule, the raw-error tie-break, FLEX categories, volume ordering, group output order, curtain-first ordering, SIZE_ONLY_EXTRA,
  the fit gate) and 3 more by the unit tests (complete linkage, two CIEDE2000 terms). So the golden does verify scores and decisions and is not vacuous
  for the arithmetic. Survivors are listed in finding 7.
- `onnx-embedder.ts` `resizeBilinearPil` against Pillow `Resample.c`: triangle filter with support scaled by `max(scale, 1)`, `ksize = ceil(support)*2+1`,
  `center = (xx+0.5)*scale`, `xmin = trunc(center - support + 0.5)` clamped to 0, `xmax` clamped to the input, coefficients normalised by their sum before
  fixed-point conversion, `PRECISION_BITS = 22`, round-half-away conversion of the coefficient, accumulator pre-loaded with `1 << 21`, `clip8` after each pass,
  8-bit intermediate, horizontal pass then vertical, identity when sizes match. Int32 range is safe (255 * 2^22 < 2^31). Mean/std 0.5, `/255` before
  centring, CHW order, 224 x 224 squash without aspect preservation, neutral background (240,240,240) composited under alpha, L2 normalisation of the model
  output. The P0 measurement (cos min 0.99981 on 200 catalogue images) supports it; it does not cover crops (finding 6).
- Object vector: per-crop L2 normalisation, mean, second L2 normalisation, as `crops.embed_crops`. `tightCrop` geometry (`floor`/`ceil`, clamp, 16 px
  minimum, whole crop otherwise, `boxInCrop` before `objectRectInCrop`) equals `run.tight_crop`, apart from the re-encode (finding 6) and the edge cases in NIT 12.
- `catalogue.ts` `boundsAgree` equals `gates.bounds_agree` (5 %, unmeasured bounds keep the product).
- R2 against C4 L5: IoU >= 0.5 of square footprints or centres within 0.4 m, default chandelier (the `2x observations` override needs data the room does
  not carry, as the notes say). The footprint, segment-distance, point-in-polygon and footprint-gap helpers and the kitchen adjacency rule equal
  `objects.py` (rotation convention `(cos, -sin)`). R3 (wall projection, door narrower than 1.2 m, half the span) has no Python counterpart in the
  reference files given; I only read it for sign and unit errors and found none.
- Not verified (outside what I could check without data): R3 against `trial-scene.ts` (file not in this branch), the real-data behaviour of PHOTO groups with
  fewer crops than the reference (MATCH only, at most 8), and any number that needs the catalogue vectors (the table is empty in dev).
