# OC-12 — The measured-skeleton route: a product model fitted to measurements

Owner decision: plan rule 39 (2026-11-26). Branch `feature/object-capture`. Research and the option table were given to the
owner in the session of 2026-11-26 (sources there): photogrammetry and splatting give only the seen surface and carry
AGPL/GPL/research-only parts in their default builds; image-to-3D models are not faithful to a specific product (Home3D
furniture F1@0.01 about 0.6 after scale normalisation); LiDAR gives metric scale (about ±1 cm) but is sparse on thin parts.

## 1. Idea

A scan and the photos are **measurements**, not the model. Claude picks a **category template** (its parts and how they
join); fixed code **fits** the template's numbers to the measurements; the surfaces come from our **material list**; an
unseen side is closed by the template itself and labelled. The judge, the gate, admin review and the refinement layer's
tube measurement stay.

## 2. Stages (one commit each, tests with each)

| Stage | Content | Proof without the owner |
| --- | --- | --- |
| S0 | Plan rule 39, this spec | — |
| S1 | `packages/photo-model/src/fit/`: templates (cantilever chair, four-leg chair, box cabinet), the fitter (declared size + metric point cloud + per-view silhouettes later), the material choice per part, the "not shot" label, a fit report | Synthetic products: a known template sampled to points with noise and with only a 90° arc visible; the fit recovers the size and the tube radius |
| S2 | The cost model with the price as a variable (`fit/cost.ts`) | Unit tests; numbers from measured calls (OC-08, OC-10a, the 2026-11-26 run) |
| S3 | Fitted parts → GLB (the scene-engine mesh layer), the six renders, the judge on it | A synthetic chair GLB passes `validateGlb` and the existing review renders |
| S4 | Test-stack ARKit capture screen: frames, depth maps, camera poses (behind a flag) | Unit tests of the JS side; the Swift side compiles |
| S5 | Server: depth + poses → metric point cloud → S1 fit; Claude chooses the template and the material per part | The owner's stored 2026-11-26 scan as a recorded input (no new shot) |
| S6 | Experiments D2–D6 within 8 to 12 USD | Numbers per experiment |
| Last | The owner's hand tests, in one list: tape measurements (D1), a scan with the new screen, other people trying it (D7) | — |

## 3. S1 contract

- **Coordinates:** glTF, metres, y up, the product on y = 0, centred in x and z. The front faces +z.
- **Templates:** `cantilever_chair` (two sled runners joined by a front bend, two uprights, a seat slab, a back slab),
  `four_leg_chair` (four legs, seat, back), `box_cabinet` (a box body, optional plinth, optional doors). Every part is a
  primitive the fitter can measure distance to exactly: an axis-aligned box, or a round tube along a polyline.
- **Parameters:** each template has a small set of numbers (overall width, depth, height, seat height, tube radius, slab
  thickness and so on) with bounds. The template computes its parts from them.
- **Fit:** minimise a robust point-to-part distance (Huber, δ = 1 cm) over the points, plus a penalty pulling the model's
  bounds to the declared size (weight set so a 1 % size miss costs about as much as a 1 cm point residual). Deterministic
  coordinate search with shrinking steps, no randomness, a bounded number of evaluations.
- **Unseen side:** points cover only what was seen. The template fills the rest; the report lists which template faces
  had fewer than a set share of points near them (`unseen`), and those carry the label.
- **Report:** fitted parameters; the fitted size against the declared one per axis; residual RMS on the points; unseen
  faces; the material per part with its source; evaluations used.
- **Materials:** one list entry per part from our material list (`@keyif/scene-engine` `MATERIAL_LOOKS` presets), chosen
  by a hint per part (Claude's in S5; given in the tests). Never a texture taken from a model.

## 4. Acceptance of S1 (synthetic)

- Full view, noise ±3 mm: size within 1 cm per axis, tube radius within 2 mm, residual RMS under 4 mm.
- Only a 90° front-left arc seen (back and right side unseen): the same size limits, helped by the declared size; the
  back and right faces are reported unseen.
- No points, declared size only: the template at the declared size, every face unseen.
- A wrong declared size (20 % too deep) with full points: the fit follows the points, and the report flags the declared
  size as disagreeing (more than 3 %).

## 5. Out of scope now

Silhouette fitting from photos (S5), Android depth, soft shapes (sofas), the GLB and the vendor UI (S3, later), any
change on the live server.

## 6. As built: S1 (2026-11-26)

`packages/photo-model/src/fit/` (templates, primitives, fitter, materials; not yet exported from the package index, S3 will). The spec's four
acceptance cases pass for all three templates (synthetic, ±3 mm noise): with the declared size equal to the truth, size
error 0 mm, radius error ≤ 0.13 mm, RMS 1.7 mm, 58-116 evaluations, ≤ 140 ms; the declared depth 20 % too large is followed
back to the points within 0.83 mm and flagged; no points gives the template at the declared size, every face unseen.

**Open (S1b), found by a harder added case (e)**: every axis declared 2 % too large, only the front-left arc seen. Size
errors width 8.8-15.4, depth 7.7-11.2, height 16.4-17.2 mm (target 1 cm not met; the test guards at 2 cm); the four-leg
chair's leg radius misses by 2.6 mm; the cantilever chair reports no unseen face there. Cause: the size weight (1 % ≈ 1 cm)
holds the fit at the declared size below the 3 % flag, even on an axis whose two ends are seen. Fix next: follow the points
on an axis whose two ends are both covered, and measure the unseen report against the fitted parts' own faces.

## 7. As built: S1b (2026-11-26)

The rule for an axis's size (`fit.ts`, pass 2):
- An axis follows the points when the points' own extent agrees with the declared size within 3 %. A seen edge refines a
  slightly wrong listing: a front face shows the whole width, a side the whole depth, and the height's extent is the
  points' top because the floor is y = 0.
- An axis that disagrees by more than 3 % follows the points only when both of its end faces are seen on a model built
  at the points' extent.
- Otherwise the axis keeps the declared size and reports `source: 'declared'` with its `unseenEnds`.
- Every unmeasured end is added to `unseen`, so its face carries the "not shot" label. The old "must halve the residual"
  gain test is gone.

Measured results (synthetic, ±3 mm):

| Case | Size error | Radius error | Unseen faces |
| --- | --- | --- | --- |
| (e) every axis +2 %, front-left arc only | ≤ 1.76 mm, all three templates (was 7.7–17.2 mm) | ≤ 0.56 mm (was 2.6 mm) | `right` always listed |
| (f) back 30 % never seen | depth stays declared, `unseenEnds: ['back']` | — | `back` |
| (a)–(d) | ≤ 0.77 mm; the +20 % declared depth is followed within 0.72 mm | — | — |

## 8. As built: S3 (2026-11-26)

`fit/blueprint.ts` turns the fitted parts into the existing blueprint, then into the existing builder and GLB writer
(`fitToBlueprint`, `fitToGlb`):
- **Parts:** a box is a blueprint box. A tube is one round cylinder per path segment; its two outer ends are pushed out by
  the radius, the fitted tube's round caps, so a leg stands on the floor.
- **Materials:** the material comes from the part's preset; the colour is measured when given (S5), else the preset's
  plain colour.
- **Unseen faces:** they become the blueprint's `uncertain` line "Not shot: …".
- **Exports:** the fit and the cost model are now exported from the `@keyif/photo-model` index.

What the tests prove, for all three templates:
- `packages/photo-model` `blueprint.test.ts`: the blueprint is schema-valid; no part is clamped, dropped, off the floor or
  off centre; the build reaches the fitted size within 1 mm; triangles ≤ 50k; the GLB is under 5 MB. A chrome hint gives
  exactly one metallic material, and a measured colour replaces the preset colour.
- `apps/worker` `src/photo-model/fit-glb.test.ts`: the GLB passes the worker's `readGlb`, `normalizeGlb`, `inspectGlb` and
  `validateGlb` against its declared size with no issue.

Not here, for S5: the six Blender review renders and the judge. They need the Blender worker and a call, and are run on a
recorded input there.

## 9. As built: S5a, depth frames to the product cloud (2026-11-26)

`fit/depth.ts` turns keyframes into the product's point cloud:
- **Back-projection:** each keyframe (LiDAR depth, ARKit intrinsics scaled to the depth size, camera-to-world pose) becomes
  world points. Only high-confidence pixels between 0.2 and 4 m are used.
- **Floor:** the most populated 5 mm band of the lowest 30 % of the points.
- **Product:** the points above the floor, joined through 2 cm voxels to the point nearest the first camera's line of
  sight. Furniture not touching it is left out.
- **Orientation:**
  - The footprint's sides come from the least-area bounding rectangle seen from above (0.5° steps).
  - The front's axis comes from the declared width when width and depth differ by more than 10 %; otherwise from the side
    the cameras look at most. The cameras then say which way it faces.
  - The floor goes to y = 0, and the cloud is centred on the middle of the seen extent.

Synthetic test (`depth.test.ts`): a floor, a cabinet turned 30° and a second box 0.5 m away; two 128 × 96 frames with
±3 mm noise; the declared size 2 % too large on every axis.
- The other box is excluded.
- The fit gives width 798.1 mm (truth 800), depth 398.3 mm (truth 400) and height 900.1 mm (truth 900), with RMS 1.1 mm.
  Back and right are reported unseen.
- Shot mostly from the side, the declared width keeps width and depth from being swapped.

**Open:** with an unseen back the cloud's centre lies nearer the front than the true centre; the fit keeps the declared
depth there and labels it. Still to come: the template and material choice by Claude, reading the S4 manifest, the
review renders and the judge (S5b).
