# OC-11 — AI refinement layer on every object capture, and the score gate on the final model

Status: **revision 2**, draft, 2026-11-16, written after plan rule 32. Not reviewed by an architect, not approved by the
owner. Part A (the score gate) is built and committed (section 11, 3b33ebbb); everything in section R is not built.
Revision 1 (sections 1 to 10) is kept below as history: its part A stays valid, its parts B, C0, C and C3 are
**superseded** by rule 32 (a scan is never rebuilt from zero), and its part D is replaced by tier T3 of R4.
Branch `feature/object-capture`. Plan: [OC-00-plan.md](OC-00-plan.md) rules 1, 11, 19, 21, 22, 25, 27–32 (32 f: object capture and the photo/video
workflow are separate). Builds on
OC-05 (evidence), OC-07 (repair v2, 07e), OC-08 (judge), OC-10a (the API-runner/worker-job pattern). Slice 1 (fused floor
removal) has its own spec, `OC-11-floor-removal.md`, written in parallel; where the two differ, that file rules for
slice 1 and this one is corrected to it.

## R. Revision 2 — the refinement layer (plan rule 32)

### R0. What changed from revision 1

| Revision 1 part | Revision 2 |
| --- | --- |
| A — score gate | **Kept** as built (section 11). It must judge the **final (refined) model**; R7.4 says what changes. |
| B — judge-directed hole closing and piece removal | **Superseded**; its operations live on as T1 ops (`close_hole`, `remove_piece`) inside the loop of R6. |
| C0 — 5 USD frame measurement | **Cancelled** (rule 32 e); its approval is not reused. |
| C, C1–C3 — build from frames, judge picks scan or built | **Superseded** (rules 32 b, 32 f): an object capture is never rebuilt from zero, and the two workflows stay apart. The photo/video workflow (OC-10a) continues on its own; it takes no scan frames, no scan measurement (R2.10 is a finding against today's code), and a photo model is never offered as a scan's replacement. |
| D — per-part repair, "not now" | **In scope** as tier T3 (part replacement fitted to the scan's own geometry). |
| Rebuild consent amendment (rule 30 c, read in rule 31) | Not needed by the layer; R10 recommends taking it out again (owner question RQ4). |

### R1. Why (the owner's scans and his words)

Rule 32 quotes him: the AI must run **always**, as an upper layer on the finished capture, compare the model with the
photos, find the faults and fix them "down to small parts"; "0'dan model kurma olmayacak"; "Zemin tabakası olmayacak";
and he must see the **perfected** model in the real preview.

| | Chair 1 (rule 30; dated 2026-11-16 in section 1, 2026-11-15 in the revision-2 brief) | Chair 2 (rule 32; 2026-11-16, root `01a1e3f8…`) |
| --- | --- | --- |
| Product | four-leg chair | cantilever chair, chrome sled base, red upholstery, black back panel |
| Judge | 48: HOLE major (back of the backrest), MELTED_SURFACE major ×2 (rear legs), minor; BLURRY_TEXTURE; BAKED_HIGHLIGHT; "back made up" | 64: SURROUNDINGS_FUSED bottom major, left major; MELTED_SURFACE right minor; BLURRY_TEXTURE top minor; note "a flat floor-coloured layer fused under the chrome sled; the tube's shape is lost in it" |
| Phone | no completed pass (43 shots), `CLOSED_SIDE_SUSPECTED` | completed pass, 71 shots (`captureFacts.userCompletedScanPass = true`) |
| Mesh | three boundary loops of 8–16 cm, strategy `none` | closed: 0 boundary edges, 0 non-manifold, strategy `none`; 25,000 triangles; bounds 0.615 × 0.676 × 0.884 m |
| Frames | kept | 10 kept |
| Vendor advice shown | RESHOOT_SIDE_PASS (BACK), ADD_CLOSEUP (LEG) | `USE_PHOTO_ROUTE` (LEG) |
| Files here | none (test stack only) | `~/.claude/jobs/68d19766/tmp/owner-scan-2026-11-16/` (`model.glb`, `model.mobile.glb`, `model.usdz`, `asset.json`; read-only, no frames) |

Measured from chair 2's stored height map (16 × 16 cells over the footprint): **219 of 239 occupied cells have their
lowest point under 2 cm** (117 under 1 cm). A sled base touches the floor along two runners only; a lowest point at
floor level across 92 % of the footprint is the fused slab. This is the slice-1 number to beat (R12). Slice 1's own measurement (`OC-11-floor-removal.md`) finds the slab
inside the sled's U with a flat top at about 23 mm and the runners lying on it.

### R2. Verified state that revision 2 depends on (code read 2026-11-16, in addition to section 2)

1. **Where the gate hook fires.** `CaptureReviewGate.afterJudgement` (`capture-ai/review-gate.service.ts`) runs after
   the judge runner stores a DONE answer (`capture-judge.runner.ts`, step 7), for the version that judgement judged.
   `judgeTarget` (`judge-rules.ts`) judges a repair child when one is in `ADMIN_REVIEW` with `after` renders (the root
   is then `SUPERSEDED`), waits while a child is processing, and after `JUDGE_CHILD_WAIT_LIMIT_MS` (**20 min**) judges
   the **root**. So today the gate judges the root whenever no child exists (chair 2) or a child is slow; it never
   judges a model made after the first 20 minutes.
2. **One child per root is assumed everywhere.** `rootAssetId = repairSourceAssetId ?? id` (judge, gate), the phone's
   `childOf` (`apps/mobile/src/objectCapture/polling.ts`), the vendor list's `assets.find(c => c.repairSourceAssetId
   === asset.id)` (`vendor-assets.controller.ts`), and the unique key `assets_3d_repair_attempt_key` (source, input
   hash, algorithm version). Lineages are one level deep.
3. **The worker makes the child before the root's USDZ.** `processAsset` sets the root `ADMIN_REVIEW`, then
   `enqueueScanChild` (v2 child, status PENDING → CONVERTING while repaired), then the mobile and USDZ derivatives. The
   phone's `scanPreviewOf` reads "root in review, USDZ present, no child" as "no child is coming" and opens the root.
   A child made later (for example by the API) would therefore lose the race and the phone would show the raw scan.
4. **Three clocks.** Judge child wait 20 min (`JUDGE_CHILD_WAIT_LIMIT_MS`); gate WAITING 15 min
   (`CAPTURE_REVIEW_GATE_WAIT_MINUTES`, on `updated_at`); phone polling 10 min (`assetPollLimit`), after which it shows
   `objectCapture.flow.pollTimeout`, whose text names "10 dakika".
5. **Claude calls run only in the API; Blender only in the worker.** The pattern for a loop between them exists: the
   photo-model runner (`apps/api/src/photo-model/photo-model.runner.ts`) claims a run row under a lease, does the
   model steps, enqueues a worker job (`photo-model-scan`, `photo-model-render`) carrying ids and a try number, and
   waits (`waiting-worker`); the worker writes its result once under guarded statements and never reads a photo or an
   evidence key (`apps/worker/src/photo-model-jobs.ts`). Revision 2 copies this pattern.
6. **Renders are 256 px and orthographic, six views, cameras known** (`render.py`, `renderManifest`, camera revision
   `gltf-six-v1`). Known cameras make a 2D box on a render mappable to mesh faces. Frames have **no** pose (section
   2.3), so a frame cannot be compared with the mesh geometrically; every frame comparison is a vision verdict that
   cites a frame number.
7. **Building blocks for T3 exist in TypeScript:** `frustumMesh` (round tube, from → to, two radii), `squareBarMesh`,
   `ringMesh` (torus arc) in `packages/scene-engine/src/blueprint/primitives.ts`; material presets including
   `metal_chrome` in `blueprint/materials.ts`; part-intersection checks in `packages/photo-model/src/checks/intersect.ts`.
8. **Consent** (`apps/api/src/users/consent.ts`): `OBJECT_CAPTURE_PURPOSE_VERSION = { SCAN_FRAMES: 1, PRODUCT_PHOTOS: 2 }`.
   No purpose key for building from scan frames was ever added.
9. **Blender on live.** OC-02 (`BLENDER_MODE: runner` in `infra/docker-compose.prod.yml`, commits 5194a857, 80a53914)
   is on `origin/main` as fetched here; OC-00 §9 still says Blender is off live. Whether the live server runs the
   runner was not verified from this worktree. Revision 2 treats Blender as possibly off (R6.4).
10. **Finding against rule 32 f: the photo build still uses the scan as its measurement.** `PhotoModelService.start`
    (`apps/api/src/photo-model/photo-model.service.ts`, comment step 5 "the product's newest root scan, whatever its
    status, is the run's measurement (D4)") selects the newest root `TIER3_VENDOR_SCAN` of the product and enrols the
    run with `scanAssetId`; the runner's `SCAN_MEASURE` step sends the worker job `photo-model-scan`
    (`apps/worker/src/photo-model/scan-source.ts`, `scan-measure.ts`), and the frame layer (`photo-model/frame.ts`)
    places bars on the scan's landmarks. Rule 32 f says a scan is not used as the photo build's measurement, so this
    link **must be cut** (enrol with `scanAssetId: null` always, or remove the step; the declared size alone then
    measures). This is a finding for the OC-10a owner, not changed here; it does not touch the refinement layer.
    No code feeds scan frames into a photo build today (no purpose key, R2.8; revision 1's C2 was never built), and
    no "build from photos" offer on a scan screen was built (revision 1's C1).

### R3. Principles

1. **The model locates and chooses from closed lists; code executes; code checks** (OC-00 §1). Claude never returns
   coordinates in 3D, geometry, code, colours or text that reaches a model.
2. **Never from zero.** Every operation edits the scan. A replaced part is fitted to the scan's own surviving
   geometry; its colour comes from the scan's own texture (R10).
3. **Rule 19 trace for every change:** the frame number(s) the model cites as showing the truth there, the scan region
   (face set) it acts on, and the declared size. A place no frame shows is never changed by an AI-directed operation;
   a side the closed-side record names (07e) is never changed at all (`ON_SUSPECT_SIDE`).
4. **Never blocking.** Every failure ends with the best accepted candidate, or the raw scan honestly labelled, in
   review as today.
5. **Rule 1:** no generative image-to-3D, no image generation, no texture synthesis, no frame pixels into a model.

### R4. Operations, in tiers

"Region" = a face set of the current candidate, made by code from the model's region answer (R5.3). "Frames" = the
numbers the model cited. Every op also passes the step checks of R6.2.

**T1 — deterministic clean-up.** The geometry decides what is removed or closed; the model at most confirms with a
frame. Runs first.

| Op | What code does | Trace | Op check | Refused when |
| --- | --- | --- | --- | --- |
| `remove_floor` (slice 1, `OC-11-floor-removal.md`; called `remove_floor_slab` in earlier drafts of this section) | Cuts every mesh at the measured slab top (`bisect_plane`), deletes everything below and the slab's loose remains (< 1 % of the surface, wholly below cut + 2 cm), closes the cut only along its own cross-section with flat caps coloured by `neighbour_colour`, and lowers the model to its real contacts. Detection (`fusedFloor` in analysis v2, layer evidence, plinth/rug/base-plate refusals) as slice 1 defines. | scan geometry (a thin, flat layer at the lowest level with air above) and the declared size; with frames, the model's `SURROUNDINGS_FUSED` + `FLOOR` confirms | slice 1's `assertFloorRemoval`: no fused floor in the child; watertight if the root was; surface removed ≤ 2.5 × the layer + 2 %; height = root − cut ± 3 mm; projected areas above the slab within 3 %; size vs declared | as slice 1 (cut height mismatch, off-plane loop, self-crossing outline, plinth or base plate) |
| `remove_wall_slab` | Same for a vertical sheet on one side | geometry + model `SURROUNDINGS_FUSED` + `WALL` with a frame | bounds move toward the declared size on that axis only | no frame cited; the side is the suspected closed side |
| `remove_piece` | Deletes a separate component | analysis (component list, new in analysis v3) + model `LEFTOVER_PIECE` with a frame; without AI only components ≤ 0.5 % of the area and ≥ 2 cm from the body | never the largest component; removed area = that component's measured area | the piece defines a bound and no frame is cited |
| `close_hole` | Closes a measured loop of any size with a patch relaxed to the ring (not a flat lid), one colour sampled from the scan texture around the ring | analysis loop + model `HOLE` + `CLOSE_OPENING` with a frame showing closed surface there | added area ≤ 1.3 × the loop's spanning area; patch inside the loop's bounding box + 1 cm | no frame; suspected side; loop is the open back or base (v2's `cap_back`/`cap_base` handle those) |
| `cap_tube_end` | Caps a small near-circular loop (≤ 6 cm, plane residual ≤ 2 mm) where a tube really ends | analysis loop + model `CAP_TUBE_END` with a frame | flat cap only, area ≤ 1.1 × loop area | the frame shows the tube continuing (that is T3) |
| v2's own strategy | `cap_back`, `fill_holes`, `cap_base` as built | as OC-07 | gate v2 | as OC-07 |

**T2 — AI-located local fixes.** The model names a region; code applies one bounded filter there.

| Op | What code does | Trace | Op check | Refused when |
| --- | --- | --- | --- | --- |
| `smooth_region` | Taubin smoothing of the region's vertices (volume-preserving), UVs untouched, so the scan's texture stays | model `MELTED_SURFACE` + region + a frame showing that surface smooth | each vertex moves ≤ min(1 cm, 1 % of the box diagonal); no self-intersection; faces outside the region unchanged | region > 15 % of the surface; part kind `HANDLE` or thin tube (that is T3) |
| `flatten_region` | Fits a plane to the region (RANSAC), projects vertices within 1.5 cm | model + a frame showing a flat panel (seat board, back panel) | residual after ≤ 2 mm; displacement cap as above | region not near-planar (fit inliers < 70 %) |
| `remove_membrane` | Deletes a one-layer sheet spanning between parts (typical of thin chair parts), then caps the cut edges along each part | model + a frame showing a gap there | only faces with both sides open to the outside; parts on both sides keep their surface | the sheet is the only surface of a part |

**T3 — part replacement (former part D).** The model names a damaged part and its kind; code fits a clean part to
the scan's own surviving geometry and swaps it in.

| Op | What code does | Trace | Op check | Refused when |
| --- | --- | --- | --- | --- |
| `replace_tube` (kinds `LEG`, `SLED_RUNNER`, `CANTILEVER_TUBE`, `STRETCHER`, `RAIL`, `ARM_TUBE`; shapes `ROUND_TUBE`, `SQUARE_TUBE`) | 1. Region from **at least two views** (prisms intersected, so hidden faces of the part are included). 2. Centreline: slice the region's surviving surface along its main axis, fit a circle (or square) per slice, keep slices with residual ≤ 2 mm, join centres into a polyline; bends become arcs. 3. Radius: median of the kept slices. 4. Build the tube in TypeScript with `frustumMesh`/`squareBarMesh` per straight run and `ringMesh` arcs per bend (R2.7). 5. Blender: delete the region's faces, append the tube, check the joins. | model `MELTED_SURFACE`/`MISSING_PART`/`SURROUNDINGS_FUSED` + part kind + frames showing the part; geometry from the scan's surviving sections | fit residual on kept slices ≤ 3 mm RMS; at least 40 % of the part's length has kept slices, and both ends are anchored on kept slices or a measured floor contact; each end meets the body with a gap ≤ 3 mm and penetrates ≤ one radius; no other part passed through (`intersect.ts`-style test); bounds within the declared size | no frame shows the part; a copy of a seen part would be placed where no frame shows one (no mirroring, rule 19); fewer than 40 % kept slices; more than one taper or a profile (turned leg); part outside the classes below |

T3 covers first: **cantilever and sled-base chairs** (sled runners, the cantilever bend, rear uprights), **four-leg
chairs** with straight round or square legs and stretchers, **tables** with straight legs. Refused: upholstered or soft
bodies (seat, back, cushions, sofas), turned or carved legs, bentwood with changing section, cane and weave, cabinet
bodies, lamps, anything whose main surface reflects, more than 6 replaced parts or more than 25 % of the surface in one
scan.

Material of a replaced part (R10): by default the **scan's own texture** on the part's kept slices — the median colour
of their texels, roughness from the class preset, no pattern. Chrome is the hard case: a scan's chrome texture is
mottled reflections, so the median is a dull grey. Whether a chrome part may take the `metal_chrome` preset when the
cited frames show chrome is owner question RQ2.

Not mapped to any op (reported and advised only): `BLURRY_TEXTURE`, `BAKED_HIGHLIGHT`, `BAKED_SHADOW`, `COLOUR_CAST`,
`DARK_SIDE`, `WRONG_PROPORTION`, `OPEN_BACK_VISIBLE` beyond v2's `cap_back`.

### R5. The closed answer (`refine-inspect-v1`)

One call kind, **INSPECT**, judges and locates in one answer. It is a new prompt in `capture-ai/refine-prompt.ts`,
schema in `capture-ai/refine-schema.ts` (zod, `.strict()` everywhere, unknown keys refused).

**R5.1 Inputs** (≤ 20 images, ≤ 12 MiB, as the judge): the scan's kept frames numbered 1–10 (first, cached block);
the current candidate's six views at **512 px** with a light 10 × 10 grid; one contact sheet (1536 × 1024) of the
root's six views; the declared size; the product category; for the second call on, the list of ops of the last step
with their ids. No product name or free text from the vendor.

**R5.2 Answer:**

```
{
  "schema": "refine-inspect-v1",
  "score": 0..100,                       // same rubric as the judge; recorded, never decides alone
  "productKind": "CANTILEVER_CHAIR" | "FOUR_LEG_CHAIR" | "TABLE" | "OTHER",
  "findings": [                          // at most 8, most serious first
    {
      "id": "f1".."f8",
      "code": <one of the 12 CAPTURE_FLAW_CODES>,
      "severity": "minor" | "major",
      "part": "FLOOR" | "WALL" | "DEBRIS" | "LEG" | "SLED_RUNNER" | "CANTILEVER_TUBE" | "STRETCHER" | "RAIL"
            | "ARM_TUBE" | "SEAT" | "BACK" | "ARM" | "TOP" | "PANEL" | "OTHER",
      "shape": "ROUND_TUBE" | "SQUARE_TUBE" | "FLAT" | "SOFT" | "OTHER",
      "regions": [ { "view": "front"|"back"|"left"|"right"|"top"|"bottom",
                     "box": [x0, y0, x1, y1] } ],   // 1..3, fractions 0..1 of that render, x0<x1, y0<y1
      "frames": [1..10],                 // 0..3 frame numbers that show the truth at this place
      "action": "REMOVE_SURROUNDINGS" | "REMOVE_PIECE" | "CLOSE_OPENING" | "CAP_TUBE_END" | "SMOOTH"
              | "FLATTEN" | "REMOVE_MEMBRANE" | "REPLACE_PART" | "NONE",
      "confidence": "HIGH" | "MEDIUM" | "LOW"
    }
  ],
  "previous": [ { "op": "o1".."o8", "verdict": "FIXED" | "NOT_FIXED" | "WORSE" } ]   // [] on the first call
}
```

No note, no text field, nothing about people, faces, signs or the premises (the judge's rule).

**R5.3 From answer to Blender ops (API, pure function `refinePlan`, versioned `plan-v1`).** A finding becomes an op
only when all hold:

- `(code, part, shape, action)` is a row of the mapping table in code (R4: e.g. `SURROUNDINGS_FUSED`+`FLOOR`+
  `REMOVE_SURROUNDINGS` → `remove_floor`; `MELTED_SURFACE`+`SLED_RUNNER`+`ROUND_TUBE`+`REPLACE_PART` →
  `replace_tube`); anything else is `NO_OP_FOR_FINDING`;
- `frames` is non-empty with numbers within the set (T1 `remove_floor` and tiny `remove_piece` are the only ops
  allowed without a frame, because geometry alone decides them);
- confidence `HIGH` (T1 also `MEDIUM`);
- the tier is switched on, and for T3 the product kind and part are in the T3 classes;
- the regions map, in the worker, to a face set of at least 20 faces visible in that view (a face-index render pass of
  the same camera), not on the suspected closed side; T3 needs two views whose prisms intersect in one 3D box.

At most 4 ops per step, one tier per step, in the order T1 → T3 → T2 (a replaced tube is not smoothed first). The
plan is stored with each op's finding id, cited frames and face-set hash.

### R6. The loop

**R6.1 Steps.**

1. **PREPARE (worker, no AI).** At the checkpoint, the worker makes the refined child and builds candidate c0 from
   the root: v2's own strategy, which with slice 1's flag includes `remove_floor` when analysis v2 reports a
   `fusedFloor` (slice 1 makes it exclusive; slice 2 lets the other T1 ops follow it in later steps), tiny debris.
   Renders c0 at 512 px, analyses it (analysis v3: v2 plus component and loop lists).
2. **INSPECT c0 (API).** Only when the AI layer is on, the uploader's consent holds at the judge's required version,
   and the frames have arrived (wait up to `CAPTURE_REFINE_EVIDENCE_WAIT_MINUTES`, default 8). Otherwise go to FINALISE
   with c0.
3. **PLAN (API, pure).** No op → FINALISE.
4. **APPLY (worker).** Applies the plan to the current candidate → c(n+1); runs the step checks (R6.2); renders.
   An op that fails its own check is dropped and the step re-applied once without it.
5. **INSPECT c(n+1).** The answer's `previous` verdicts and new findings decide acceptance (R6.3); then back to 3.
6. **FINALISE (worker).** The newest **accepted** candidate becomes the child's GLB, mobile GLB and USDZ, with
   `before` (root) and `after` manifests; the child goes to `ADMIN_REVIEW`. If no change at all was accepted, the
   child is `REJECTED` with code `REFINE_NOTHING_CHANGED` (or the run's end reason) and the root is what the vendor
   and the admin see, labelled as the uncorrected scan.

**R6.2 Step checks (worker, deterministic, measured on the candidate, never on what an op says about itself):**

- size: `validateGlb` with the declared size, and no axis further from the declared size than in the base candidate;
- bounds against the root: each axis within 2 cm of the root's, except where a removal op removed the extreme (then by
  that op's measured amount);
- watertightness and topology not worse than the base (`remove_floor` caps its own cut; `remove_membrane` caps its cut
  edges);
- no part through another (replaced parts against the body, BVH test as `intersect.ts`);
- faces outside the step's face sets unchanged: measured in Blender **before** any regrounding and before
  `normalizeGlb` (vertex hash per face outside the regions); a step that moves the whole model (`remove_floor` lowers
  it by the cut height) is measured instead as slice 1 does, by projected areas (top, front, side) outside the
  regions within 3 %;
- each op's own check of R4.

Frames cannot be compared geometrically (R2.6): "silhouette agreement with the frames" is the INSPECT verdict, not a
measurement.

**R6.3 Acceptance against judge noise (±7 points a call, section 2.1).** A step is accepted only when every op of it
has `previous` verdict `FIXED`, no new major finding lies in an op's region, the step checks passed, and the score did
not fall by more than 10. Otherwise the step is rejected and the next PLAN starts from the last accepted candidate; ops
of a rejected step are not proposed again for the same finding. A T3 step needs, in addition, a second INSPECT that
also says `FIXED` (two of two), because a replaced part is the largest change and one call's verdict is noisy. The
score is never compared across calls to pick a winner (rule 21).

**R6.4 Caps and failures.** Never a blocked vendor:

| Event | What happens | Vendor sees |
| --- | --- | --- |
| No fixable finding | FINALISE (c0 if PREPARE changed something; else child `REJECTED` `REFINE_NOTHING_CHANGED`) | refined model, or the raw scan with "nothing to correct was found" |
| Iteration cap (`CAPTURE_REFINE_MAX_STEPS`, 3 APPLY steps) | FINALISE with the last accepted | refined model |
| Per-scan cost cap reached (RQ1) or a budget ceiling | no further call; FINALISE | refined model as far as it got |
| Time budget (`CAPTURE_REFINE_DEADLINE_MINUTES`, 20 from child creation) | FINALISE | as above |
| Call failed (timeout, API error, malformed answer) | one retry as the judge (`JUDGE_MAX_ATTEMPTS` pattern), then FINALISE | as above |
| Consent missing, withdrawn, evidence gone or moved (re-check) | no further call; FINALISE (accepted ops stay: they hold no photo pixels) | as above |
| Frames never arrive | FINALISE with c0 after the evidence wait | deterministic result |
| Blender off | no child is made (today's `SKIPPED_BLENDER_UNAVAILABLE`) | raw scan, labelled "could not be corrected" |
| Worker job lost or Blender fails | one re-enqueue (photo-model `workerDeadlineEffect` pattern), then FINALISE the last accepted, or child `FAILED` if none exists | refined or raw, labelled |
| API down | worker sweep: a refine child still processing at deadline + 10 min is finalised from its last accepted candidate | as above |
| Admin approves or rejects the root during the run | the run ends (`ADMIN_DECIDED`), the child is `REJECTED` | admin's decision |

**R6.5 Time.** Measured anchors: checkpoint today 1–3 min Blender; a judgement call 20–60 s. Estimate per APPLY step
1–3 min (T3 more), per INSPECT 30–90 s, so 3 steps ≈ 10–15 min after upload, deadline 20 min. On the live server's
two cores Blender is one line shared with uploads and photo-model renders; refinement steps go on the photo-model
queue, behind asset jobs (OC-10a part 3c's "Blender line idle" rule), so a new upload is never queued behind a loop.

### R7. Where it runs (smallest wiring)

**R7.1 Lineage: root → exactly one refined child.** Iterations are not `assets_3d` rows; they are candidate files in
the review bucket (`review/refine/<childId>/<sha256>.glb` and their renders), private, purged with the run. One child
keeps every reader of R2.2 unchanged.

- New `REPAIR_ALGORITHM_VERSIONS` value `refine-v1` (`packages/jobs`). With refinement on, `enqueueScanChild` makes a
  `refine-v1` child **in place of** the v2 child (v2's strategy runs inside PREPARE), at the same point, before the
  root's USDZ, so the phone follows it (R2.3). With refinement off, nothing changes.
- The refine child is made **whatever v2's strategy says**: today `enqueueScanChild` returns early on strategy `none`
  (chair 2 before slice 1), and that early return must not apply to `refine-v1`, since INSPECT may still find faults.
  So every analysed root vendor scan gets a child, and a clean scan's child can end `REJECTED`
  `REFINE_NOTHING_CHANGED`.
- **Such a child must never read as "rejected" to the vendor** (rules 19, 22): the web page follows `list[0]`, the
  newest row, which would be that child, labelled "Reddedildi" with no preview. The vendor projection marks a child
  whose rejection code is a `REFINE_*` end reason (`refinement.state = 'RAW'`), and the web page and the phone skip it
  and show the root with `refine.nothing` or `refine.raw`; the admin sees it as the run's record. Such a child has no
  `reviewedAt`, so `sizeRecheckBlock`'s `CHILD_DECIDED` (approved or admin-reviewed only) does not block a later size
  re-check (verified, `apps/api/src/assets/size-recheck.ts`).
- The size check for partial scans (07b-1 D1) makes its child the same way: `refine-v1` when on; the `sizeCheck` mark
  ends when the child exists, as today.
- The closed-side record is copied to the child as today; it feeds `ON_SUSPECT_SIDE`.

**R7.2 Jobs.** `refine-prepare` (asset queue, enqueued by the worker at the checkpoint, like today's repair job),
`refine-apply` and `refine-finalise` (photo-model queue, enqueued by the API runner; payload: run id, step number,
try). The worker reads the plan from the step row and the candidate from the review bucket; it never reads a frame or
an evidence key. It writes once per step under a guard (run still waits for this step and try), as
`recordRenderResult`.

**R7.3 Data (additive migrations, each with a reviewed rollback; none run by this spec).**

- `capture_refine_runs`: `id`, `root_asset_id`, `child_asset_id` (unique), `input_hash`, unique (`root_asset_id`,
  `input_hash`); `evidence_id` (set null); `status` `PENDING|RUNNING|DONE|ENDED`; `end_reason` closed list (R6.4);
  `step`, `steps_applied`, `deadline_at`; worker columns (`worker_step`, `worker_try`, `worker_done`,
  `worker_failure_code`) and lease columns as `photo_model_runs`; `spent_micro_usd`; `base_sha256`,
  `accepted_sha256`; `mode` `WATCH|ENFORCED`; timestamps. Rollback: `DROP TABLE`.
- `capture_refine_steps`: `run_id`, `n` (unique together), `kind` `PREPARE|INSPECT|APPLY|FINALISE`, `in_sha256`,
  `out_sha256`, `answer` jsonb (INSPECT), `ops` jsonb (op, finding id, frames, face-set hash, parameters),
  `checks` jsonb, `verdict` `ACCEPTED|REJECTED|NONE`, `reject_code`, `ai_call_id`, timestamps. Rollback: `DROP TABLE`.
- The child's `repair_metadata.refine`: a summary the projections read (state, ops applied with tier, part, cited
  frames, end reason). Worker-written at FINALISE.
- AI feature `capture-refine` (own model setting `AI_CAPTURE_REFINE_MODEL`, own token cap and lease scope, ledger
  operation id `refine-<step id>`), inside the capture sub-budget. Revision 1 reused `capture-judge`; the loop is now
  the main spend and needs its own line on the costs page.
- Settings: worker `SCAN_REFINE_ENABLED` (false); API `CAPTURE_REFINE=off|watch|on` (off),
  `CAPTURE_REFINE_TIERS` (`T1`), `CAPTURE_REFINE_MAX_STEPS` (3), `CAPTURE_REFINE_DEADLINE_MINUTES` (20),
  `CAPTURE_REFINE_EVIDENCE_WAIT_MINUTES` (8), `CAPTURE_REFINE_SCAN_CAP_USD` (RQ1),
  `CAPTURE_REFINE_VENDOR_DAILY` (RQ1). `watch`: the loop runs and its candidate is kept for the admin to compare, but
  FINALISE uses the deterministic c0 (so AI-directed changes reach no vendor until trusted, R13).

**R7.4 The judge and the gate judge the final model.**

1. `judgeTarget`'s child wait becomes "while the lineage's refine run is active, up to its deadline + 10 min" in
   place of the fixed 20 min, so the root is not judged while it is being refined.
2. INSPECT calls are not `capture_judgements` rows: they never trigger `afterJudgement`, never count toward the
   judge's daily caps (10 per vendor, 3 per product), and never show the vendor advice.
3. After FINALISE the child is in `ADMIN_REVIEW` with `after` renders, so the existing AUTO judgement judges it and
   the gate (part A, unchanged rule) decides on **the final model**. Only when no child reached review (refinement
   off, Blender off, child rejected or failed) is the root judged, as today.
4. Gate WAITING (section 11, deviation 4) also holds while the lineage's refine run is active.
5. Later saving, not in slice 2: store the last accepted INSPECT as the child's AUTO judgement (−1 call).

**R7.5 Interactions.**

- **Evidence set:** read at every INSPECT through `judgeEvidence` and the uploader's grant (`uploaderConsentHolds`);
  a set that expired, was withdrawn or moved by a size re-check ends the AI steps.
- **Approval:** approving the child expires the root's evidence (as today); candidate files are purged with the run
  on approval, rejection or after 30 days.
- **Size re-check (rule 28 b):** makes a new root, which gets its own run; the old lineage's child counts as
  processing for `sizeRecheckBlock` (BUSY) while refining, as any processing version.
- **Publish lock:** a refining child is "in review" for `activate`'s count, as a v2 child is today.

### R8. Preview gating and the wait

- **Phone (status screen and AR).** The phone already follows the child (`repairFollowOf`) and opens AR only on a
  server USDZ of the shown version (`scanPreviewOf`). New: while the child's `refine` state is running, the status
  line is the refining sentence, not `status.CONVERTING`; when the child ends rejected or failed, the existing
  `rootInReview` fallback shows the root **with the raw-scan sentence**; the poll limit becomes deadline + 5 min
  (25 min) while a refine run is active.
- **Web model page.** The newest version is the child, so the page already shows `vendorModel.processing` while it
  runs. New: the root row is labelled "raw scan"; its 3D view is not offered while the run is active or a refined
  child is in review or live (rule 32 c); when there is none, the root is shown with the raw-scan sentence.
- **API.** The vendor projection gets `refinement: { state: 'RUNNING'|'REFINED'|'RAW', reason?: <closed code> }`,
  built from codes, never from stored text.

**Approved sentences re-checked under the new flow (rules 22, 29, 31):**

| Key | Still true? |
| --- | --- |
| `objectCapture.flow.noNeedToWait` | Yes: the vendor need not wait; the refined result is on the web later. |
| `objectCapture.flow.pollTimeout` ("10 dakika sonra kontrolü durdurduk…") | **No** once the limit is 25 min; needs a new text with the number as a parameter (draft below). |
| `objectCapture.flow.status.CONVERTING` ("Modelin dönüştürülüyor") | Not false, but not what happens; replaced by the refining line while the run is active. |
| `objectCapture.flow.tips.server` (unseen sides are guessed and may not be right) | Yes: the layer does not fix an unseen side. |
| `objectCapture.flow.tips.walk` ("tam tur gerekmez") | Yes, with the same caveat. |
| `objectCapture.hold.*`, `vendorModel.hold.*` | Yes: they now speak about the refined model. |
| `SIDE_NOT_SHOT`, advice sentences | Yes. |
| `USE_PHOTO_ROUTE` (shown on chair 2) | **Conflicts with rule 32 f** after a scan: it offers a photo model in place of the scan. First step (slice 2): the vendor projection drops it from a scan's advice (no call, no re-judge). The judge's prompt is changed later with its next planned version bump: `candidates(JUDGE_PROMPT_VERSION, …)` enrols per prompt version, so a bump on its own would likely re-judge every scan in review at 0.10–0.15 USD each (to verify before bumping). RQ7 asks where the photo route may still be named. |
| `objectCapture.flow.preview` ("Gerçek ölçekte önizle") | Yes. |

**New sentences (drafts; none shown before the owner reads them; held behind `CAPTURE_REFINE_SENTENCES_RELEASED`
on web and phone as the hold sentences were). Polite plural as the latest approved vendor sentences (rule 25 c).**

| Key (proposed) | Turkish | English |
| --- | --- | --- |
| phone `objectCapture.flow.refining`, web `vendorModel.refine.running` | Modeliniz tarama fotoğraflarıyla karşılaştırılıp düzeltiliyor. Bu 20 dakikaya kadar sürebilir. | Your model is being compared with the scan photos and corrected. This can take up to 20 minutes. |
| `…refine.done` | Taramanız fotoğraflarla karşılaştırıldı; düzeltilebilen hatalar düzeltildi. Hiçbir fotoğrafta görünmeyen yerler değiştirilmedi. | Your scan was compared with the photos, and the faults that could be corrected were corrected. Places no photo shows were not changed. |
| `…refine.nothing` | Taramada düzeltilebilecek bir hata bulunmadı. Gördüğünüz, yüklediğiniz taramanın kendisidir. | No fault that could be corrected was found in the scan. What you see is the scan you uploaded. |
| `…refine.raw` | Bu tarama otomatik olarak düzeltilemedi. Gördüğünüz, yüklediğiniz taramanın kendisidir. | This scan could not be corrected automatically. What you see is the scan you uploaded. |
| web `vendorModel.version.raw` | Ham tarama | Raw scan |
| phone `objectCapture.flow.pollTimeoutMinutes` | {{minutes}} dakika sonra kontrolü durdurduk. Modeli web panelinden takip edin. | We stopped checking after {{minutes}} minutes. Follow the model in the web panel. |

Admin lines (admins only; for his reading as in rule 29): "Düzeltme katmanı" / "Refinement layer"; one label per op
(e.g. "Zemin katmanı kaldırıldı" / "Floor layer removed", "Boru parçası yenilendi" / "Tube part replaced");
"Dayandığı fotoğraf: {{n}}" / "Based on photo {{n}}"; each end reason; "İzleme modu: AI düzeltmesi satıcıya
gösterilmedi" / "Watch mode: the AI correction was not shown to the vendor".

### R9. Cost (owner decision; options in RQ1)

Anchor: one judgement 0.10–0.15 USD measured (Opus 5.5: 4 USD/M input, 20 USD/M output; `ai-pricing.ts`). An INSPECT
call has the judge's shape: 10 frames ≈ 16 k tokens, six 512 px renders ≈ 2 k, the contact sheet ≈ 2 k, prompt ≈ 3 k
→ ≈ 23–25 k in, 1.5–2.5 k out → **0.12–0.15 USD uncached**. Frames can be a cached block (`AiClient` supports
`cache` on an image block): the first call pays ≈ +0.02 to write them, a later call within 5 minutes pays ≈ 0.003
for them instead of ≈ 0.065 → **≈ 0.07–0.09 USD**. A step of Blender work can exceed 5 minutes, so the uncached
figure is the planning figure.

| Scan | Calls | USD uncached | USD with cache hits |
| --- | --- | --- | --- |
| Nothing to fix | 1 INSPECT + 1 final judgement | 0.22–0.30 | 0.22–0.30 |
| Typical: 2 accepted steps | 3 INSPECT + 1 judgement | 0.46–0.60 | 0.32–0.45 |
| With one T3 step (2-of-2 vote) | 4 INSPECT + 1 judgement | 0.58–0.75 | 0.40–0.55 |
| Worst without a per-scan cap | 5 INSPECT + judgement + gate confirmation | 0.80–1.05 | — (a 1 USD per-scan cap, RQ1 a, stops the loop before the last step; the final judgement and the gate's confirmation are always allowed) |

Monthly (typical 0.50 uncached; lean 0.35):

| Scans a month | Standard (≈ 0.50) | Lean (≈ 0.35) | Worst case (1.00) |
| --- | --- | --- | --- |
| 100 | ≈ 50 USD | ≈ 35 | 100 |
| 500 | ≈ 250 | ≈ 175 | 500 |
| 2000 | ≈ 1000 | ≈ 700 | 2000 |

Against today's limits: the plan's Claude budget is 200 USD a month (OC-00 §2.1) and the per-vendor capture ceiling
`AI_CAPTURE_VENDOR_MONTHLY_BUDGET_USD` is 20 USD, i.e. about 40 typical refined scans per vendor per month. **500 scans
a month does not fit 200 USD on the standard loop; 2000 does not fit on any option.** Beyond the cap the layer degrades
to T1 only (no AI) with the final judgement, then to the raw scan, never blocking. No call is retried in a loop.

Trial spend for slices 2–4 on the owner's two chairs and a few more: about 10 USD (≈ 15 full runs). The trial cap is
50 USD (rule 24); the last recorded use was 23.72 USD before part A's confirming calls, so the ledger must be read
before any paid run (RQ8).

### R10. Consent

- **Covered by the current texts.** The layer sends the kept scan frames to Claude to find the faults and where they
  are; Renoda's code fixes them. Version 1 says the scan photos are used "to compare the product's 3D model with the
  product itself and to repair the model when needed"; the version 2 draft says "to compare … check it and repair
  faults in it" and "Claude … writes how the model could be corrected". Naming a region on a render of the model is
  within "how the model could be corrected". The loop runs only for an uploader at the judge's required version, re-
  checked at every call, as the judge.
- **A replaced part's colour.** Taken from the **scan's own texture** (already the model's surface, published with
  it today), never from frame pixels: no "piece of a photo passes into the model", so that version 2 bullet is not
  triggered. A preset (e.g. `metal_chrome`) chosen because a frame shows chrome carries no pixels either; it is a
  repair decision traced to a frame (RQ2). If frame pixels (a swatch) were ever placed on a refined scan, the text would
  need a sentence for it: the amended bullet speaks of "a model built from … scan photos", which a refined scan is not.
- **The 2026-11-16 amendment (rule 30 c, read in rule 31; commit d6579fbc) is not needed under rule 32 f.** Scan
  frames never feed a build; the layer uses them only to locate and check faults (covered by the unamended "compare …
  and repair" wording) and fixes from the scan's own geometry and texture. No code purpose key exists for building
  from scan photos. **All five amended sentences can be reverted** to their text before d6579fbc, in both languages:
  1. opening paragraph: drop "; when the scan does not come out well enough, the product's 3D model can also be built
     from these photos" (TR the matching clause);
  2. "Why", first bullet: "from the product photos or the scan photos" → "from the product photos";
  3. "Pieces that pass from a photo into the model": "built from product photos or scan photos" → "built from product
     photos";
  4. "Building the model with AI": drop "your scan photos when the model is built from them,";
  5. "How long it is kept": "the product photos or the scan photos they were built from" → "the product photos they
     were built from".
  None of the five is needed by the layer; keeping any of them would name a use the product does not have (purpose
  limitation, KVKK art. 4, GDPR art. 5(1)(b)). Recommended (RQ4 a): revert all five while the text is still with the
  lawyer; the owner reads the restored sentences first (rule 22: a change needs his reading), and the Drive copies are
  replaced. The other v2 changes (leave check, rule 25 a) are untouched.

### R11. What version 1 of the layer will not fix (to say plainly to the owner)

- **A side no frame saw:** chair 1's back and the hole on the back of its backrest, any sheet the phone closed
  (rule 27). The vendor gets `SIDE_NOT_SHOT` / re-shoot advice; the gate may hold it.
- **Texture faults:** blur (chair 2's top), baked highlight or shadow, colour cast, a dark side.
- **Chrome's look:** unless RQ2 a is chosen, a replaced chrome tube is a plain grey; reflections are the editor's
  (OC-03).
- **Soft shapes:** an upholstered seat or back that came out lumpy beyond a local smoothing; wrinkles under a seat when
  no frame shows the underside (chair 1).
- **Parts outside T3:** turned or carved legs, bentwood, cane, arms with a profile; a part no frame shows (no
  mirroring).
- **Wrong proportions or size:** reported; the size re-check (rule 28 b) is the tool.
- **Fine detail:** stitching, buttons, grain; smoothing can soften them, which is why its displacement is capped.

### R12. Slices (each behind its flag; order fixed by rule 32 e)

| Slice | Content | Flags | Acceptance (owner's chairs) |
| --- | --- | --- | --- |
| **1. Fused floor removal** (being built; `OC-11-floor-removal.md` rules) | `remove_floor`, a v2 repair strategy (exclusive), no AI; the result is a v2 child through today's lineage, renders and judge, so the gate already judges it. Slice 2 calls the same operation inside PREPARE; there is no second implementation. | `SCAN_REPAIR_FLOOR_REMOVAL=on` with `SCAN_REPAIR_VERSION=v2` | Chair 2: no fused floor detected in the child; slice 1's checks green (height = root − cut ± 3 mm, areas above the slab within 3 %); the height map's 219/239 cells with a lowest point under 2 cm fall to about the runners' footprint; the cut slices the runners' lowest 1–9 mm and leaves a flat ≈ 1.5 cm cap strip under each (slice 1 reports this; T3 in slice 3 replaces the runners); the owner looks at it in AR. A scan without a slab (the 2026-11-15 closed hallway chair, `owner-scan/`) comes out unchanged. |
| **2. The loop with T1, gate on the final model, preview gating** | refined child at the checkpoint; `refine-v1`; runs/steps tables; API runner; INSPECT schema and prompt; `refinePlan`; analysis v3 (components, loops); 512 px candidate renders; T1 ops; step checks; acceptance; failure table; R7.4 judge and gate changes; phone and web gating (including skipping a `REFINE_*` child); `USE_PHOTO_ROUTE` dropped from scan advice in the vendor projection (R8); new sentences behind their flag | `SCAN_REFINE_ENABLED`, `CAPTURE_REFINE` (`watch` first outside the test stack), `CAPTURE_REFINE_TIERS=T1` | Chair 2: INSPECT names `SURROUNDINGS_FUSED` bottom on c0 only if slice 1 left any; the re-inspect does not name it in 3 of 3 runs; every step check green; ≤ 0.60 USD and ≤ 20 min a run; the phone follows the child and AR opens its USDZ; the gate decides on the child's judgement. Forced failures (AI off, Blender off, no consent, frames late, API stopped) each end with the raw scan and the right sentence, none stranded. Chair 1: no op on the back (no frame); every applied op cites a frame. |
| **3. T3 part replacement** | centreline fitting, tube builder from blueprint primitives, Blender swap and join checks, 2-of-2 vote, material rule (RQ2) | `CAPTURE_REFINE_TIERS=T1,T3` | Chair 2: the sled runners and cantilever tube replaced where frames show them; fit residual ≤ 3 mm RMS on kept slices; radius within ±2 mm of the measured tube; joins gap ≤ 3 mm, no penetration into the seat; re-inspect `FIXED` 2 of 2; the owner accepts it in AR. Chair 1: rear legs replaced only if a frame shows them; otherwise untouched. |
| **4. T2 local fixes** | `smooth_region`, `flatten_region`, `remove_membrane` | `…TIERS=T1,T3,T2` | Chair 2: the `MELTED_SURFACE` right patch smoothed within the displacement cap and judged `FIXED`; no detail outside the region changed. Chair 1: under-seat wrinkles only where a frame shows the underside. |
| Later | the final judgement folded into the last INSPECT; frames picked by direction on the phone (revision 1 Q10); more T3 classes | | |

Trust before `on` outside the test stack: in `watch`, at least 20 refined scans compared by an admin with no AI-
directed change judged wrong; then `on`, with every fifth refined scan shown with its op list until 50.

### R13. Risks

- **A wrong region.** The model's box covers the wrong faces. Mitigation: visible-face mapping, step checks,
  re-inspect, watch mode, op list with cited frames for the admin. Residual: a plausible wrong fix the admin misses.
- **The model's frame citation cannot be verified by code.** Required, stored and shown, not proven.
- **Noise.** One call's verdict can be wrong; per-op `FIXED`, 2-of-2 for T3, and no score ranking reduce, not remove,
  it.
- **Blender capacity on live.** At 2000 scans a month (~66 a day) × ~10 min of Blender, about 11 hours a day on one
  line; uploads keep priority, refinement then finishes after its deadline with fewer steps.
- **The vendor waits longer** for the first model (≈ 10–20 min instead of ≈ 5).
- **Cost.** R9: beyond about 300–400 scans a month the 200 USD budget is exceeded.
- **Expectation.** The layer cannot fix chair 1's back or any blur; R11 must be said to the owner before slice 2.
- **Blender off on live** (R2.9 unverified): then the layer is idle there and every scan stays raw, labelled.

### R14. Open questions for the owner (recommended option first)

- **RQ1. How much may the layer spend per scan?** (a) *Recommended:* at most 1 USD a scan, usually 0.4–0.6; at most 10
  corrected scans a vendor a day; a monthly ceiling for the layer of 120 USD inside the 200; after that, cleaning
  without AI only; and the per-vendor capture ceiling (today 20 USD a month, about 40 corrected scans, reached in two
  days at 10 a day) raised to 50 USD. (b) Lean: at most 0.60 a scan, two correction rounds, the 20 USD vendor ceiling
  kept. (c) Generous: up to 1.50 a scan, four rounds, vendor ceiling 100 USD.
- **RQ2. A replaced chrome tube: what surface?** (a) *Recommended:* the chrome material from our list when a photo
  shows chrome (no photo pixels). (b) The scan's own colour, which comes out matte grey. (c) Do not replace chrome
  parts.
- **RQ3. When the layer could not correct a scan:** (a) *Recommended:* the vendor sees the uploaded scan with the
  sentence that it could not be corrected, and it goes to review as today (the score gate applies). (b) It waits for an
  admin before the vendor sees anything.
- **RQ4. The consent amendment of 2026-11-16 (building a model from scan photos):** under rule 32 f it is not needed.
  (a) *Recommended:* restore all five sentences to their earlier wording while the lawyer has the text (you read them
  first). (b) Leave it as it is.
- **RQ5. From when do AI corrections reach vendors?** (a) *Recommended:* at once on the test stack; elsewhere first in
  watch mode until 20 scans were checked by an admin with no wrong correction. (b) Everywhere at once.
- **RQ6. On the phone, how long does the status screen keep checking?** (a) *Recommended:* up to 25 minutes while it
  says the model is being corrected. (b) 10 minutes as today.
- **RQ7. Rule 32 f: a photo model is not offered in place of a scan. Where may the photo route still be named?**
  (a) *Recommended:* only before shooting, in the pre-check (rule 17: "this product will not scan well, use photos and
  video"); never in the advice after a scan. (b) Nowhere in the scan flow.
- **RQ8. May about 10 USD of the trial budget be spent on slices 2–4 on your chairs?** (a) *Recommended:* yes, after
  reading the ledger. (b) 5 USD, slice 2 only. (c) Nothing yet.

### R15. Code and document contradictions found for revision 2

1. The gate does not always judge "the root": it judges whichever version the AUTO judgement judged — the child when
   one is in review, the root when there is none (chair 2) or after the 20-minute child wait (R2.1).
2. OC-00 §9 says Blender is off on live; OC-02's runner is on `origin/main` (R2.9). Live state unverified.
3. OC-00 §10 row OC-11 and rule 30 b still describe the hybrid rebuild of rule 18 for object capture; rule 32 b
   supersedes them for object capture. The plan text was not changed here (this spec edits only itself).
4. Chair 2's vendor advice is `USE_PHOTO_ROUTE` (LEG): after a scan this offers a photo model as the scan's
   replacement, against rule 32 f (R8, RQ7).
4a. OC-10a's photo build takes the product's newest root scan as its measurement (R2.10), against rule 32 f; the link
   must be cut in OC-10a.
5. Chair 1's date: 2026-11-16 in section 1 and rule 30, 2026-11-15 in the revision-2 brief.
5a. Rule 32 d says "nothing else is added"; slice 1 adds flat caps along the cut's own cross-section (≈ 1.5 cm strips
   under the runners, coloured from the neighbouring faces) to keep the mesh closed. A small, seen-only-from-below
   addition the owner should be told about.
6. `objectCapture.flow.pollTimeout` names a fixed "10 dakika"; any longer wait makes it false (R8).
7. Renders are 256 px in code (section 2.5 item 1); INSPECT's regions need 512 px candidate renders (slice 2).
8. Section 2.3 and the consent text say "usually 8 to 12" photos; the phone keeps at most 10 (unchanged from
   revision 1, item 2.5.5).

---

*Revision 1 follows (2026-11-16, before rule 32). Part A and the verified facts of section 2 stay valid; the rest is
history and marked where superseded.*

## 1. Why

*Revision 1 text. The owner's later scan and rule 32 are in R1; "only part C aims at that" below is superseded: the
answer is now the refinement layer of section R.*

The owner scanned a real chair on the local test stack (2026-11-16). What happened, as reported to this spec:

- The scan passed the size check and went to `ADMIN_REVIEW` unchanged. Repair v2 chose strategy `none`: three
  boundary loops of 8 to 16 cm, none of them a base or an open back.
- The judge (`judge-v2`) ran 16 s later: score 48; HOLE (major), MELTED_SURFACE (major twice, minor once),
  BLURRY_TEXTURE, BAKED_HIGHLIGHT; advice RESHOOT_SIDE_PASS (BACK), ADD_CLOSEUP (LEG); the note says the back looks
  made up and the rear legs are melted.
- The phone reported no completed pass (43 shots), so the scan carries `CLOSED_SIDE_SUSPECTED` (07e).

The owner's expectation: the AI uses the frames taken during the capture to bring the product out properly; when the
score is low or a part is faulty according to the frames, it is fixed with headless Blender in the ways we specified.
He also chose: **a low score must not go to an admin**; the vendor gets the advice and shoots again.

Today nothing connects the judge's findings to a repair, and nothing rebuilds a wrong part from the frames.

**What this spec can and cannot promise.** A deterministic mesh operation can close an opening and delete a loose
piece. It cannot un-melt a leg, sharpen a texture, remove a baked highlight or replace a surface the reconstruction
made up (OC-00 §7 "Not possible here"). For the owner's chair, parts A and B below would have held the scan back and
told him to shoot the back; they would not have produced a good chair. Only part C (build the model from the frames)
aims at that, and whether it works for an upholstered chair is not measured yet.

## 2. Verified current state (code read 2026-11-16)

*Still valid; R2 adds what revision 2 depends on. 2.4 describes the photo-model route, which rule 32 f keeps apart from
object capture (its scan measurement is finding R2.10).*

### 2.1 What the judge returns

- Shape (`apps/api/src/capture-ai/judge-schema.ts`, `judge-schema-v1`): `score`, `layout`, `detail`, `materials`
  (whole numbers), `flaws[] { code, view, severity }`, `advice[] { code, part }`, `noteTr`. Lists are in
  `packages/scene-schema/src/captureAdvice.ts`: 12 flaw codes, views `front|back|left|right|top|bottom`, severity
  `minor|major`, 8 advice codes, 7 parts.
- **A flaw has no location beyond one of six views and no extent.** The view names follow the file's axes, not the
  product's sides (`judge-prompt.ts`, "How to read the renders"). So a flaw cannot be mapped to a place on the mesh.
- Images per call (`judge-images.ts`): a root gets up to 12 frames + 6 renders; a repair child up to 8 frames + 12
  renders (before and after); at most 20 images, 12 MiB of base64.
- One call, no retry on a bad answer, at most 2 billed attempts (`judge-rules.ts` `JUDGE_MAX_ATTEMPTS`). AUTO caps
  per UTC day: 10 per vendor, 3 per product. A scan over a cap is not judged that day.
- The judge only runs for a root vendor scan (or its repair child) in `ADMIN_REVIEW` that has a live evidence set
  whose uploader still holds a grantable consent (`judgeTarget`, `judgeEvidence`, `uploaderConsentHolds`). A scan
  without frames is never judged.
- A child is judged in one call with its root's renders; the root is then `SUPERSEDED`. The four scores are for the
  child. Root and child are never both scored, so there is no "which is better" today.
- The vendor sees advice and, only while `CAPTURE_JUDGE_BAND_LIMITS` is set, a three-step band
  (`judge-band.ts`, `judge-projection.ts`). The setting is empty by default. Nothing gates on it.
- Noise (`OC-08-results.md`): one call can be 7 points off its median, layout up to 10. Four synthetic cases only.

### 2.2 What the repair can do

- `apps/worker/src/repair/heuristic.ts` `selectStrategyV2`: `cap_back` (only when the scan aligns to the declared
  box and an open back is found), `fill_holes` (simple loops with diameter ≤ 5 cm and ≤ 5 % of the box diagonal,
  plane residual ≤ 2 mm, total new area ≤ 5 % of the surface), `cap_base` (flat floor-level loop).
- Large openings that are not the back are listed in `analysis.unsupported` and skipped
  (`OPEN_FACE_UNSUPPORTED`). OC-07's 07b-2 (open sides, top), 07c (fused surroundings, debris) and 07d (mirroring,
  light) are outlines only.
- `analyse.py` reports loops (centroid, diameter, perimeter, area, plane residual) and a component **count**; it
  does not list components. There is no operation that removes a loose piece.
- Gate `assertRepairQualityV2`: topology not worse, source surface kept, bounds toward the declared size, added area
  within the panels' allowance, boundary reduced. Measured on analyses before and after, never on what the repair
  says about itself.
- The closed-side flag (`repair/closed-side.ts`) repairs nothing. Its file signals need a mesh with **zero** boundary
  edges, so on a scan with openings only the phone's fact can raise it, and then the side is unknown.
- The worker cannot call Claude; Claude calls run only in the API (OC-00 §9). The API already hands jobs to the
  worker for photo-model runs (`photo_model_runs.worker_*` columns).
- With `BLENDER_MODE=off` the checkpoint is skipped (`SKIPPED_BLENDER_UNAVAILABLE`): no analysis, no renders, no
  repair, and therefore no judgement (the judge needs the `before` manifest).

### 2.3 Evidence per scan

- Phone (`apps/mobile/modules/capabilities/ios/ObjectCaptureEvidence.swift`): the capture's images are cut into
  **10** equal runs in capture order; from each run the sharpest of 8 candidates (Laplacian variance at 320 px) is
  kept, at most 1600 px on the long side, JPEG q0.9, ≤ 2 MiB. So a scan yields **at most 10 frames**, spread over
  time, chosen for sharpness, **not for viewpoint**.
- Server (`capture-evidence/evidence-frames.ts`): re-encoded to at most **1280 px**, q85, EXIF removed. A set holds
  at most 12 frames. Stored per frame: width, height, bytes, sha256. Purpose `SCAN_FRAMES`, `slots = []`.
- **No camera pose, direction or order-in-orbit is recorded or sent.** `captureFacts`
  (`apps/mobile/src/objectCapture/captureFacts.ts`) carries only: a pass completed or not, shots taken, passes begun
  and completed. Nothing in the native module asks `PhotogrammetrySession` for poses.
- Retention: deleted when the model is approved, or after 30 days; a withdrawn consent ends the set at once. Every
  step below must therefore run before approval, and a held scan loses its frames after 30 days.
- The evidence upload follows the model upload and may arrive minutes later, or never (no consent, retries for up to
  7 days on the phone).

### 2.4 What the photo-model builder needs

- A `PRODUCT_PHOTOS` evidence set of the product (2048 px, each photo with a slot), holding at least `FRONT`, one
  diagonal and `SIDE` (`CAPTURE_PHOTO_REQUIRED`); the declared size; the uploader's and the starter's consent at
  text version 2; a vendor named in `PHOTO_MODEL_VENDOR_IDS`; `PHOTO_MODEL_ENABLED`
  (`apps/api/src/photo-model/photo-model.service.ts` `start`).
- The run is started by the vendor, shows versions to the vendor, and a version becomes an asset
  (`TIER3_PHOTO_MODEL`, `ADMIN_REVIEW`) only when the vendor accepts it. The judge does not rank versions (rule 21).
- **The scan is already used as a measurement.** `start` records the product's newest root scan
  (`scan_asset_id`, whatever its status); the worker measures it from the raw file
  (`apps/worker/src/photo-model/scan-source.ts`, `scan-measure.ts`: yaw-free size comparison, feet, floor contacts,
  slices) and the frame layer (`apps/api/src/photo-model/frame.ts`) places bars on those landmarks. Rule 18's first
  half is built inside OC-10a.
- **The builder is TypeScript, not Blender**: `@keyif/photo-model` `buildPhotoModelGlb` over
  `packages/scene-engine/src/blueprint`. Blender only renders the result.
- Vocabulary (`blueprint/contracts.ts`): axis-aligned boxes (edge bevel ≤ 8 cm), cylinders and square bars in any
  direction with a taper, door and drawer grids with handles and recesses, rings (torus arcs, also oval), flat round
  or oval panels filled solid (with a dome), with cords or woven.
- Measured cost (OC-10a part 0, Opus 5.5): a first model 0.11 to 0.31 USD without a frame layer, 0.7 to 1.0 with
  one; a correction round 0.46 to 0.66. Worst case of one call 1.04 USD.

### 2.5 Where the documents and the code disagree

1. `OC-08-capture-ai.md` (line 682) and `OC-08-results.md` say the judged views are rendered at 512 px in
   production. The code renders 256 px: `renderManifestSchema` fixes `width` and `height` to the literal 256
   (`repair/contracts.ts`), `renderManifest` writes 256 (`pipeline.ts`), `renderScan` passes no size and `render.py`
   defaults to 256.
2. OC-00 rule 11 ("an AI judgement never rejects a model; it stays with an admin"), `OC-08-results.md` ("never an
   automatic threshold") and the comment in `judge-band.ts` ("a band never decides anything") contradict the owner's
   new choice. Part A needs a new plan rule that replaces rule 11's second half.
3. The OC-11 row of OC-00 lists "rings, woven panels" and "a poor scan used as a measurement" as work to do. Rings,
   cords and woven round panels exist (`contracts.ts`, "added … (OC-11)"), and the scan measurement and the frame
   layer are built (2.4). What is still missing is listed in part C.
4. OC-00 rule 27 says the phone sends "if iOS gives them, the camera directions". `captureFacts` has none.
5. OC-00 §9 is stale in two lines: the phone no longer deletes all frames, and a partial scan does reach repair
   (`partialScanChild`). OC-00 §3 and several texts say "8 to 12 frames"; the phone keeps at most 10.
6. The read-only fixture `~/.claude/jobs/68d19766/tmp/owner-scan/` is the **2026-11-15** hallway chair
   (`OC-07-eval.md` "Case 2026-11-15"): a closed mesh with 0 boundary edges and no loops, with **no frames** and no
   judgement. It is not the 2026-11-16 scan of section 1 (three loops, score 48). See 8.3.
7. The brief for this spec names a per-product ceiling of 3 USD on the test stack. The code's default
   `PHOTO_MODEL_PRODUCT_BUDGET_USD` is 6 and OC-00 rule 26 names a capture ceiling of 5 USD there. The test stack's
   settings are outside this worktree and were not read; the cost section uses 3 USD as given.

## 3. Design

*Revision 1. Part A stays valid (built: section 11; R7.4 moves it to the final model). Parts B, C0, C and D are
superseded by section R (R0).*

Four parts, each behind its own setting and shippable alone. Recommended order: **A, B, C0 (a measurement), C, D**.
A is the owner's explicit choice and needs no new model call. B is small but helps only locally damaged scans. C is
the only part that can turn a poor scan into a good model, and it must be measured before it is wired in.

### Part A — Score gate (a low-judged scan is held back from the admin queue)

**Decision: no new asset status.** `AssetStatus` (`PENDING … ADMIN_REVIEW, VALIDATED, REJECTED, FAILED`) is read by
the worker, the API, three clients and the OpenAPI schema; the judge itself needs `ADMIN_REVIEW` to run and an
admin's approval claims rows in `ADMIN_REVIEW`. A held scan therefore stays `ADMIN_REVIEW` and gets a **hold**, a
row in a new table keyed by the lineage's root scan. The admin's default list leaves held lineages out.

| Option | Gain | Cost |
| --- | --- | --- |
| Hold row beside `ADMIN_REVIEW` (chosen) | Worker and enum untouched; pulling in = ending the hold; rollback = switch off | Every reader of "in review" must know the hold (admin list, vendor projections, phone) |
| New status `NEEDS_RESHOOT` | The state is in one column | Enum migration, every `switch` in worker, API, web, phone; the judge and approve rules must accept two statuses; rollback needs a data migration |
| `REJECTED` with a reason | Nothing new | It is a rejection by AI, which rule 11 forbade; an admin cannot approve it without a new path; the vendor reads "rejected" |

**The rule (`gate-v1`, a pure function in `capture-ai/review-gate.ts`).** Input: the newest DONE judgement of the
lineage. Structural flaws are `HOLE`, `MISSING_PART`, `MELTED_SURFACE`, `SURROUNDINGS_FUSED`, `OPEN_BACK_VISIBLE`,
`WRONG_PROPORTION`.

- `score < 43` and at least one major structural flaw: **hold**.
- `score` 43 to 56 and at least one major structural flaw: ask for one **confirming judgement** (a second row,
  trigger `CONFIRM`, same inputs). Hold when the mean of the two scores is under 50 and the second also names a
  major structural flaw; otherwise open.
- Anything else: **open** (goes to the admin as today).

Why this shape: the judge's own prompt defines "below 50" as not usable; one call is up to 7 points off its median
(2.1), so a single call near the line is not trusted; a low score caused only by texture or light (blur, baked
highlight) is not held, because a new shoot in the same shop will rarely change it. The owner's chair (48, major
HOLE and MELTED_SURFACE) gets a confirming call and is held if that call agrees. 50 and the band 43 to 56 are a
conservative start, not a calibration: the 50 scans owed by rule 11 are not there.

**Never blocking.** The gate has three answers for the admin list: `OPEN`, `WAITING`, `HELD`.

- `HELD` only from a stored hold row.
- `WAITING` only while all of these are true: the gate is on, the judge's gate is `ON`, the scan is a root vendor
  scan whose uploader holds the consent (so frames are expected), no judgement of the lineage is terminal, and the
  scan reached `ADMIN_REVIEW` less than 15 minutes ago (or a judgement row is claimed and not older than its lease).
- Everything else is `OPEN`: judge off, budget at a ceiling, daily cap reached, no frames, no consent, judgement
  FAILED or SKIPPED, Blender off, 15 minutes over. An unjudged scan reaches the admin with the existing "not judged"
  state. A cap or an outage can therefore let a poor scan through; it can never strand a scan.

**Modes** (`CAPTURE_REVIEW_GATE=off|shadow|on`, default `off`). In `shadow` the hold row is written with
`mode = SHADOW`, nothing is hidden and nothing changes for the vendor; the admin detail shows "would have been
held". In `on` the row hides the lineage and the vendor is told.

**What the vendor sees** (web model page, phone status screen): in place of "waiting for our team", the hold
sentence (7.1), the judge's advice as today, and a "shoot again" button that opens the scan for the same product. A
new scan is a new root; the held one stays held and is shown as an earlier attempt. While `WAITING`, the existing
"being checked, you need not wait" state is shown.

**What the admin sees:** the default list shows `OPEN` only. Two more filters: "Held by the AI check" (count in the
tab) and "Being checked". A held scan's detail page is the normal review page plus the rule's inputs (both scores,
the flaws that counted, the rule version). **Pull in:** `POST /admin/assets/:id/release-hold` ends the hold with an
audit row; the scan is then an ordinary review item. Approving or rejecting a held scan directly from its detail
page is also allowed and ends the hold in the same transaction.

**Vendor objection.** Not in the first version (owner's choice: a low score does not go to an admin). The risk is a
false hold nobody looks at; question Q2 offers a "send to the team anyway" button, once per product.

**How the threshold is measured before it is trusted.**

1. Shadow in every environment first; on the test stack the owner may switch to `on` at once (Q1).
2. For every shadow hold an admin decides the scan as usual. Recorded per hold: approved or rejected, and the two
   scores. The admin costs page gets one line: holds, of which approved.
3. Trust rule: `on` in production only after at least 30 judged scans with an admin decision, of which at least 8
   shadow holds, with **no** approved scan among the holds. One approved hold: raise nothing, lower the line by 5
   and count again. The opposite error (rejected scans the gate let through) is reported but does not block: those
   are today's behaviour.
4. After `on`, an admin still reviews a sample: every fifth hold is shown in the default list marked "sample"
   (`sampled = true` on the hold row) until 50 holds are decided.

### Part B — Judge-directed repair with deterministic operations

*Superseded by R4–R6 (its hole and piece operations are T1 ops of the loop; its strategy call is INSPECT).*

**The problem with "the judge names the fault's place".** A flaw is a code and one of six small orthographic views
whose names do not match the product's sides (2.1). A model cannot give usable coordinates from that, and asking it
for coordinates would be asking it to invent them. But the worker already **measures** every opening and every
loose piece. What it lacks is permission: is this opening a fault, or is it the product (a gap between slats, a
handle cut-out, an open shelf)? The frames answer exactly that.

**So the direction is reversed: code proposes, the model permits, code executes.**

1. **Candidates (worker, at the checkpoint, analysis v3).** `analyse.py` additionally lists
   - `HOLE` candidates: simple loops that v2 leaves alone, with diameter ≤ 25 cm and ≤ 20 % of the box diagonal;
   - `PIECE` candidates: connected components other than the largest, each with ≤ 5 % of the total area;
   - at most 8 candidates, largest first; the rest are counted and left alone.
   For each candidate the worker renders one 512 px picture from a camera on the candidate's own normal (for a
   piece: from the nearest of the six directions), with the candidate outlined and its number drawn, and stores it
   in the review bucket beside the `before` set.
2. **Strategy call (API, one per root scan and analysis hash).** A runner built like the judge's
   (`capture-ai/capture-strategy.*`) sends the frames (up to 10), the six `before` renders and the candidate
   pictures, and gets a closed answer: per candidate id `{ verdict: CLOSE | REMOVE | KEEP | UNSURE,
   photo: <number of the reference photo that shows this place> | null }`. No free text, no coordinates, no new
   candidates. `CLOSE` is valid only for a hole, `REMOVE` only for a piece.
3. **Directives (API, pure function).** A candidate becomes a directive only when the verdict is `CLOSE` or
   `REMOVE` **and** `photo` is not null. A place no frame shows is never touched (rule 19). A hole on a side the
   closed-side record names is refused too (`ON_SUSPECT_SIDE`): closing a hole in a made-up surface decorates it.
4. **Repair (worker, `repair-asset` with `algorithmVersion: 'directed-v1'`).** The job carries the directives. It
   first applies v2's own operations, then:
   - `fill_hole`: closes the named loop with a triangulated patch refined to the neighbouring edge length and
     relaxed once, so that a curved surface is not closed with a flat lid; plane residual up to 15 % of the
     diameter is accepted. The patch takes one flat colour sampled from the faces around it (`neighbour_colour`,
     as the back panel does). No texture is synthesised.
   - `remove_piece`: deletes the named component.
   New faces are recorded per directive (count, area); the asset is marked as holding guessed faces, as a capped
   back is today.
5. **Gate v3** (`assertRepairQualityDirected`): v2's rules, with two changes. Removing a named piece may lower the
   triangle count and the area by exactly that piece's (measured before). Each fill may add at most 1.3 × the
   loop's area. In addition: the bounds change by no more than 1 cm unless a removed piece defined them; no
   directive may be half done (the loop is gone, or the child is rejected).
6. **Scoring the child against the same frames.** The child is judged as today (before and after in one call). The
   judge's answer gets one more closed field for a child, `repairEffect: BETTER | SAME | WORSE` (prompt `judge-v3`,
   schema `judge-schema-v2`). A pairwise answer inside one call is used instead of comparing two absolute scores
   from two calls, because the score's noise (±7) is larger than what a closed hole is worth.
   - `BETTER` or `SAME`: the child goes forward (it is what the vendor and the admin see first, rule 28 a).
   - `WORSE`, or the child fails gate v3: the root goes forward, the child is kept as rejected with the reason.
   Part A's gate then applies to whichever went forward.

**Order of calls.** The strategy call runs **before** the first judgement when candidates exist, so a scan costs one
strategy call and one child judgement, not a root judgement, a strategy call and a child judgement. The judge
already waits for a processing child (up to 20 minutes). A scan without candidates makes no strategy call.

**What B fixes and what it does not.**

| Finding | B |
| --- | --- |
| Opening up to 25 cm on a side the frames show closed | closed, flat colour, marked as guessed |
| Loose fragment near the model | removed |
| Open back, open base, small flat holes | as v2 today |
| Open side or top larger than 25 cm | not here (07b-2) |
| Floor or wall fused to the model | no: it is connected to the product (07c) |
| Melted legs, edges, handles | **no**. Geometry is wrong, not missing |
| Side made up by the reconstruction | **no**. Flagged (07e), never repaired |
| Blurred texture, baked highlight or shadow, colour cast | **no** (OC-00 §7; 07d is undesigned) |

On the owner's chair of section 1, B would at best close the three openings, and only where a frame shows that
place; the note says the hole is on the back, which was not shot, so the likely result is "no directive" and the
scan is held by A with the same advice. B is worth building for scans that are good except for local damage; it is
not the answer to that chair.

### Part C0 — Measurement before part C (no product code)

*Cancelled (rule 32 e); its 5 USD approval is not reused.*

A read-only run with the existing spike tooling (`apps/api/test/live/capture/`, `apps/worker/src/photo-model/cli.ts`)
on the owner's real scans, at most 5 USD:

1. Take the kept frames of at least 5 real scans (8.3). Classify each frame into a photo slot with the pre-check's
   classifier (`precheck-schema.ts` `photoSlots`). Record: does the set hold FRONT, a diagonal and SIDE?
2. Build a first model from those frames with the scan as measurement. Record the code checks, and the owner looks
   at each beside the scan and says which he would publish.
3. Repeat for the same products with real product photos (2048 px, shot for the purpose).

C is wired in only for what this run supports. If scan frames fail the slot rule or give visibly worse models than
product photos, C asks the vendor for the missing photos instead of using the frames alone.

### Part C — Rebuild from frames (the hybrid of rule 18)

*Superseded (rules 32 b and 32 f): no rebuild from zero, scan frames never feed a photo build, no photo model offered
in place of a scan. C1, C2, C3 and the vocabulary list are kept as history; the vocabulary additions may still serve the
photo/video workflow on its own.*

What rule 18 asks is mostly present (2.4). Missing are the link from a held scan, the frames as input, and the
builder's reach.

**C1 — From a held scan to a build (small).** When a scan is held by A, or the judge advises `USE_PHOTO_ROUTE`, the
vendor's screen offers "build the model from photos" for that product. It opens the existing photo-model page; the
run takes the held scan as its measurement (already so: the newest root scan, whatever its status). No new model
call. Works today for vendors who then upload product photos.

**C2 — The scan's frames as the photo set (after C0).** A derived `PRODUCT_PHOTOS` set is made from the scan's
frames: one cheap classification call names each frame's slot; frames are copied (not moved) into a new set of the
product with those slots and the same uploader and consent version. The photo-model code stays as it is: it sees a
normal photo set. If a required slot is missing, the vendor is told which view to add, and the added photos join
the same set (the existing "photos added" round). Limits to state plainly:

- Frames are 1280 px, not 2048: a fabric swatch cut from them is coarser. The check on texture scale against the
  swatch (rule 19) may fail more often; a failed check falls back to a plain colour, never to a made-up pattern.
- Frames are taken close, from above, mid-orbit. A straight front photo is unlikely, so the rectified front picture
  (`frontPhoto`) will usually be refused by `PHOTO_NOT_FRONTAL`; doors and drawers then carry no photo.
- Frames are picked for sharpness in time order (2.3). On a full orbit ten of them probably cover front, diagonals
  and a side; on a scan that never went behind there is no back; nothing guarantees any view. **Picking by
  viewpoint needs camera poses**, which the phone does not record. `PhotogrammetrySession` can return the poses of
  its input images after reconstruction on recent iOS; that is not used and not verified on a device. A device
  spike (half a day) decides whether the phone can pick frames by direction (front, ±45°, 90°, back, one from
  above) and send each frame's direction, which would also replace the classification call.

**C3 — Which model goes forward.** The built model follows OC-10a unchanged: the vendor accepts a version, it
becomes a `TIER3_PHOTO_MODEL` asset in `ADMIN_REVIEW`. The held scan stays held. So "the best one goes forward" is
decided by the vendor's acceptance and the code checks (rule 21), and by the admin, who sees on the photo model's
review page that a held scan of the same product exists, with a link. **An automatic choice by the judge between a
scan and a built model is not in this version**: the judge's prompt and renders are made for scans, its scores do
not rank built versions (rule 21, chair v5 to v7), and a clean but generic built model against a faithful but
damaged scan is exactly the comparison nobody has measured. What it would need is in section 10.

**What the vocabulary lacks for typical products** (checked against `blueprint/contracts.ts`):

| Missing | Products that need it | Note |
| --- | --- | --- |
| A box that leans (rotation about one axis) | reclined backrest, slanted seat, lectern top, slanted shelf | boxes are `min`/`max` only |
| Curved band: a slab bent along an arc | curved backrest, tub chair, round apron of a table, curved headboard | a ring is a tube, not a slab |
| Rectangular cords, woven and **perforated** panels | cane doors, rattan sides, slatted or punched metal fronts | panels are round or oval; no perforated fill |
| Rounded volumes: crowned rectangular cushion, capsule, ellipsoid | sofa and chair cushions, arm rolls, poufs, bolsters | a dome exists only on a round solid panel; bevel ≤ 8 cm |
| Profiles: a leg with more than one taper, an outline extruded | turned legs, shaped table tops, arched headboards | cylinders have one taper |

Each addition is a primitive in `scene-engine/blueprint`, its description in `draft.ts`, and its checks in
`packages/photo-model/src/checks` (no part through another, supported, inside the box) before the model may use it.
Proposed first: the leaning box and the curved band, because the owner's test products are chairs (Q7).

### Part D — Per-part repair (keep the scanned seat, rebuild the melted legs)

*Superseded by tier T3 (R4): now in scope (rule 32 b), fitted to the scan's own geometry rather than to OC-10a's frame
layer, which rule 32 f keeps out of object capture.*

**Assessment: feasible for one narrow class, not now.**

The class: a product that stands on separate legs under a roughly horizontal underside (chairs, tables, sofas and
cabinets on legs). For it most pieces exist: `scan-measure.ts` already finds the feet and the slices under the
seat; the frame layer already places bars on those landmarks from the photos; cylinders are in the vocabulary.

What is missing:

1. A cut: remove the scan's geometry below the underside plane and close the cut (a planar bisect with a cap;
   deterministic, with a guard that the cut crosses only leg-sized patches).
2. A merge: built legs and scanned body in one GLB, with a join check (each leg ends on the body, none passes
   through it) and a material for the legs chosen from the frames, a plain colour or preset.
3. A decision per leg from the frames: built only when a frame shows that leg. On a scan that never went behind,
   the rear legs are in no frame. Mirroring the front legs to the back is a symmetry code would add (rule 19): it
   is allowed only when a frame shows the rear legs are like the front ones, otherwise the model is refused for
   publication and the vendor is asked for the missing side.
4. A measurement that the mixed model is better than both the scan and a fully built model, on real products.

Outside this class (melted handles, melted edges, a made-up back) there is no reliable way to say where the part
ends on the mesh; that needs segmentation, which this stack does not have and Claude cannot give in coordinates.

D reuses B's job and gate and C's frame layer, so it comes after both and after C0.

## 4. Owner rule 19 — no invented detail

*Rows B, C2, C vocabulary and D are superseded by the trace and check columns of R4.*

Every part of a model must trace back to a frame, the scan or the stated size, and every layer is checked
automatically before its output is used.

| Part | What is added to a model | Traced to | Automatic check before use | Refused |
| --- | --- | --- | --- | --- |
| A | nothing | — | the rule is a pure function of stored judgements; fail-open | — |
| B `fill_hole` | a patch over a measured opening | the scan's own boundary (shape), the frame the model cited (that the place is closed), neighbouring faces (colour) | candidate guards; `photo` not null; not on a suspected side; gate v3; child judged with before and after | a hole no frame shows; a hole on a suspected side; a patch over 1.3 × the loop's area; a child the judge calls WORSE |
| B `remove_piece` | nothing (removal) | the scan (a separate component), the frames (it is not the product) | ≤ 5 % of area, never the largest; gate v3 | a piece that is connected; a piece that defines the product's size unless named |
| C2 | a built model | frames (parts, colours, swatches), the scan (size, feet, slices), the declared size | OC-10a's checks unchanged: size against the scan, frame paths, parts not through each other, texture against the swatch | a frame set without the required views; a swatch that fails its check (plain colour instead); a front picture from a slanted photo |
| C vocabulary | new kinds of part | the photos, as every part | each primitive ships with its geometry checks; none is offered to the model before | — |
| D | built legs under a scanned body | frames (each leg seen), the scan (foot positions), the size | cut guard, join check, per-leg "seen in a frame" | a leg no frame shows; mirrored legs without a frame showing them |

A guessed face (B's patches, as v2's panels) is marked on the asset and named to the admin. Nothing in this spec
synthesises a texture, a pattern or a surface that was not seen; where that would be needed, the answer is a new
shoot (A) or a built part in a plain colour.

## 5. Consent and privacy

*Superseded by R10 for B, C and D. The C2 analysis below led to the amendment of rule 30 c, which R10 recommends
reverting.*

Read: `packages/legal/documents/object_capture/{tr,en}/v1.md`, `v2.md`; `apps/api/src/users/consent.ts`
(`OBJECT_CAPTURE_PURPOSE_VERSION = { SCAN_FRAMES: 1, PRODUCT_PHOTOS: 2 }`).

- **A** uses only the judgement. Covered by version 1 ("to check the model against the photos… and to advise you").
- **B** sends the scan frames to Claude to decide a repair. Covered by version 1 ("to repair errors in the model";
  "Claude… writes how the model could be fixed") and by version 2 ("check it and repair faults in it"). The
  candidate pictures are renders of the model, not photos. The answer is closed codes and numbers only, so nothing
  personal can be stored from it.
- **C1** uses product photos as today (version 2).
- **C2 is not covered by the current version 2 draft.** The text ties each kind of photo to one use. These
  sentences would have to change, in both languages:
  1. Opening paragraph, EN: "The scan photos are used to compare the model with the product itself and to repair it
     when needed. The product photos are used to build the product's 3D model." TR: "Tarama fotoğraflarıyla model
     ürünün kendisiyle karşılaştırılır ve gerekirse onarılır. Ürün fotoğraflarından ise ürünün 3B modeli kurulur."
     It must say that the scan photos may also be used to build the model when the scan itself is not good enough.
  2. "Why", first line, EN: "to build the product's 3D model from the product photos…" TR: "ürün fotoğraflarından
     ürünün 3B modelini kurmak…" → from the product photos or the scan photos.
  3. "Pieces that pass from a photo into the model", EN: "in a model built from product photos, small pieces of
     surface taken from your photos…" TR: "ürün fotoğraflarından kurulan modelde…" → also scan photos. This is the
     material one: a piece of a scan photo would become public with the model.
  4. "Building the model with AI", EN: "your product photos, the sizes you entered… are sent to… Claude." TR: "ürün
     fotoğrafların, girdiğin ölçüler…" → also the scan photos.
  5. "How long it is kept": "model attempts… are deleted together with the product photos they were built from" →
     or the scan photos they were built from.
  Because of sentence 3 this is a material change. The lawyer has version 2 now; either the draft is amended before
  it is released (as rule 25 did for the leave check) or C2 waits for a version 3 (Q6). In code, building from scan
  frames needs its own purpose key with the version that holds the amended text; a set uploaded under an earlier
  grant is never used for building.
- **D** places built parts in a repaired scan with a colour read from scan photos. "Repair" covers the act; if a
  swatch (a piece of a photo) is ever used on such a part, sentence 3 applies.
- Unchanged for all parts: private storage, EXIF removed, 30 days or approval, withdrawal ends the set at once; the
  uploader's grant is re-checked at every use (`uploaderConsentHolds`). Both texts are drafts and cannot be granted
  in production, so every part that reads frames is dark there until a text is released, exactly as the judge is.
- New prompts keep the judge's rule: nothing about people, faces, signs or the premises in any answer.

## 6. Cost per scan

*Superseded by R9 (rows A and "Today" still hold).*

Prices from `apps/api/src/ai/ai-pricing.ts` (Opus 5.5: 4 USD per million input tokens, 20 per million output; Haiku
5.5: 0.10 and 0.50). A 1280 px frame is about 1,600 input tokens, a 512 px render about 350, a 256 px render about
90 (width × height ÷ 750; estimates, to be replaced by the ledger). Measured today: one judgement 0.10 to 0.15 USD.

| Part | Calls per scan | Tokens, roughly | USD per scan |
| --- | --- | --- | --- |
| Today | 1 judgement | 24 k in, 1.5 k out | 0.10 to 0.15 |
| A | +0; +1 confirming judgement only when the score is 43 to 56 with a major structural flaw | as a judgement | +0, or +0.10 to 0.15 |
| B, scan with candidates | 1 strategy call (10 frames, 6 renders, ≤ 8 candidate pictures) + 1 child judgement in place of the root's | 22 k in, 0.5 k out; child 18 k in, 1.5 k out | 0.10 + 0.10 = about 0.20, so +0.05 to 0.10 over today |
| B, scan without candidates | none | — | +0 |
| C1 | none new; the photo-model run as today | — | first model 0.11 to 0.31, with a frame layer 0.7 to 1.0 |
| C2 | +1 classification call on Haiku (10 frames) | 17 k in, 0.3 k out | +0.002 |
| D | 1 frame-layer call | as OC-10a's frame | about 0.5 to 0.6 |

No generative image-to-3D service is used anywhere: Claude calls and deterministic code only (rule 1).

**Ledgers and caps.** Every call goes through `AiClient` and is written to `ai_calls` with an operation id
(`gate-<judgement id>` for a confirming call, `plan-<plan id>` for a strategy call), under the capture sub-budget
and the vendor's monthly ceiling, as the judge.

- Strategy calls: one per root scan and analysis hash, ever; they count toward the judge's daily caps (10 per
  vendor, 3 per product).
- Confirming judgements: one per lineage, ever.
- C and D count toward the product's photo-model ceiling (3 USD on the test stack as given; 6 by default) and the
  build sub-budget.
- **At a cap:** A answers `OPEN` (the scan goes to the admin unjudged or with one judgement); B makes no strategy
  call, and v2's own repair and the root judgement proceed as today; C shows the existing "waits for budget" state
  of the photo-model run. Nothing is stranded and nothing is retried in a loop.
- Trial cap: 50 USD, 23.72 used, 26.28 left. Proposed spend for this spec's measurements: A 0 (shadow), B about 3
  USD (fixtures and ten real scans), C0 at most 5 USD. About 8 USD in total (Q8).

## 7. Data model, queues, API, UI

All migrations are additive; each rollback is the listed `DROP`. No migration is run by this spec.

### Part A

- Table `capture_review_holds`: `id`, `root_asset_id` (unique, FK `assets_3d`, cascade), `judgement_id` and
  `confirm_judgement_id` (FK `capture_judgements`, set null), `rule_version` text, `mode` text CHECK
  (`SHADOW`, `ENFORCED`), `sampled` boolean, `created_at`, `released_at`, `released_by_id` (FK users, set null),
  `release_reason` text CHECK (`ADMIN_PULLED_IN`, `ADMIN_DECIDED`, `VENDOR_ASKED`). Rollback: `DROP TABLE`.
- `CaptureJudgementTrigger` gets `CONFIRM`. Rollback: delete rows with that trigger, then recreate the enum without
  it (the migration's `down.sql` does both).
- Settings: `CAPTURE_REVIEW_GATE` (`off`), `CAPTURE_REVIEW_GATE_SCORE` (50), `CAPTURE_REVIEW_GATE_WAIT_MINUTES` (15).
- No queue. The judge's runner writes the hold in the transaction that stores a judgement, and enrols the
  confirming row.
- API: `GET /admin/assets` gets `queue=open|held|waiting` (default `open`); `POST /admin/assets/:id/release-hold`;
  approve and reject end a hold. The vendor's `aiReview` gets `hold: { reason: 'LOW_SCORE' }` when held in mode
  `ENFORCED`, rebuilt from a code list like everything else in that projection. OpenAPI and `api-client` follow.
- Web admin: two filters with counts, the hold box on the detail page, the "pull in" button, the "sample" mark.
  Web vendor (`VendorModelPage`), phone (`StatusScreen`, `AdviceCard`): the hold sentence, the advice, "shoot again".

### Part B

*Superseded by R7.*

- `analysisReportV3Schema` (`repair/contracts.ts`): v2 plus `candidates[] { id, kind, loopId | componentId, area,
  diameter, centroid, normal, facing }` and the candidate pictures' manifest. v1 and v2 stay frozen.
- Table `capture_repair_plans`: `id`, `root_asset_id` (FK, cascade), `evidence_id` (FK, set null), `analysis_hash`,
  unique (`root_asset_id`, `analysis_hash`), `status` (`PENDING`, `RUNNING`, `DONE`, `SKIPPED`, `FAILED`),
  `skip_reason`, `failure_code`, `prompt_version`, `inputs_hash`, `operation_id`, `attempts`, lease columns as
  `capture_judgements`, `answers` jsonb, `directives` jsonb, `model`, `ai_call_id`, timestamps. Rollback: `DROP`.
- `capture_judgements.repair_effect` text NULL CHECK (`BETTER`, `SAME`, `WORSE`). Rollback: `DROP COLUMN`.
- Jobs (`@keyif/jobs`): `RepairAssetJob.algorithmVersion` gets `directed-v1` and an optional `directives` array
  (closed shape, validated on both sides). The API enqueues it (as it enqueues photo-model jobs); for a scan with
  candidates the worker creates the child but leaves the enqueue to the plan's runner, with a reconciliation after
  10 minutes that falls back to v2's own operations if no plan arrived (so a dead API never loses v2's repair).
- AI: the strategy call uses the feature `capture-judge` (same model, ceilings and lease), told apart in the ledger
  by its operation id prefix. A feature of its own would give it a separate line on the costs page at the price of a
  new token cap, model setting and lease scope; not worth it until its spend is known.
- Settings: `CAPTURE_DIRECTED_REPAIR_ENABLED` (`false`); it needs `SCAN_REPAIR_VERSION=v2` and the judge on.
- Admin detail: the candidates with their pictures, each verdict, each directive or the reason it was refused, the
  guessed faces, the judge's `repairEffect`. Vendor: one sentence when a directed child went forward (7.1).

### Part C

*Superseded (rules 32 b, 32 f); nothing of it was built.*

- C1: no table. Vendor web and phone get the offer on a held scan; it links to the existing photo-model page.
- C2: no new table. `capture_evidence` gets `derived_from_id` (FK to itself, set null) so that a derived set ends
  with its source (the sweep treats a derived set whose source is gone as due). Rollback: `DROP COLUMN`. One route:
  `POST /vendor/products/:id/photo-set/from-scan` (makes the derived set, returns the missing slots). Consent
  purpose key `SCAN_FRAMES_BUILD` in `consent.ts`. Setting `PHOTO_MODEL_FROM_SCAN_ENABLED` (`false`).
- Vocabulary: `BLUEPRINT_SCHEMA_VERSION` stays 1 with new optional arrays defaulting to empty (as rings and panels
  were added), so stored blueprints keep their meaning.
- Phone (only if the device spike supports it): frame selection by direction, and each frame's direction in the
  evidence upload (a new optional field; an old server ignores it).

### 7.1 New vendor-facing sentences (drafts; none may be shown before the owner has read it)

*The part A rows are as built and released (rule 31). The rows for B, C1 and C2 (`captureRepair.directed`,
`captureHold.buildOffer`, `.buildButton`, `photoSet.fromScan.*`) are withdrawn: never built, and C1/C2 contradict rule
32 f. Revision 2's sentences are in R8.*

Polite plural, as the advice sentences (rule 25 c).

**Slice 2b (built 2026-11-16, not committed, not reviewed): revision 2's sentences of R8, verbatim, in the locale files
and held back** behind `CAPTURE_REFINE_SENTENCES_RELEASED = false` (web `apps/web/src/lib/unreadSentences.ts`, phone
`apps/mobile/src/objectCapture/unreadSentences.ts`). Not read by the owner. Stand-ins while held (all already approved):

| Key (as built) | Turkish | English | Shown when | Stand-in while held |
| --- | --- | --- | --- | --- |
| phone `objectCapture.flow.refining`, web `vendorModel.refine.running` | Modeliniz tarama fotoğraflarıyla karşılaştırılıp düzeltiliyor. Bu 20 dakikaya kadar sürebilir. | Your model is being compared with the scan photos and corrected. This can take up to 20 minutes. | a refine run lasts (phone status line; web preview area and the lock box's body) | phone `objectCapture.flow.status.CONVERTING`; web `vendorModel.processing` |
| phone `objectCapture.refine.done`, web `vendorModel.refine.done` | Taramanız fotoğraflarla karşılaştırıldı; düzeltilebilen hatalar düzeltildi. Hiçbir fotoğrafta görünmeyen yerler değiştirilmedi. | Your scan was compared with the photos, and the faults that could be corrected were corrected. Places no photo shows were not changed. | refined child in review or live, `by: AI` only | no line |
| phone `objectCapture.refine.nothing`, web `vendorModel.refine.nothing` | Taramada düzeltilebilecek bir hata bulunmadı. Gördüğünüz, yüklediğiniz taramanın kendisidir. | No fault that could be corrected was found in the scan. What you see is the scan you uploaded. | RAW, reason `NOTHING_TO_FIX` (enforced run) | no line |
| phone `objectCapture.refine.raw`, web `vendorModel.refine.raw` | Bu tarama otomatik olarak düzeltilemedi. Gördüğünüz, yüklediğiniz taramanın kendisidir. | This scan could not be corrected automatically. What you see is the scan you uploaded. | RAW, any other reason except `ADMIN_DECIDED` | no line |
| web `vendorModel.version.raw` | Ham tarama | Raw scan | history label of a root whose refined child runs or is in review/live | the root's status label |
| phone `objectCapture.flow.pollTimeoutMinutes` | {{minutes}} dakika sonra kontrolü durdurduk. Modeli web panelinden takip edin. | We stopped checking after {{minutes}} minutes. Follow the model in the web panel. | the 25-minute wait of a refine run ended (`minutes` = 25) | `objectCapture.flow.noNeedToWait` |
| phone `objectCapture.flow.evidenceNotSentRefine` (new in 2b, not in R8) | Referans fotoğrafları gönderilemedi. Bu yüzden modeliniz fotoğraflarla karşılaştırılıp düzeltilemeyebilir. | The reference photos could not be sent, so your model may not be compared with the photos and corrected. | frames not sent, once a refine run was seen (the approved `evidenceNotSent`, "Modelin bundan etkilenmez", is then false) | no line |

To check when he reads them: `refining`/`running` says "up to 20 minutes", but a run on a busy server can end later
(section 12, recovery); `pollTimeout` keeps its approved "10 dakika" text and is shown only when the 10-minute limit
applied (no refine run).

As built (part A, 2026-11-16): web keys `vendorModel.hold.title`, `.body`, `.reshoot`, `.earlier`; phone keys
`objectCapture.hold.title`, `.body`, `.reshoot`; texts exactly as below. Held back behind
`CAPTURE_HOLD_SENTENCES_RELEASED` (web `apps/web/src/lib/unreadSentences.ts`, phone
`apps/mobile/src/objectCapture/unreadSentences.ts`) until the owner read and approved them on 2026-11-16 (OC-00 rule 31);
both constants are now `true` and the built sentences are shown to vendors. `captureHold.released` and
`captureHold.askTeam` were not built.

| Key (proposed; as built) | Part | Turkish | English |
| --- | --- | --- | --- |
| `captureHold.title`; web `vendorModel.hold.title`, phone `objectCapture.hold.title` (built; read and released 2026-11-16) | A | Bu tarama ekibimize gönderilmedi | This scan was not sent to our team |
| `captureHold.body`; web `vendorModel.hold.body`, phone `objectCapture.hold.body` (built; read and released 2026-11-16) | A | Model ürününüze yeterince benzemedi. Aşağıdaki önerilere göre yeniden çekerseniz daha iyi bir model çıkar. | The model did not come out close enough to your product. If you shoot again following the advice below, you will get a better model. |
| `captureHold.reshoot`; web `vendorModel.hold.reshoot`, phone `objectCapture.hold.reshoot` (built; read and released 2026-11-16) | A | Yeniden çekin | Shoot again |
| `captureHold.earlier`; web `vendorModel.hold.earlier` (built; read and released 2026-11-16) | A | Önceki çekim (ekibimize gönderilmedi) | Earlier shoot (not sent to our team) |
| `captureHold.released` (not built) | A | Ekibimiz bu taramayı incelemeye aldı. | Our team has taken this scan into review. |
| `captureHold.askTeam` (not built; Q2 a) | A, only if Q2 says yes | Yine de ekibimize gönderin | Send it to our team anyway |
| `captureRepair.directed` | B | Taramanızdaki bazı açıklıklar otomatik olarak kapatıldı. Kapatılan yüzeyler tahminidir. | Some openings in your scan were closed automatically. The closed surfaces are a guess. |
| `captureHold.buildOffer` | C1 | Bu ürün taramayla iyi çıkmadı. İsterseniz modeli fotoğraflardan kuralım. | This product did not come out well as a scan. If you like, we can build the model from photos. |
| `captureHold.buildButton` | C1 | Fotoğraflardan kurun | Build from photos |
| `photoSet.fromScan.offer` | C2 | Tarama sırasında çekilen fotoğrafları ve girdiğiniz ölçüleri kullanarak modeli kurabiliriz. | We can build the model from the photos taken during the scan and the sizes you entered. |
| `photoSet.fromScan.missing` | C2 | Bunun için bir görünüm eksik: {{view}}. Lütfen bu açıdan bir fotoğraf ekleyin. | One view is missing for this: {{view}}. Please add a photo from that angle. |
| `photoSet.fromScan.consent` | C2 | Tarama fotoğraflarınızdan model kurabilmemiz için onay metninin yeni sürümünü kabul etmeniz gerekir. | To build a model from your scan photos, you need to accept the new version of the consent text. |

Admin lines (also for the owner's reading, as in rule 29): "AI kontrolünde tutulanlar" / "Held by the AI check";
"Kontrol ediliyor" / "Being checked"; "İncelemeye al" / "Pull into review"; "Örnek" / "Sample"; "Tutulurdu
(izleme modu)" / "Would have been held (watch mode)"; "Tahmini yüzey" / "Guessed surface"; "Bu ürünün tutulan bir
taraması var" / "This product has a held scan".

Admin lines as built for part A (web `admin.models.*`; not read by the owner yet; admins only, so not held back):
`queues.label` "İnceleme listesi" / "Review list"; `queues.open` "İncelemede" / "In review"; `queues.held` "AI
kontrolünde tutulanlar" / "Held by the AI check"; `queues.waiting` "Kontrol ediliyor" / "Being checked";
`hold.state.HELD` "AI kontrolünde tutuluyor" / "Held by the AI check"; `hold.state.WATCH` "Tutulurdu (izleme modu)" /
"Would have been held (watch mode)"; `hold.state.RELEASED` "AI kontrolünde tutulmuştu" / "Was held by the AI check";
`hold.state.INACTIVE` "Tutuldu; AI kontrolü açık olmadığı için listede" / "Held; in the list because the AI check is not
on"; `hold.released.ADMIN_PULLED_IN` "Bir admin incelemeye aldı." / "An admin pulled it into review.";
`hold.released.ADMIN_DECIDED` "Bir admin karar verdi." / "An admin decided it."; `hold.score` "Puan: {{score}}" /
"Score: {{score}}"; `hold.scores` "Puanlar: {{score}} ve {{confirm}} (ikinci kontrol)" / "Scores: {{score}} and
{{confirm}} (second check)"; `hold.flaws` "Sayılan kusurlar: {{flaws}}" / "Faults that counted: {{flaws}}"; `hold.rule`
"Kural: {{rule}}" / "Rule: {{rule}}"; `hold.pullIn` "İncelemeye al" / "Pull into review"; `hold.pullInHint` "Satıcıya
yeniden çekim önerildi. İncelemeye alırsanız bu tarama normal inceleme listesine girer; onaylamak ya da reddetmek de tutmayı
bitirir." / "The vendor was advised to shoot again. Pulled into review, this scan joins the normal review list; approving
or rejecting it also ends the hold."; `hold.errors.REVIEW_HOLD_NOT_FOUND` "Bu tarama artık tutulmuyor." / "This scan is no
longer held."; `hold.errors.ASSET_NOT_IN_REVIEW` "Bu sürüm artık inceleme beklemiyor." / "This version is no longer
waiting for review."; `ai.trigger.CONFIRM` "ikinci kontrol" / "second check"; audit `asset_release_hold` "AI kontrolünde
tutulan tarama incelemeye alındı" / "Scan held by the AI check pulled into review".

## 8. Tests and measurement

*The A items stand. B, C2 and the C/D rows of 8.4 are superseded by the slice acceptance of R12.*

### 8.1 Unit (no database, no Blender, no network)

- A: `reviewGate` over a table of cases: every structural flaw and severity, the three score ranges, both
  confirming outcomes, every fail-open reason (judge off, FAILED, SKIPPED, cap, no evidence, wait over), shadow
  against enforced. The vendor projection carries `hold` only in mode `ENFORCED` and never a score.
- B: candidate guards (sizes, counts, largest component never offered); the directive function (no `photo`: no
  directive; suspected side: refused; wrong verdict for the kind: refused); schema closedness (unknown ids,
  duplicate ids, extra properties are refused); gate v3 on synthetic analyses, including a half-done directive.
- C2: slot derivation; a set missing a required view; a derived set ends with its source.
- Lists agree: every new vendor sentence has a key in both locales (the existing `missingCaptureAdviceKeys` style).

### 8.2 Database checks (the existing DB-check configs, on a scratch database only)

- A: the admin list's three queues over seeded lineages (root only, root and child, held, waiting, wait over); one
  hold per root (unique); release writes its audit row; approve and reject end the hold in the same transaction;
  two runners cannot both write a hold or enrol two confirming rows.
- B: one plan per root and analysis hash; the plan's runner under SKIP LOCKED; the reconciliation fallback.
- Migrations: each `up` and `down` runs on a copy of the schema.

### 8.3 Fixtures

- `~/.claude/jobs/68d19766/tmp/owner-scan/` (read-only): the 2026-11-15 hallway chair. Closed mesh, no loops, no
  frames. Use: B's **negative** case (no candidates, so no strategy call and no spend; v3 analysis equals v2 plus an
  empty list); D's and C's scan-measure input (feet: rear corners 1.5 and 18 cm off the floor).
- **Needed and not yet a fixture:** the 2026-11-16 chair of section 1 (three loops, frames, score 48). It lives in
  the test stack's database and buckets (`oc_test_1115`, `oc-test-assets`, `oc-test-evidence`). With the owner's go
  it is exported read-only to the owner's data folder outside git (frames are personal data; like
  `capture-spike-data/`). It is the positive case for A and the "no frame shows it" case for B.
- Synthetic for B (in git, no photos): the OC-07 evaluation meshes with holes punched at known places
  (`repair/eval/partial.py` style) and a loose fragment added; Blender integration test in the style of
  `repair.integration.test.ts`: every directive done or the child rejected, the patch's area and colour within
  bounds.
- Strategy and judge prompts: the judge instrument of 08b-0 (three calls per case) extended to the strategy call:
  the same answer per candidate in three of three calls is required before a verdict is trusted.

### 8.4 Measured on real products before a decision is trusted (rule 18)

| Decision | Measure | Trusted when |
| --- | --- | --- |
| A holds a scan | shadow holds against admin decisions | ≥ 30 decided scans, ≥ 8 holds, none approved (3, part A) |
| B closes or removes | per directive, the admin marks right or wrong on the detail page | ≥ 20 directives on real scans, none wrong; until then the directed child is shown to the admin beside the root and does not replace it |
| The judge's `repairEffect` | against the admin's choice between root and child | agreement on ≥ 9 of 10 |
| C2 frames are enough | C0: slot coverage, code checks, the owner's side-by-side choice | the owner prefers the built model on most products of a kind; opened per product kind |
| A new primitive | the owner's own product of that kind, built and compared | the owner accepts the model (as chair v7) |

## 9. Open questions for the owner

*Q1, Q2, Q3 and Q9 were answered (rule 30; section 11). Q4 is superseded by rule 32 a and RQ5; Q5, Q6 and Q7 by
rules 32 b and 32 f; Q8 by RQ8; Q10 is deferred (R12 "Later"). The open questions are in R14.*

Each has a recommended first option.

- **Q1. From when is a low-scored scan kept away from the admin?**
  (a) *Recommended:* on the test stack at once; elsewhere first in "watch mode" (the system notes what it would have
  held, the admin still sees everything) until 30 scans show it holds no scan an admin would approve.
  (b) Everywhere at once. (c) Not until the 50 scans of rule 11 are judged.
- **Q2. May a vendor whose scan was held ask for a person to look anyway?**
  (a) *Recommended:* no; only an admin can pull a held scan in, from its own list. (b) Yes, once per product, with
  a "send to the team anyway" button. (c) Yes, always.
- **Q3. What counts as "low"?**
  (a) *Recommended:* under 50 **and** a serious fault of shape (hole, missing or melted part, fused surroundings,
  open side, wrong proportions), with a second check when the score is close to 50. (b) Under 50, whatever the
  faults. (c) Under 60.
- **Q4. An opening the AI says should be closed, and the photos show closed: may the system close it by itself?**
  (a) *Recommended:* yes, marked as a guessed surface for the admin, and only after 20 such repairs were checked by
  hand. (b) Only proposed to the admin, who applies it with one click. (c) Never; ask for a new shoot.
- **Q5. When a scan is held, who starts building the model from photos?**
  (a) *Recommended:* the vendor, with a button. (b) The system, automatically, for every held scan (0.1 to 1 USD
  each). (c) Nobody; only a new scan.
- **Q6. The consent text does not allow building a model from scan photos. What now?**
  (a) *Recommended:* amend the version 2 draft now, while it is still with the lawyer (five sentences, section 5).
  (b) Leave version 2 and write a version 3 later; building from scan photos waits. (c) Never build from scan
  photos; always ask for product photos.
- **Q7. Which new shapes does the builder learn first?**
  (a) *Recommended:* leaning slabs and curved bands (chair backs), because your test products are chairs.
  (b) Rounded cushions and poufs (sofas). (c) Rectangular woven and perforated panels (cane, rattan).
- **Q8. May about 8 USD of the 26 left in the trial budget be spent on these measurements?**
  (a) *Recommended:* yes (A free, B about 3, the frame test at most 5). (b) Only A and B (about 3). (c) Nothing now.
- **Q9. A held scan the vendor never shoots again:**
  (a) *Recommended:* it stays held and listed for admins; its photos go after 30 days as always. (b) It is turned
  down automatically after 30 days. (c) It goes to the admin after 30 days.
- **Q10. Should the phone choose the kept photos by direction (front, diagonals, side, back) instead of by
  sharpness alone?** (a) *Recommended:* first a half-day test on a device whether iOS gives the directions.
  (b) Skip it; ask the vendor for product photos when a view is missing. (c) Do it without a test.

## 10. Risks, and what is out of scope

*Revision 1. Risks of A stand; the rest is superseded by R11 and R13. "Fused floor and wall (07c)" and "part D" are
no longer out of scope.*

**Risks**

- **A false hold nobody sees.** The judge is noisy and calibrated on four synthetic cases. Mitigations: structural
  flaws required, a confirming call near the line, shadow first, a sample of holds shown to admins. Residual: a
  vendor with a product that cannot be scanned better is stuck until an admin looks or the photo route is offered.
- **The gate leaks.** By design every failure opens it. During an outage or at a budget cap poor scans reach the
  admin as today. That is the price of never blocking.
- **B closes what should be open.** A model says `CLOSE` for a real gap. Mitigations: the cited photo, three-of-
  three agreement on the instrument, flat colour only, guessed faces marked, admin sees before and after, the first
  20 by hand. Residual: a wrongly closed slat gap on a published model if the admin misses it.
- **B raises expectations.** It does nothing for melted or made-up geometry, which is what the owner saw.
- **C2 gives a worse model than the scan it replaces.** Frames are small, slanted and not chosen by view. C0 exists
  to find that out for 5 USD before anything is wired.
- **Consent.** C2 without the amended text would use photos for a purpose their uploader did not agree to. The
  purpose key in code keeps it off until the text exists; nothing here runs in production while the texts are
  drafts.
- **Two runners and a worker in one flow (B).** A plan that never arrives must not lose v2's own repair: the
  10-minute reconciliation is the guard and needs its own test.
- **Blender on the live server.** B and the judge both need it; with `BLENDER_MODE=off` all of A to D are idle.
- **Rule 11 is changed by A.** The plan needs a new numbered rule in the owner's words before A is switched on.

**Out of scope**

- Any generative image-to-3D or image-generation service (rule 1), and any texture synthesis.
- Un-melting geometry, sharpening textures, removing baked light (OC-00 §7), mirroring a good half (07d).
- Open sides and tops larger than 25 cm (07b-2), fused floor and wall (07c).
- An automatic choice by the judge between a scan and a built model. It would need: the built model rendered with
  the scan's six views, a pairwise prompt, and agreement with the owner's own choice on at least 20 pairs.
- Auto-approval or auto-rejection: a hold is neither; publication stays an admin's decision.
- Part D beyond its assessment; the phone's frame selection beyond the device spike; rendering the judged views at
  512 px (a separate, already decided change that the code does not have yet, 2.5 item 1).
- Mail or push to the vendor about a hold; the vendor sees it where the scan's status is shown.

## 11. As built: part A (2026-11-16, not committed, not reviewed)

Owner decisions applied (plan rule 30 a; Q1 a, Q2 a, Q3 a, Q9 a): a judged scan is held when the rule says so; a hold is
neither approval nor rejection; every failure lets the scan through; only an admin pulls a held scan in; a held scan never
re-shot stays held. No environment was switched: every default is `off`.

**Rule** (`apps/api/src/capture-ai/review-gate.ts`, `gate-v1`, pure). Structural flaws as in part A. Major structural flaw
and score `< line − 7`: HOLD. Score in `[line − 7, line + 6]` (43 to 56 at 50): CONFIRM; with the confirming answer, HOLD
when the mean is under the line and the second names a major structural flaw, OPEN otherwise. Otherwise OPEN. A score
outside 0 to 100 or a malformed flaw list is OPEN.

**Data.** Migration `20261116150000_capture_review_gate`: `CaptureJudgementTrigger` gets `CONFIRM`; table
`capture_review_holds` (`root_asset_id` unique, `judgement_id`, `confirm_judgement_id`, `rule_version`, `mode`
`WATCH|ENFORCED`, `score`, `confirm_score`, `flaws` jsonb, `created_at`, `released_at`, `released_by_id`,
`release_reason` `ADMIN_PULLED_IN|ADMIN_DECIDED`, CHECKs). Reviewed rollback `prisma/rollbacks/20261116150000_capture_review_gate.sql`
(drops the table, deletes CONFIRM rows, rebuilds the enum and the `capture_judgements_auto_key` index). Not run anywhere.

**Settings.** `CAPTURE_REVIEW_GATE=off|watch|on` (default `off`), `CAPTURE_REVIEW_GATE_SCORE` (50),
`CAPTURE_REVIEW_GATE_WAIT_MINUTES` (15); documented in `.env.example` and `infra/.env.production.example`.

**Flow.** After the judge runner stores a DONE answer (`capture-judge.runner.ts` step 7), `CaptureReviewGate.afterJudgement`
(`review-gate.service.ts`) runs: AUTO → HOLD (writes the hold), CONFIRM (enrols one CONFIRM row: same asset, same evidence
set, same prompt; not under the daily caps; refused when the lineage ever had one, checked under the enrolment lock) or
nothing; CONFIRM → HOLD or nothing; ADMIN → nothing. The hold is written only while the judged version is in review and no
admin decided the lineage, `ON CONFLICT (root_asset_id) DO NOTHING`. A lineage with a hold row (any mode, ended or not) is
never decided again. Nothing happens with the gate `off`.

**Admin.** `GET admin/assets?queue=open|held|waiting` (status ADMIN_REVIEW only; default `open`), `GET
admin/assets/review-queues` (counts and mode), `POST admin/assets/:id/release-hold` (enforced open hold only; audit action
`asset.release_hold`; 409 `REVIEW_HOLD_NOT_FOUND` / `ASSET_NOT_IN_REVIEW`). Approve and reject end the lineage's open hold
in their transaction (`ADMIN_DECIDED`; `reviewHoldEnded` in their audit metadata). `GET admin/assets/:id` carries
`reviewHold` (state `HELD|WATCH|RELEASED|INACTIVE`, both scores, the flaws that counted, rule version). Web: three queue
chips with counts on the models list, a hold card with "Pull into review" on the review page, the `CONFIRM` trigger label,
the audit label.

**Vendor.** `aiReview` (DONE) gets `hold: { reason: 'LOW_SCORE' }` only for an enforced open hold while the gate is `on`.
Web model page and phone status screen: until `CAPTURE_HOLD_SENTENCES_RELEASED` was set, a held scan showed its tips as
today and nothing false or unread: no publish-lock box, no status word in the version history, no "our team decides" line,
no phone status line, no "shoot again". The owner read and approved the hold sentences on 2026-11-16 (OC-00 rule 31) and
both constants (web, phone) are `true`: a held scan shows the hold sentence, the body, "shoot again" (phone: the scan for
the same product; web: inside the app only), "earlier shoot" in the web history, and still no publish-lock box, no
"in review" word and no "our team decides" line.

**Deviations from this spec, and why.**

1. Mode values are the owner's `off|watch|on`, stored as `WATCH|ENFORCED` (spec: `shadow`, `SHADOW`).
2. The hold is written right after the answer is stored, not in the same transaction: a gate error must never turn a paid
   answer into `STORE_FAILED`. A crash between the two leaves the scan open (fail-open).
3. "One CONFIRM per lineage" is enforced in code under the enrolment lock, not by a partial unique index: PostgreSQL cannot
   use an enum value in the migration that adds it.
4. WAITING (spec "Never blocking") is: no hold row, and either a PENDING row of the lineage enrolled less than the wait ago
   or under a live lease, or no row yet with the `before` renders, a live evidence set at the required consent version and
   a version updated less than the wait ago. There is no "reached review at" column; `updated_at` stands in. The uploader's
   consent is read as the set's recorded version (the runner re-checks the grant before any call).
5. An admin's re-judge (ADMIN) never holds: an admin is already looking.
6. Watch mode makes the confirming call for real (0.10 to 0.15 USD, at most one per lineage), so that what would have been
   held is known.
7. Not built: the `sampled` column and every-fifth-hold sample (3, step 4), the costs-page line, `captureHold.released`,
   `captureHold.askTeam` (Q2 a). Released holds and decisions are recorded on the hold row for the measurement.
8. The confirming call's ledger operation id is `judge-<id>` (spec 6 said `gate-<judgement id>`): it is a
   `capture_judgements` row, and `capture_judgements_operation_id_check` fixes that form.
9. Found in the code, not in the spec: the publish lock (`vendor-products.controller.ts` `activate`) refused activation
   while any root is in ADMIN_REVIEW, so a held scan never re-shot would have kept its listing a draft for ever. With the
   gate `on`, an enforced open hold is left out of that count.

**Tests.** Unit: `review-gate.spec.ts` (every flaw and severity, the three ranges, both confirming outcomes, fail-open
inputs, modes and projections), `review-gate.service.spec.ts` (the runner with a scripted fake client: hold, confirm,
disagreement, one CONFIRM ever, decided meanwhile, ADMIN, gate error, off, watch), `judge-projection.spec.ts`,
`vendor-products.controller.spec.ts`; web `ReviewHoldCard.test.tsx`, `AdminModelsPage.aiColumn.test.tsx`,
`VendorModelPage.capture.test.tsx`, `aiReview.test.tsx`; phone `objectCaptureScreens.test.tsx`,
`objectCaptureAdvice.test.ts`. Database checks written, not run: `apps/api/test/capture-review-gate.db-check.ts`
(`pnpm --filter @keyif/api test:capture-review-gate-db:reviewed` on a disposable database).

**Open for the owner.** Reading of the admin lines (the vendor sentences of 7.1 that were built were read and released
on 2026-11-16, rule 31); whether a held scan's history label
and the lifecycle step "admin review" should change once released; the publish-lock change (9); whether the size re-check
of an older rejected scan may proceed while a newer held scan exists (today it answers BUSY). Watch mode is not invisible:
the confirming judgement becomes the newest one, so the vendor's tips and the admin's AI note show its answer, and the
tips read "being prepared" while it runs. A lineage recorded in watch mode is not decided again when the gate is switched
on. The queue chips show in every mode. The waiting queue's FAILED, SKIPPED, cap, no-evidence and wait-over cases are
covered only by the (unrun) database check.

## 12. As built: slice 2a, the server side of the loop with T1 (2026-11-16, not committed, not reviewed)

Plan rules 32 to 34; owner caps of rule 33 a. Every switch defaults to off; nothing was deployed, migrated or called.

**Flags.** Worker: `SCAN_REFINE_ENABLED` (false; needs `SCAN_REPAIR_VERSION=v2` and Blender), `SCAN_REFINE_DEADLINE_MINUTES`
(20). API: `CAPTURE_REFINE=off|watch|on` (off), `CAPTURE_REFINE_TIERS` (`T1`, the only tier), `CAPTURE_REFINE_MAX_STEPS` (3),
`CAPTURE_REFINE_EVIDENCE_WAIT_MINUTES` (8), `CAPTURE_REFINE_SCAN_CAP_USD` (1), `CAPTURE_REFINE_VENDOR_DAILY` (10),
`CAPTURE_REFINE_MONTHLY_BUDGET_USD` (120), `AI_CAPTURE_REFINE_MODEL` (Opus 5.5). `AI_CAPTURE_VENDOR_MONTHLY_BUDGET_USD`'s default
is now 50 (was 20; rule 33 a). All in `.env.example` and `infra/.env.production.example`.

**Data.** Migration `20261116160000_capture_refine`: `capture_refine_runs` (one per refined child; status `API|WORKER|DONE`;
mode; closed end reason; root, c0, accepted and final sha256; step counters; spend; deadline; lease; worker kind, nonce and
tries; CHECKs on every closed list and on the worker/end coherence) and `capture_refine_steps` (`PREPARE|INSPECT|APPLY`; in/out
sha256; answer, plan, result, renders; verdict; ledger operation id `refine-<step id>`, enforced by a CHECK; cost). Reviewed
rollback `prisma/rollbacks/20261116160000_capture_refine.sql` (unfinished children FAILED, tables dropped). New
`REPAIR_ALGORITHM_VERSIONS` value `refine-v1` (text column, no migration). Database check written, not run:
`apps/api/test/capture-refine.db-check.ts` (`pnpm --filter @keyif/api test:capture-refine-db:reviewed`, a disposable database).
Review fixes add migration `20261116170000_capture_refine_worker_lease` (with its rollback, to run before the first one's):
`worker_started_at`, `worker_lease_until`, `first_call_at`, `worker_tries` up to 4, and a CHECK that a started job has a lease.
No statement of this build names the refine tables until a catalog probe (`to_regclass` and the new column; `refine-tables.ts`,
worker `db.ts`) finds them, so the build may start before its migration and the order does not matter (see "Review fixes").

**Flow.**
1. *Checkpoint (worker `pipeline.ts`).* With the flag, every root vendor scan analysed by v2 gets one `refine-v1` child in place
   of the v2 child, whatever v2's strategy says (`none` included), before the root's USDZ. Blender off: no child (as today).
2. *PREPARE* = the child's `repair-asset` job (`refine-jobs.ts` `prepareRefine`): c0 = v2's own strategy exactly as a v2 child
   runs it (floor included when the root was measured for it; a refusal or a failed gate leaves c0 = the root, recorded), then
   tiny debris without AI (`remove_debris`: components < 0.5 % of the surface and >= 2 cm from the largest). c0's six views go to
   the review bucket; the run (status API), its PREPARE step and the child's `refine: RUNNING` are written in one transaction
   under the child's repair lease; the lease keys are dropped, so neither the repair sweep nor a re-delivery takes the child
   again. The child stays CONVERTING.
3. *INSPECT* (API `refine.runner.ts`, a 15 s timer that always runs, so a run is finished whatever the mode). Gates in order:
   admin decided -> `ADMIN_DECIDED`; deadline -> `DEADLINE`; mode off -> `AI_OFF`; product deleted or vendor not approved ->
   `NOT_REVIEWABLE`; capture ceiling 0 -> `BUDGET_CEILING`; storage off -> `AI_OFF`; no live frame set at the required consent
   version -> wait (1 min steps) up to the evidence wait, then `EVIDENCE_MISSING`; uploader's grant gone -> `CONSENT_MISSING`;
   rule 33 a caps (below); the capture ceilings' look-ahead. One call (`capture-refine`, lease scope `refine`, medium effort,
   8 000 tokens): up to 10 frames (the last one a cache breakpoint), the candidate's six 512 px views with a 10 x 10 grid, one
   768 x 512 sheet of the uploaded scan's six review views, the task (category, declared size, the last step's operations; no
   product name). Answer `refine-inspect-v1` (`refine-schema.ts`): score, product kind, up to 8 findings (code, severity, part,
   shape, 1..3 regions, 0..3 frames, action, confidence), verdicts on the last step's ops; 0 unions, 0 optional properties.
   Parsed leniently (bad boxes, frames and findings are dropped and the rest renumbered; only a bad shape or score is
   `invalid_output`). Failures by the judge's table: busy/rate-limited retried without counting, a timeout or 5xx counts (the
   second ends `CALL_FAILED`), refusal/truncation/invalid output end `CALL_FAILED` at once.
4. *Acceptance* (R6.3, `stepVerdict`): every applied op FIXED, no new major finding overlapping an op's region, the worker made a
   candidate (its checks passed), the score not more than 10 under the look the step was planned from. Accepted: it becomes
   the accepted candidate. Rejected: its findings' (code, part, action) are not proposed again.
5. *PLAN* (`refinePlan`, plan-v1, pure) from the look at the accepted candidate. T1 rows: `SURROUNDINGS_FUSED`+`FLOOR`+
   `REMOVE_SURROUNDINGS` -> `remove_floor` (no frame needed); `SURROUNDINGS_FUSED`+`WALL`+`REMOVE_SURROUNDINGS` ->
   `remove_wall_slab` (side = the region's view, front/back/left/right); `LEFTOVER_PIECE`+`REMOVE_PIECE` -> `remove_piece`;
   `HOLE`+`CLOSE_OPENING` -> `close_hole`; `HOLE` or `MISSING_PART`+`CAP_TUBE_END` -> `cap_tube_end`. HIGH or MEDIUM confidence,
   a cited frame, no region on the 07e suspected side (all refused when PREPARE turned the scan, `TURNED`), at most 4 ops, a
   floor or wall slab alone in its step. No op, or 3 APPLY steps done -> FINALISE.
6. *APPLY* (`refine-apply` on the photo-model queue, behind asset jobs): floor -> slice 1's own measure, cut and gate on the
   candidate; wall slab -> the candidate turned so that side faces down, the same floor removal, turned back; the others ->
   `refine.py` (below). Then normalise, validate, the step checks, six views; the step's output (or its refusal code) is written
   once under the run's nonce and the run goes back to the API.
7. *FINALISE* (`refine-finalise`): the final candidate is the accepted one (`on`) or c0 (`watch`, `off`). Unchanged from the
   root -> the child is REJECTED `REFINE_NOTHING_CHANGED` (or `REFINE_<end reason>`), `refine.state = RAW`, nothing uploaded;
   otherwise GLB, mobile GLB, USDZ, the 256 px `before`/`after` review pair in one frame, `afterAnalysis`, and ADMIN_REVIEW with
   `repair_metadata.refine` (state, run, mode, end reason, the ops that were applied and accepted with their finding, code, part
   and cited frames). Guarded by nonce and by the child still being the refining child.
8. *Recovery* (as amended by the review fixes). The worker writes `worker_started_at` and `worker_lease_until` (its own
   `REPAIR_TASK_TIMEOUT_MS`, up to 60 min, which also aborts the job, plus 5 min) under the nonce when a job leaves the queue and
   the gate; a job that throws ends its lease at once. A started job is lost when its lease ran out; a job that never started
   only after 240 min (a backstop for a job Redis lost: a queued job is not working, and replacing it would only queue the new
   one behind it and cost a try). Queue time never counts. `worker_enqueued_at` is written only once the job is in the queue: a
   failed enqueue is enqueued again with the same nonce after 2 min, by the API or the worker's sweep, and costs no try. API: a
   lost job is re-enqueued (new nonce) while the deadline + 10 min has not passed; an APPLY lost on its second try is a
   rejected step (`WORKER_LOST`). Worker sweep (every 30 s): a run in the API's turn 10 min after its deadline, or an APPLY
   lost after it, is finalised with the accepted candidate (if the API had it in `on`) or c0, `API_TIMEOUT`; a lost FINALISE is
   re-enqueued up to four tries in all, so a refined candidate is not discarded because a worker restarted; after its fourth
   is lost the child is FAILED (`PROCESSING_FAILED`, `refine.state = RAW`, `WORKER_FAILED`). FINALISE reads the lineage again
   in the child's own UPDATE, after locking the product row (an approval locks it) and the root row: an admin who approved a
   version of the lineage or rejected the root, even while the FINALISE job was queued, ends the run `ADMIN_DECIDED` and the
   child REJECTED `REFINE_ADMIN_DECIDED` with the uploaded scan shown, never a new version in review (files already uploaded
   for it stay unreferenced in the bucket). Known limit: a run on a busy server can end well after its 20 minutes.

**refine.py** (Blender, concatenated after `analyse.py` and repair.py's definitions, cut at its main section's first line). A
region maps to targets through render.py's own orthographic camera (frame centre, 1.15 x the largest side) and a visibility
ray per sample. `remove_debris` (PREPARE, no frame): never a component that sets one of the bounds (within 1 cm of the frame's
min or max on an axis) or lies on the suspected side; none at all when PREPARE turned the scan (side unknown); its step checks
keep the strict 2 cm bound. `remove_piece`: components in a region, never the largest, at most 5 % of the surface, wholly inside
the region's box (`PARTLY_IN_REGION` otherwise). All removals of a step together at most 5 % of the surface
(`REMOVAL_TOO_LARGE`). At most 64 targets listed per operation (largest first) with `targetCount` and the union `extent`, which
the bounds check uses. `close_hole`: the
largest visible boundary loop in a region; concentric rows from the ring to its centre, inner vertices relaxed (40 Laplacian
passes, the ring fixed), one colour sampled from the texture around the ring (repair.py's `neighbour_colour`); added area <=
1.3 x the ring's spanning area, inside the ring's box + 1 cm, crossing no retained surface. `cap_tube_end`: a loop <= 6 cm
across, plane residual <= 2 mm, perimeter^2/(4 pi area) <= 1.35, a flat cap. Base loops and the suspected side are refused.
Source faces are only deleted whole; new faces are separate objects; nothing moves. **Step checks** (`refine-checks.ts`):
validation with the declared size; no axis further from the declared size than the input; each axis within 2 cm of the input,
except a removal that set the input's bound on that axis (or 5 cm on a slab's cut axis); open and non-manifold edges not more
than the input's; source faces left = input minus the removed components; something applied.

**Caps (rule 33 a), in code before every call** (`refineCap`): this run's ledger spend + one call's worst case (0.36 USD on
Opus: 40 000 prompt tokens written to the cache, 8 000 out) over 1 USD -> `SCAN_CAP` (a call whose ledger row cannot be read
puts the run at its cap; the month's ledger unreadable ends the run `SCAN_CAP` without a call); a run that has not tried a call
yet while the vendor has 10 other runs that tried one today (UTC; `first_call_at`, set right before the first call whatever its
outcome, so a failed first call counts) -> `VENDOR_DAILY_CAP`; this month's `capture-refine` spend + the worst
case over min(120 USD, the capture ceiling) -> `LAYER_MONTHLY_CAP`; then the client's own ceilings. Past any cap the run is
finalised with c0 (clean-up without AI). The final judgement and the gate's confirmation are not refine calls and are not
capped by these. `capture-refine` has its own ledger line on the costs page.

**The gate on the final model (R7.4).** `CaptureJudgeStore.lineage` asks the database whether the lineage's run is active and
its deadline + 10 min still ahead (`refineWaiting`, compared with now() in SQL, as the run's `deadline_passed` and the evidence
wait, so neither the API's clock nor the session's time zone matters); `judgeTarget` waits while it is, even past the judge's 20
minutes, so the root is no longer judged (and held) while it is being refined; the refined child in review supersedes it and is
judged with before and after; a raw end leaves the root to be judged as before. R7.4.3, chosen: a refined child
(`refine.state = REFINED`) in review whose `after` views FINALISE could not render also supersedes the root (the root is not
judged as if it were final) and cannot be judged itself, so the lineage gets no AI judgement and the gate does not hold it (as
for any judge failure); the admin reviews it as before the judge. A v2 child without after views keeps today's rule. The
gate's waiting queue holds a lineage while its run is active. INSPECT calls are not judgements: no `afterJudgement`, no judge
caps, no vendor advice.

**Projections.** Admin `GET admin/assets/:id` carries `refine` (for a refined child, or a root's newest run): status, mode, end
reason, steps applied, spend, and per step before/after views (five-minute links), the score, the located findings, each
planned op with what the worker did and the next look's verdict, the checks, the verdict and the cost. Vendor list and poll
carry `refinement` on a refined child only: `RUNNING`, `REFINED` or `RAW` with its closed reason. No sentence is shown; the
drafted vendor sentences of R8 are held back under rule 29 (`objectCapture.flow.refining` / `vendorModel.refine.running`,
`…refine.done`, `…refine.nothing`, `…refine.raw`, `vendorModel.version.raw`, `objectCapture.flow.pollTimeoutMinutes`, tr and
en as drafted in R8), none added to a locale file. The admin lines of R8 are not built either (the admin page shows codes).

**Deviations from section R, and why.**
1. PREPARE is the existing `repair-asset` job of the `refine-v1` child (R7.2's `refine-prepare`): the repair lease, its
   reconciliation and Blender-off handling come for free.
2. Jobs carry a nonce (uuid) instead of step and try numbers; a re-enqueue is a new nonce.
3. The deadline is a worker setting (`SCAN_REFINE_DEADLINE_MINUTES`, from PREPARE's end, not the child's creation): the worker
   writes the run. R7.3's `CAPTURE_REFINE_DEADLINE_MINUTES` does not exist.
4. No analysis v3: `refine.py` measures components and loops itself on the candidate it acts on.
5. Region to faces by projection through the known camera plus a visibility ray per sample, not a face-index render pass.
6. Candidate views render at 768 px (a size the Blender runner already admits) and are reduced to 512 px with the grid in the
   worker (palette PNG when a view would pass 480 KiB, under the API's 512 KiB review-object cap). The uploaded scan is sent as
   one 768 x 512 sheet of its 256 px review views (R5.1: 1536 x 1024).
7. Bounds are checked against each step's input, not the root: PREPARE's v2 strategy may turn the scan; each accepted step was
   checked against its input.
8. The wall slab reuses `remove_floor` on the turned candidate (R4 describes "the same for a vertical sheet").
9. R5.2's box is four named numbers; there is no `schema` field. Findings and verdicts are parsed leniently.
10. A plan op carries the finding's action, so a rejected op's finding is recognised from the plan alone.
11. The partial-scan child (07b-1 D1) stays v2 in 2a (R7.1 makes it `refine-v1`).
12. `USE_PHOTO_ROUTE` is not dropped from a scan's advice (R8, R12 slice 2): 2a leaves the vendor projection unchanged.
13. Candidate files are not purged (R7.1, R7.5); they stay private in the review bucket.
14. `remove_floor` in an APPLY step measures the floor whatever `SCAN_REPAIR_FLOOR_REMOVAL` says (the model named it; the
    geometry still decides).
15. Not built (slice 2b): the phone's and the web's preview gating, skipping a `REFINE_*` child, the root's "raw scan" label,
    the 25-minute poll and its sentence. **Until 2b, keep `SCAN_REFINE_ENABLED` off wherever vendors use the web or the
    phone**: the web lists the newest version, so a refined child that changed nothing reads as a rejected version, and the
    phone's 10-minute poll text ("10 dakika") is no longer true while a run lasts up to 20 minutes. *(Slice 2b below builds
    them.)*
16. **Fixed in the review (was a deviation from rule 19 and R4):** the debris removal without AI (PREPARE) could delete a
    piece that set a bound with no cited frame, and its step check then allowed any shrink on that axis. Now it never removes
    a bound-setting piece or one on the suspected side, does nothing on a turned scan, and its bounds check is strict.

**Review fixes of `f729ee7c` (2026-11-16, not committed).** (1) FINALISE re-reads the lineage under locks: an admin decision
taken while it was queued ends the run `ADMIN_DECIDED` (Recovery above). (2) Lost jobs count from the job's start and lease,
never from queue time; never-started bound 240 min; FINALISE up to four tries; failed enqueues retried with their nonce
without a try (Recovery above; new migration). (3) The rollback of `20261116160000` fails every unfinished `refine-v1` child,
with or without a run row, with `{"issues":[{"code":"PROCESSING_FAILED"}]}` (a code the web and phone render) and
`refine.state = RAW`; run the new migration's rollback first. (4) Debris without a frame: deviation 16. Minors: a step's
removals capped at 5 % of the surface, no partly covered piece, >64 targets aggregated; the waits in SQL; each enqueue
guarded (API batch, worker sweep, repair jobs); the ledger caps; R7.4.3 as chosen above.

**Production with the flags off, and the deploy order.** Behaviour changes with every refine flag off: the vendor capture
ceiling's default is 50 USD (rule 33 a, owner-approved); `capture-refine` appears as a (zero) line in the capture costs; the
vendor asset responses carry `refinement: null`. Nothing makes a run. The refine tables are read only once the catalog probe
finds them (then by the API's 15 s claim and lost-job query, the worker's 30 s sweep and repair reconciliation, the judge's
lineage and the gate's waiting queue when those are on, and the admin's asset view): on empty tables these find nothing.
Deliberately not gated on `SCAN_REFINE_ENABLED`/`CAPTURE_REFINE` themselves: a run made while a flag was on must still be
finished after it is switched off (the rollback order relies on it), and the probe already makes the order of build and
migration irrelevant. Deploy order: the usual one (`migrate` runs both migrations, then `api` and `worker` start); a build that
starts first simply does not read the tables until they exist. Rollback order: flags off, wait for runs to end (or accept
step 1's FAILED children), deploy the older build, run `20261116170000`'s rollback, then `20261116160000`'s.

**Tests.** API unit: `refine-schema.spec.ts`, `refine-plan.spec.ts`, `refine.runner.spec.ts` (a scripted fake model: first look,
accepted and rejected steps, watch, the step cap, every gate and cap, busy/timeout/invalid answers, admin decided, deadline, a
child that left), `refine-judge.spec.ts` (the judge's wait, the refine keys, the vendor state). Worker unit:
`refine-unit.test.ts`, `refine-jobs.test.ts`, `pipeline.refine.test.ts`, queue routing. Blender (opt-in):
`repair/refine.integration.test.ts` on a generated box with a front hole, an open tube end and a loose speck (debris removed,
hole closed, tube capped, step checks green, 512 px views; the suspected side and the largest component refused) and slice 1's
sled-on-slab turned so its slab is a wall on the left (removed through the turned floor removal).

**First paid trial (owner's chairs, rule 33 d).** The stored copy of chair 2 has no frames, so INSPECT needs a new scan on the
test stack (frames kept, consent at the required version). Before it: the database check on a disposable database, then this
build and its migration on the test stack. Test stack only (the owner is its only vendor; the exception to deviation 15):
`SCAN_REPAIR_VERSION=v2`, `SCAN_REPAIR_FLOOR_REMOVAL=on`, `SCAN_REFINE_ENABLED=true`, `CAPTURE_REFINE=on`,
`CAPTURE_JUDGE_ENABLED=true`, the capture budgets above 0. He reads the result on the admin page; the phone stops checking at 10
minutes, and on the web a run that changed nothing shows as a rejected version. Read the ledger first. Expected per run: 1 to
4 INSPECT calls (one look at c0, one after each of up to 3 steps) of 0.10 to 0.15 USD plus the final judgement (0.10 to 0.15),
about 0.25 to 0.75 USD, refine calls capped at 1 USD a run; three runs of chair 2 for R12's "3 of 3": about 1 to 2 USD of the
10 USD of rule 33 d. *(Slice 2b, below, replaces the last two limits.)*

### 12.1 As built: slice 2b, the vendor sees only the refined model (2026-11-16, not committed, not reviewed)

Rule 32 c, RQ3 and RQ6 defaults (rule 33). Nothing changes without a refine run: with `SCAN_REFINE_ENABLED` off no version
carries `refinement`, and the phone and web behave exactly as before (tested). The gating is not held back; only the new
sentences are (rule 29, §7.1).

- **API** (`capture-ai/refine-projection.ts`, `vendorRefinement`; no shape change in the OpenAPI document, which does not
  describe this response): `REFINED` now carries a closed `by: 'AI' | 'CLEANUP'` (`AI` only for an enforced run with an
  accepted step, or that ended `NOTHING_TO_FIX` / `MAX_STEPS` after looking), so that "compared with the photos" is never said
  of a clean-up-only model (watch/off mode, no frames, no consent, a cap, a failed first call). A refined child an admin later
  rejects stays `REFINED` (2a reported it `RAW`, which the pages would have hidden as "nothing changed"). A `RAW` end with
  `NOTHING_TO_FIX` in watch mode is projected as reason `WATCH` (the AI may have fixed faults that were not shown).
- **Phone** (`StatusScreen.tsx`, `polling.ts`, new `refinement.ts`): the root in review is followed to its `refine-v1` child as
  any checkpoint child; while it is `RUNNING` the status line is the refining sentence (held: `status.CONVERTING`) and AR is
  never offered (the shown version is the processing child; the root's USDZ is not used). The first `RUNNING` answer moves the
  poll deadline to 25 minutes from the screen's start (`assetPollLimitRefining`, `pollScanAsset`'s `extendTo` / `limitMs`); the
  timeout line is then `pollTimeoutMinutes` (held: `noNeedToWait`); `pollTimeout` ("10 dakika") only after the 10-minute limit.
  `REFINED`: the child is shown and its USDZ previewed, with `refine.done` when `by: AI`. `RAW`: the existing fallback shows the
  root (the uploaded scan) and previews its USDZ, with `refine.nothing` (`NOTHING_TO_FIX`) or `refine.raw` (any other reason;
  none for `ADMIN_DECIDED`). A refined child an admin turned down falls back to the root without a refinement line. Frames
  not sent: `evidenceNotSent` ("not affected") only while no refine run was seen; then `evidenceNotSentRefine` (held: no
  line). Other approved phone sentences checked and still true: `noNeedToWait`, `status.*`, `tips.server`, `tips.walk`,
  `keepOpen` (before upload), `preview`, `hold.*`.
- **Web** (`VendorModelPage.tsx`, new `vendor/refinement.ts`; `VendorProductEditPage.tsx`'s version list): a `RAW` refined child
  is not listed (`vendorVisibleAssets`), so the newest version is the root, shown with its own 3D view and the raw-state line.
  The root's 3D view is not offered while its child runs (`vendorModel.processing` / held `refine.running`) or while a refined
  child is in review or live (`vendorModel.noPreview`); its history label is then `version.raw` (held: its status label). A
  running child's lock box no longer says "converted to GLB" (the refining text instead). `VendorAsset` gains
  `repairSourceAssetId` and `refinement` (both already in the response).
- **Not done here:** `USE_PHOTO_ROUTE` is still in a scan's advice (deviation 12, RQ7); admin lines of R8; a sentence for a
  clean-up-only refined model (none drafted; it shows no line).
- **Release conditions for the held sentences:** (a) `RUNNING` carries no mode, so in watch mode (RQ5's default off the test
  stack) `refining`/`running` ("being … corrected") and `raw` are imprecise: release with `CAPTURE_REFINE=on`, or add the
  mode to the projection first. (b) 2a: when FINALISE's final candidate fails validation, `raw()` keeps the run's stored
  end reason, so a run with accepted steps can project `RAW`/`NOTHING_TO_FIX` and read "no fault was found"; FINALISE should
  record its own reason for that end. (c) `evidenceNotSent` still shows for the first seconds before the child is named.
- **Tests:** phone `objectCaptureRefine.test.tsx` (parser, sentence choice, `pollScanAsset` deadline, RUNNING / REFINED / RAW /
  admin-rejected / flags off, held and released); web `VendorModelPage.refine.test.tsx` (the same states, history, lock box,
  edit-page filter helper); API `refine-judge.spec.ts` (the projection's new cases).

## 12.2 As built: slice 3, T3 part replacement (2026-11-21, not committed, not reviewed)

Plan rules 19, 32 b (part D in scope), 33 a/b, 34 b, 37. Behind `CAPTURE_REFINE_TIERS=T1,T3` (accepted values `T1`, the
default, and `T1,T3`). Nothing deployed, migrated or called; no paid call was made.

**Locate (API).** `refine-inspect-v2` (prompt and schema): REPLACE_PART is available; every finding carries a required closed
`material` (CHROME, BRUSHED_METAL, PAINTED_METAL, WOOD, PLASTIC, FABRIC, LEATHER, UNKNOWN) "as the cited photos show it". The
prompt asks for one finding per tube, boxes in two views at right angles around that tube only, frames that show it intact.
`refinePlan` (plan-v2): a T3 op `replace_tube` for (MELTED_SURFACE | MISSING_PART) + REPLACE_PART, only with T3 on, HIGH
confidence, a cited frame, product kind CANTILEVER_CHAIR / FOUR_LEG_CHAIR / TABLE, part LEG / SLED_RUNNER / CANTILEVER_TUBE /
STRETCHER / RAIL / ARM_TUBE, shape ROUND_TUBE, regions in two views along different axes, not on the suspected side, not tried
before, at most 6 parts a run, 4 a step; material CHROME -> `metal_chrome`, anything else -> the scan's own colour. One tier
per step, T1 first (a T3 finding waits, `LATER_TIER`). New refusals: `NOT_T3_CLASS`, `NOT_ROUND`, `NEEDS_TWO_VIEWS`,
`PART_CAP`, `LATER_TIER`.

**Fit and replace (worker, `repair/tube.py`, run inside `refine.py` after analyse.py, floor.py and repair.py's definitions).**
1. The two regions' prisms through the known cameras meet in one 3D box (+1 cm); no visibility ray, so the hidden side of the
   tube is in it. Front + back (one axis) -> `REGION_NOT_3D`.
2. Seeds: sample points in the box, local axis by PCA, a planar cross-section of the mesh across it, Kasa circle fit (floor.py's
   `floor_fit_circle`, one trimmed refit). From the best seeds the tube is followed both ways along its own tangent, a
   section every 6 mm. Kept: rms <= 2.5 mm, >= 7 of 12 sectors, radius within max(2 mm, 25 %) of the running median. After
   following, the reference radius is the median of the best-fitting half; sections more than max(2 mm, 20 %) off it are
   unkept, as are isolated kept sections. Unkept runs longer than 15 cm end the span; unkept sections past the last kept
   one are dropped. The span is always first kept -> last kept section: a tube is never extended past surviving geometry.
3. Radius: median, or one straight taper when it fits clearly better. Centreline: kept centres (symmetric window of kept
   neighbours); an unkept run is bridged by a cubic Hermite between its kept ends with their own tangents (each within 60° of
   the chord, else `BRIDGE_BENT`); no surface at all (a gap) at most 6 cm.
4. Faces whose centre is in the box, inside the span and within the envelope (kept: r + max(4 mm, 0.35 r); unkept: the section
   reach) are deleted whole; loose fragments this leaves wholly in the box (<= 1 % of the surface) go too. The deletion must open
   exactly two loops round the two ends. An extra loop on an unkept run means the tube is fused with another part there (the
   owner's uprights where they pass the seat): the span is split there and the longest kept stretch is tried (up to 3 splits);
   an extra loop elsewhere -> `CUT_NOT_CLEAN`. A swept tube (24 sides, a ring every 6 mm, parallel-transported frames) runs
   between the two cut loops and is zipped to each through the loop's exact vertices (a jagged cut may step back <= 0.35 rad),
   so the model stays as closed as it was.
5. Refusals per operation (the step keeps the others): `NOT_TUBULAR`, `NO_GOOD_ENDS` (fewer than 4 kept, or damage next to the
   span with no kept tube beyond it, e.g. a blob up to a free end), `FIT_TOO_NOISY`, `COVERAGE_TOO_LOW`, `GAP_TOO_LONG`,
   `BRIDGE_BENT`, `CUT_NOT_CLEAN`, `LOOP_WINDING`, `TOO_SHORT`, `JOIN_MISMATCH`, `PASSES_THROUGH`, `OUTSIDE_ENVELOPE`,
   `REMOVAL_TOO_LARGE`, `OVERLAPS_OTHER`, `TWIN_MISMATCH` (two tubes of one part kind in a step whose radii differ by more than
   max(2 mm, 20 %); a twin only cross-checks, it never supplies a tube), `ON_SUSPECT_SIDE`.
6. Material: `metal_chrome_refine` (Principled, metallic 1, roughness 0.08, base 0.8 grey; `metal_chrome` of
   `MATERIAL_LOOKS`; the editor treats metalness > 0.5 as metal) or the median texel colour of the tube's own kept-section faces
   (`COLOUR_OWN`, `COLOUR_FALLBACK` grey when no texel reads). Never frame pixels.

**Checks (rule 19; `refine-checks.ts` `TUBE_LIMITS`, the one source of the numbers, also sent to tube.py).** On top of the
slice 2a step checks (size valid and not further from the declared size, bounds vs the step's input within 2 cm unless the
removed extent set the bound, open/non-manifold edges not more, faces outside the deletion unchanged): `TUBE_FIT` (>= 4 kept,
kept rms <= 3 mm, radius spread p90-p10 <= 3 mm after the taper, coverage >= 40 %, 4-40 mm radius), `TUBE_ENVELOPE` (>= 95 %
of the new tube's vertices inside the old surface or within 4 mm of it, where old surface existed; gap <= 6 cm), `TUBE_JOINS`
(two cut loops, median radial mismatch at each join <= 3 mm), `TUBE_CLEAR` (the new tube crosses no kept face, no kept face
inside it), `TUBE_IN_REGION` (no face removed outside the region), `TUBE_REMOVAL_SHARE` (<= 25 % of the surface).

**Two of two (R6.3).** The first INSPECT of a T3 candidate that accepts it stores `vote: 1` and leaves the APPLY undecided; the
runner then makes a second INSPECT of the same candidate in the same hop, through every gate and cap again (`vote: 2`). Accepted
only when both accept (every op FIXED, no new major fault in a region, score not 10 lower); a second look that disagrees
rejects it (`SECOND_VOTE_<code>`); a first look that rejects costs no second call. A run that ends between the two (cap,
deadline, consent, a failed call) rejects the step `NO_SECOND_VOTE`; a T3 step is never accepted on one vote. No migration:
`reject_code` is free text and the votes live in the INSPECT row's `result` jsonb.

**Cost.** One extra INSPECT per T3 step, only when the first look accepts it: 0.10-0.15 USD uncached (R9). A scan with one T3
step: c0 look + T3 look x2 (+ one look per T1 step) + the final judgement, about 0.46-0.75 USD, inside rule 33 a's 1 USD (the
cap reserves 0.36 USD before each call, so a run makes about 4-5 calls before `SCAN_CAP`; a cap before the second vote rejects
the step). The vendor's daily count and the 120 USD month are unchanged.

**Admin projection.** `GET admin/assets/:id` `refine.steps[].ops[]` of a `replace_tube` carry `material`, `secondVerdict` and
`fit` (finite numbers only: radius, taper, kept rms, spread, coverage, length, kept/sections, bridged, gap, splits, envelope
share, crossings, inside faces, removed/added faces and area, twin radius, join steps); before/after views per step as in 2a.
`repair_metadata.refine.ops` carry `tier` (T1/T3) and `material`. Not in the OpenAPI document (as 2a), so no client change.
No vendor sentence is new; the admin page still shows codes (R8's admin line "Boru parçası yenilendi / Tube part replaced"
is not built).

**Deviations.** (1) No new flaw codes (MELTED_TUBE, BROKEN_LEG): the schema already says it as (MELTED_SURFACE | MISSING_PART) +
tubular part + ROUND_TUBE + REPLACE_PART, and `CAPTURE_FLAW_CODES` is the judge's list (a judge prompt bump would re-judge every
scan in review, R8). (2) The tube is built in Python, not with scene-engine's `frustumMesh` / `ringMesh`: one swept, zipped tube
needs the cut loops' exact vertices in the same process; separate frusta and torus arcs would overlap. (3) Square tubes are
refused (`NOT_ROUND`). (4) Slice kept limit 2.5 mm, not R4's 2 mm (the owner's chrome sections fit at 1.2 / 2.4 / 4.7 mm
p10/p50/p90 in slice 1). (5) The two votes see the same inputs (independent samples, not independent evidence). (6) The radius
spread limit and the "damage beyond the kept end" refusal are additions to R4 (R4's "a profile" refusal).

**Tests.** API: `refine-plan.spec.ts` (T3 rows, refusals, tier order, v1 answers without material, part counter, pending second
vote), `refine.runner.spec.ts` (T3 off; two FIXED looks accepted; second look disagrees; first rejects with no second call; a
cap before the second vote -> `NO_SECOND_VOTE`), `refine-schema.spec.ts` (material closed and required), `refine-projection.spec.ts`,
`env.schema.spec.ts`. Worker: `refine-unit.test.ts` (plan-v2 contract, the tube checks, the concatenation and arguments).
Blender (opt-in, `tube.integration.test.ts`, fixtures `generate_tube_fixtures.py`): synthetic tubes of radius 12 mm, all
recovered with radius within 0.04 mm and every centreline sample within 3 mm of the truth:

| Fixture | Outcome | Radius (mm) | Kept / sections | Bridged (cm) | Envelope |
| --- | --- | --- | --- | --- | --- |
| straight + melted blob (2.2 r) | applied, chrome; refit after: no bridge, 11.93 mm | 11.97 | 47 / 60 | 8.4 | 1.00 |
| straight, broken (4.8 cm gap) | applied, own colour; two pieces become one, 0 open edges | 11.98 | 43 / 50 | 4.8 (gap) | 1.00 |
| sled pair, blob on each runner, through the 6 cm bend | both applied, twins agree | 11.97 / 11.97 | 85 / 95 | 6.6 | 1.00 |
| tapered leg 10 -> 15 mm, blob | applied, taper 12.5 mm/m (true 11.9) | 11.6 mean | 34 / 47 | 8.4 | 1.00 |
| radius jumping 10-14.5 mm | `FIT_TOO_NOISY` | | | | |
| blob up to the free end | `NO_GOOD_ENDS` | | | | |

Plus `REGION_NOT_3D` (front + back) and `NOT_TUBULAR` (a block's corner). The 2a refine and slice 1 floor Blender tests still pass.

**Owner's chair (2026-11-16 model, read-only, no frames; hand-written locate answer for 2 runners and 2 uprights, chrome).**
c0 = slice 1's floor removal, as PREPARE makes it. One Blender call, 2.6 s. Outputs (six 512 px views before and after,
metrics, checks, the locate answer) in `~/.claude/jobs/68d19766/tmp/part-replace/`.

| Op | Part | Outcome | Numbers |
| --- | --- | --- | --- |
| o3 | upright (x -0.29) | applied, chrome | r 9.3 mm, kept rms 1.2 mm, spread 1.0 mm, 49/49 kept over 28.9 cm, split once at the seat (fused), joins 0.5 / 2.6 mm, envelope 99.9 %, 0 crossings |
| o4 | upright (x +0.29) | applied, chrome | r 8.3 mm, kept rms 1.0 mm, spread 1.7 mm, 48/48 kept over 28.3 cm, split once at the seat, joins 0.8 / 1.2 mm, envelope 99.8 %, twin radius 9.3 mm agrees |
| o1 | runner (x -0.29) | `NO_GOOD_ENDS` | only 9 sound sections (4.8 cm, r 10.5 mm) before melted tube to the box's end |
| o2 | runner (x +0.29) | `OUTSIDE_ENVELOPE` | r 10 -> 16 mm along it; best stretch 18 cm, taper 21 mm/m, envelope 93.5 % < 95 % |

Step checks all green (size, bounds unchanged, 0 open edges before and after, faces outside unchanged, tube checks). The
uprights come out straight; the runners stay as scanned: their swelling runs to the bend with no sound tube beyond it inside
the cited box, and slice 3 does not invent the missing radius. Open: the runners' radius (10-16 mm) versus the uprights'
(8-9 mm) of what is one bent tube on the real chair; a box reaching through the bend might anchor the runner on the upright,
but its swollen stretch (about 25 cm) is longer than the 15 cm bridge limit. Needs the owner's look in AR and a real INSPECT on
the test stack (no frames here, so neither the located boxes nor the two votes were exercised on this chair).

### 12.3 As built: rule 38 and the review of slice 3 (2026-11-21, after c5ea35f5; not committed, not reviewed)

**Rule 38, the sound-part fit (`tube_replace_sound_part`).** Tried when the sound-ends fit of 12.2 refuses for damage
(`NO_GOOD_ENDS`, `COVERAGE_TOO_LOW`, `FIT_TOO_NOISY`, `GAP_TOO_LONG`, `OUTSIDE_ENVELOPE`, `JOIN_MISMATCH`, `BRIDGE_BENT`), and
preferred over a sound-ends fit that would leave damage next to its span (`damageBeyond`). The tube is traced from the region
through the whole model (`tube_trace`: a section every 6 mm across its own direction, circle rms <= 6 mm, stops after 3 sections
with no such circle, at most 1 m each way); everything one trace reaches is one tube, continuous through the scan's own surface
(through a bend included). The radius is the **thinnest sound run** of that trace (>= 8 sections, each rms <= 2 mm, radii within
1.5 mm p90-p10): a chrome scan only swells, so the thinnest sound measurement is the unthickened one and keeps the new tube inside
the old surface; never a twin, never a guess. The span is the trace's longest block inside the region; its centreline the
sections' own centroids (equal weight per 30° sector), smoothed over up to 3 neighbours each side; the delete envelope each
section's own (swollen) radius + max(4 mm, 35 %). At each end the new tube widens to that end's own radius over 3 cm (smoothstep)
so the join meets the cut; an end swollen past 1.5 x the sound radius is refused (`JOIN_SWOLLEN`); a span with nothing swollen
(> 1.15 x or rms > 2 mm) is `NOTHING_SWOLLEN`; no sound run `NO_SOUND_PART`. The joints, envelope, crossings, details, prisms
and removal checks are the same build as 12.2 (`tube_build`). Recorded: `mode: SOUND_PART`, `soundPart` {radius, rms, spread,
sections, distance along the tube to the span, `at`: where it was measured}, `endRatios`, `swollen`, `traced`; the admin
projection shows it as `radiusFrom` ("radius from the sound part at …"). Step check `TUBE_FIT` in this mode: sound part >= 8
sections, rms <= 2 mm, spread <= 1.5 mm, the tube's radius equal to it, both end ratios <= 1.5.

**Review minors.**
1. Second look: the frames in the reverse order and the six views in the order bottom, right, top, left, back, front; its cited
   frame numbers are mapped back. Same frames and renders (no other subset exists: the set is at most 10 frames and all are
   sent); two looks of different readings, not of different evidence.
2. Caps: before every refine call `spent + worst case (0.36 USD) + the judgement's reserve <= 1 USD`; the reserve is the run's
   dearest INSPECT so far (a judgement sends the same frames and renders, R9), or the judgement's worst case (0.32 USD) before
   any look. A T3 step is planned only when `spent + 2 x 0.36 + reserve <= 1 USD` (else the run ends `SCAN_CAP`), so both looks
   are paid for before the first. The refine calls are capped by worst case; the judgement by the run's measured look: the
   total stays within 1 USD unless the judgement costs more than the run's dearest look. The gate's confirming judgement near
   the threshold (rule 31) is not reserved (rare, approved as always allowed). With 0.12 USD looks a T3 step fits only right
   after the first look (0.12 + 0.72 + 0.12 = 0.96): on the owner's chair the floor goes in PREPARE, so the first step can be T3;
   a T1 step before it leaves no room for a T3 step.
3. Slice limit back to R4's 2 mm: the owner's uprights still pass (48/48 kept, kept rms 1.0 / 1.2 mm), the 2.5 mm of 12.2 is
   gone. Synthetic noisy chrome (every vertex jittered +-2 mm, blob in the middle) is replaced at radius 12.05 mm (kept rms
   0.9 mm, 47/60 kept, envelope 99 %); +-6 mm jitter is refused (`NO_GOOD_ENDS`, sound part `NO_SOUND_PART`).
4. Joins: the median radial step <= 3 mm and now the max <= 8 mm (measured 6.0 mm at the owner's upright's seat join; one
   jagged vertex of a cut through 1 cm triangles), and the R4 penetration: how far the new tube's body reaches past the cut
   into the kept surface, <= one radius (0 by construction: its end ring lies just past the loop's furthest vertex; the zipper
   band's length is recorded as `band`, 10-27 mm on the chair). Crossings now include the zipper bands (a band triangle may
   touch only kept faces at its own loop's vertices) and two new tubes of one step may not cross (`TUBES_CROSS`). Test:
   two crossing tubes; the replacement never passes through the other tube.
5. Details: a span is refused (`DETAIL_IN_SPAN`) when a section of its delete band has 1 to 4 of 12 sectors reaching beyond
   r + max(1 cm, r) while at least 6 stay within r + 4 mm (a lug, weld or glide; a swollen tube swells all round and is
   judged against its own section radius). The closed schema cannot name such a detail, so it is never deleted by a bridge.
   Test: a 3 x 1 cm lug on a sound tube (5 sections flagged).
6. `TUBE_IN_REGION`: tube.py counts deleted faces whose centre is outside any cited prism (refine.py's projection and slack;
   `OUTSIDE_REGION` refusal), and the step check projects each removal's extent into every cited region box (`extentInRegions`).
7. The 25 % limit is per scan: the step check adds the surface the run's accepted T3 steps replaced, over the input of the
   first of them (`priorTubeArea`).
8. A part replacement's tried key names the instance: per cited view, the third of the render its box's centre lies in
   (`partInstance`); T1 keys unchanged. A rejected left runner no longer blocks the right one.
9. With only T1 on, the call is slice 2a's exactly: `refine-inspect-v1` prompt (pinned by sha256) and schema (no material);
   `refine-inspect-v2` only with T3 on. v2 verdicts carry the replaced part's material.
Nits: a tube given chrome is kept only when both looks' verdicts call it CHROME (`MATERIAL_NOT_CONFIRMED`); the chrome look is
read from scene-engine's `MATERIAL_LOOKS.metal_chrome` and sent to tube.py; the deadline is read again from the database before
the second look. A pinched cut (a vertex where the kept faces fall into two fans) is cleaned by taking that vertex's faces into
the deletion inside the box and span, or giving way where they lie outside (`tube_clean_cut`).

**Owner's chair, again (hand-written locate, chrome; the runners' bottom-view boxes widened by 3 % of the render to cover their
swollen inner side: `locate.json`, the 12.2 answer is `locate-v1.json`).** One Blender call, 13 s; every step check green; 0 open
edges before and after; height 870.6 -> 866.4 mm (the swollen runner undersides).

| Op | Fit | Radius | Numbers |
| --- | --- | --- | --- |
| o1 runner (x -0.29) | sound part | 9.30 mm from the same tube's upright at (-0.285, 0.202, 0.234), 51 sections, rms 1.2 mm, 4.2 cm past the region, through the front bend | 47 cm replaced, 73 of 79 sections swollen, end ratios 1.32 / 1.12, joins 1.8 / 0.7 mm (max 4.3), envelope 100 % |
| o2 runner (x +0.29) | sound part | 11.30 mm from the same tube's back crossbar at (-0.107, 0.021, -0.314), 14 sections, rms 1.6 mm, 38.6 cm along the tube (its front bend is lost in the trace) | 47 cm, 59 swollen, end ratios 0.88 / 0.99, joins 1.3 / 1.7 mm (max 5.2), envelope 98 % |
| o3 upright | sound ends | 9.29 mm | 48/48 kept, rms 1.2 mm, joins 0.5 / 2.1 mm (max 6.0), envelope 99.9 % |
| o4 upright | sound ends | 8.31 mm | 48/48 kept, rms 1.0 mm, joins 0.8 / 1.2 mm, envelope 99.8 % |

Twins agree within the limit (runners 9.3 / 11.3 mm: 2.0 mm <= max(2 mm, 20 %)). Renders: `after-*` (this run), `after-v1-*`
(12.2), `before-*`, metrics `metrics.json` / `metrics-v1.json`. Open: the two runners take different sound parts (upright vs
crossbar), so their radii differ by 2 mm though they are one tube on the real chair; the swollen remains at the bends stay as
scanned (outside the boxes); the box widening is a hand-written choice that a real INSPECT may or may not make.

**Tests added.** API: the T1 prompt pinned, v1/v2 answers, instance keys, the reserve and the T3 affordability, the second look's
reversed frames and view order, `MATERIAL_NOT_CONFIRMED`, the deadline re-read (`NO_SECOND_VOTE`), the projection's `radiusFrom`.
Worker: the sound-part, joins, details, prism and per-scan checks. Blender: noisy and rough chrome, the lug, a sled runner swollen
up to its bend (sound-part fit, radius 11.97 mm from the upright beyond the region, centreline within 3 mm), a swollen tube with
no sound part (refused), crossing tubes.

### 12.4 As built: the owner's partial scan of 2026-11-26 (A + B + E and the sentence fix; not yet run on the test stack)

**The scan.** The owner scanned the red cantilever chair in place, about 90 degrees round (`oc_test_1115`: root
`01a21768…`, refined child `f741679f…`, run `9d47ef80…`). Judge 38 (layout 40, detail 32, materials 55), held. INSPECT found
five faults: f1 floor fused (HIGH); f2 and f3 chrome cantilever tube melted (`REPLACE_PART`, MEDIUM); f4 seat and f5 arm
(`SMOOTH`). Nothing was applied, and the run ended `NOTHING_TO_FIX` for 0.2536 USD in all (precheck 0.0023, refine 0.1349,
judge 0.1164). The capture box had cut the floor at its front edge: two open loops at z = +0.4848 m, about 1 cm up, 30 open
edges. Depth came out 0.970 m against the declared 0.75 m. Camera poses came from the device: `framePosesStatus` OK, 10 frames.

**Why nothing was applied.**
1. `fused_floor` refused every open model (`FLOOR_OPEN_MESH`), so neither PREPARE nor the APPLY step could measure the floor.
2. `refinePlan` took a T3 finding only at HIGH confidence, so f2 and f3 were refused (`LOW_CONFIDENCE`). The re-plan after the
   floor's rejected try came out empty: `NOTHING_TO_FIX`.
3. No T1 row exists for `SMOOTH`; it belongs to T2 (slice 4).
4. The vendor saw "no fault that could be fixed was found" beside the hold card's "resembled your product too little".

**What changed (owner's go, 2026-11-26).**
- **A (`analyse.py fused_floor`, `heuristic.ts detectFusedFloor`, contract fields `openEdges`, `openTop`).**
  - An open model is measured when it is not non-manifold and its open edges all lie within `FLOOR_MAX_TOP` (5 cm) of the
    lowest point. It is detected only when they also lie below the cut.
  - `floor_caps` still refuses any loop off the cut plane, and `assertFloorRemoval` now requires such a child to come out
    closed.
  - Reports made before these fields existed stay refused as before.
- **B (`refinePlan`).** A T3 finding needs HIGH or MEDIUM confidence; LOW is still refused. The two votes (R6.3) and tube.py's
  own checks are the guard. The plan version stays `plan-v2`, because the worker reads the same shape.
- **E (`recordPlanning`, `unfixedFindings`).**
  - Each time the API plans from a look, it writes `planning-v1` {tier, planned, refused[]} into that INSPECT step's `plan`
    column, which a look does not otherwise use. No migration.
  - FINALISE copies the last look's refused findings into `repair_metadata.refine.unfixed`.
- **The sentence.**
  - The vendor projection reports `RAW` `NOT_FIXED` when an enforced run ended `NOTHING_TO_FIX` with unfixed findings. The phone
    and the web then show the already-approved "could not be corrected automatically" line; no new sentence.
  - A refined child with no accepted step and unfixed findings is `by: CLEANUP`, so it gets no "fixed" line.
  - The end reason in the database is unchanged, because of its CHECK constraint.
  - A held scan shows the hold card without a refinement line, on the phone and the web.

**Tests.**
- Planner: the owner's stored answer gives the floor first, then both tubes as `replace_tube` with chrome.
- Runner: the planning is recorded.
- Projection cases: `NOT_FIXED`, empty `unfixed`, and `CLEANUP`.
- Worker: `unfixed` in the summary, and the parser.
- Floor decision: open below the cut is taken; open above it, at it, or from an old report is refused; non-manifold is refused.
- Gate: an open root's child must be closed.
- Blender fixtures:
  - `sled_on_open_slab`: removed, the child closed, three round loops.
  - `sled_on_open_slab_seat_hole`: not measured.
- Phone and web: a held scan has no refinement line. Both tests fail without the change.

**Not yet shown on the real scan.** It needs the test stack moved to this commit and the paid re-run (0.6 to 1.0 USD estimated).
