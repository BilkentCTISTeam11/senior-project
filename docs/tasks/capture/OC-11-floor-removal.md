# OC-11 floor removal — slice 1 of the AI refinement layer

Status: mini-spec, 2026-11-16, written before the code. Not reviewed by an architect, not approved by the owner.
Branch `feature/object-capture`. Plan: [OC-00-plan.md](OC-00-plan.md) rules 19, 20 and 32 (d): "a fused floor is
removed entirely: the slab goes, the parts it swallowed keep their own surface, nothing else is added". Builds on
repair v2 ([OC-07-scan-repair-v2.md](OC-07-scan-repair-v2.md), the outline of 07c "Clean stage"). The revision of
`OC-11-ai-directed-repair.md` happens elsewhere; this file is only the floor slice.

## Case

The owner's third hand test (2026-11-16): a cantilever office chair (red seat and back, black back panel and arm pads,
a chrome tube sled that stands on two runners and a crossbar). Apple's Object Capture fused a flat, floor-coloured,
irregular slab under the sled. Mesh closed (0 boundary edges), 25 000 triangles, bounds 0.615 × 0.676 × 0.884 m
(declared 0.60 × 0.75 × 0.87). Judge: `SURROUNDINGS_FUSED` (bottom, major). Repair v2 chose `none`.

Measured on the stored model with vertical rays every 5 mm (first solid interval of each column, heights above the
model's lowest point):

| Cells | Count | Underside p10 / p50 / p90 | Top p10 / p50 / p90 |
| --- | --- | --- | --- |
| Slab (thin, air above) | 11 254 | 8 / 13 / 18 mm | 22.2 / 23.4 / 24.6 mm |
| Sled tubes (rim of the slab) | 1 452 | 16 / 22 / 30 mm | 35 / 43 / 48 mm |

So the slab fills the inside of the sled's U, its top is flat within about 2.4 mm at 23 mm, its underside is lumpy,
and the runners lie on the slab's top plane with their lowest few millimetres inside it.

## Detection (deterministic, no paid call)

Python (`analyse.py`, Blender) **measures**; TypeScript (`heuristic.ts` `detectFusedFloor`) **decides**, so the
decision is unit-tested on evidence objects.

Measurement, on the welded analysis copy in the file's own frame (no turn):

1. A column grid over the footprint, cell 5 mm (coarser when the footprint needs more than 60 000 cells). Each column
   is cast upwards; entry and exit hits give the solid intervals. Needs a closed mesh (0 boundary and non-manifold
   edges), otherwise nothing is measured (`FLOOR_OPEN_MESH`).
2. **Candidates:** columns whose first interval ends at most 5 cm above the lowest point and whose next surface above
   is at least 3 cm higher (or absent): a thin layer with air over it.
3. **Layer top** `t`: the densest 6 mm window of candidate tops (1 mm bins); layer cells are candidates within 3 mm of
   the window's median; the **layer** is the largest 4-connected group of them.
4. Evidence: area; area of the core left after eroding the layer by 3 cm (a sheet, not a strip); top flatness (p90 −
   p10); tilt of a plane fitted to the top points; underside p10 / p50 / p90; thickness (median top − bottom);
   **support cells** (cells within 1.5 cm of the layer whose first interval starts at most 1 cm above `t` and rises
   more than 1 cm above it); the **cut height** (p95 of the layer tops + 1 mm); **stray low cells** (cells reaching
   below the cut in a group that does not touch the layer grown by 4 cm: another floor contact the cut would trim; a
   runner curving up into its front tube is one group with the layer); the extents and the projected areas (top,
   front, side; 4 mm cells) of everything above cut + 1 cm, and of the whole model above its lowest point + 1 cm;
   colour contrast (mean linear colour of the layer's top against the rest seen from above), null when the texture is
   unreadable.

Decision — a fused floor when **all** hold (constants in `FLOOR_LIMITS`, calibrated on one scan):

| Rule | Limit | Chair 2026-11-16 | Excludes |
| --- | --- | --- | --- |
| Large | area ≥ max(0.05 m², 15 % of the bounding footprint) | ≈ 0.28 m² | supports, runners |
| A sheet | eroded core ≥ 0.02 m² | — | strips (runners, a rail) |
| Low | `t` ≤ 5 cm and ≤ 8 % of the height | 23 mm | a plinth top, a low shelf |
| Flat | top p90 − p10 ≤ 5 mm, tilt ≤ 1.5° | 2.4 mm | rough surfaces |
| Product above | height ≥ max(0.15 m, 8 × cut) | 0.88 m | a rug or mat that is the product |
| Holds supports | ≥ 1 support cell, layer area ≥ 2 × support area | 0.275 vs 0.013 m² | a layer nothing stands in |
| Lumpy underside | underside p50 ≥ 4 mm **or** p90 − p10 ≥ 6 mm | 13 mm, 10 mm | a made plate standing flat on the floor |
| Nothing else low | no stray low cell | — | other feet or parts the cut would trim |

A plinth or a sofa's flat bottom has no air above its first interval and gives no candidates. A thin product without
anything above (a rug) fails "product above". The earlier hallway chair (2026-11-15) has four legs and no layer.
**Known limit:** a table's base plate whose underside the reconstruction made lumpy would pass; colour contrast is
recorded but does not decide (chrome against a pale floor is weak, one scan is no calibration).

No layer found, or any rule failing: no change, the reasons are recorded.

## Removal (Blender, `repair.py` operation `remove_floor`)

1. Re-measure; the cut height must equal the stored one within 0.5 mm, otherwise nothing is done
   (`FLOOR_MISMATCH`; the child ends as `NO_SAFE_REPAIR`).
2. **This operation edits the source meshes** (the other operations never do): each mesh is cut by the horizontal
   plane at the cut height with `bisect_plane` and everything below is deleted. Retained faces keep their UVs and
   materials; the cut edges' UVs are interpolated by the bisect.
3. Debris: components of the welded result that lie wholly below cut + 2 cm and hold less than 1 % of the surface are
   deleted (the slab's loose remains).
4. The cut is closed **with each tube's own continuation** (owner, 2026-11-16: "close the tube bottoms round first"),
   in a patch object coloured from the tube's own retained faces next to the loop (`neighbour_colour`). Every welded
   boundary loop lies on the cut plane (within 0.1 mm); a loop inside another loop of the same piece is a hole in it. A
   loop off the plane, a boundary edge outside a loop, or an outline that crosses itself refuses the whole operation.
   For each outer loop (with its holes):
   - interior points on a 3 mm grid, at least 1.2 mm inside the outline;
   - at each point, a **cross-section of the tube** from the nearest point of the outline through it (a 1 cm slice):
     the retained vertices up to 4.5 cm above the cut and within 4 cm are fitted with a circle (least squares). It
     counts when both walls are present (≥ 3 points each side), rms ≤ 3 mm, radius 4–40 mm, and its lower arc at the
     point lies below the cut; the depth is that arc's distance below the cut;
   - each point then takes the mean of the middle half of the depths fitted near it **at the same distance from the
     outline** (along the tube, never across it, which would level the arc): within 1.2 cm, else 4 cm, else 10 cm
     (bends, where the cut runs obliquely through the tube, take the sections closest in distance from the outline);
   - a constrained Delaunay triangulation of the outline and the lowered points closes the loop; the outline is kept
     edge for edge, so the result is watertight.
   A loop with no interior point, or where fewer than half of the points fit a circle, is **not a tube**: it keeps the
   flat cross-section of slice 1 and is recorded (`FLOOR_CAP_TOO_NARROW`, `FLOOR_CAP_NOT_TUBE`, `flatLoops`).
5. The model is moved down onto its new lowest point (the rounded tubes' bottom; the cut where nothing was rounded). No
   turn is applied (alignment is not part of this operation), and no other operation runs with it (exclusive).

What is added: only the closure of the cut, under the parts the slab swallowed, coloured as those parts; nothing above
the cut changes. On the owner's chair the closure is 7 581 triangles (was 647 flat); about 3 cm² of it is level (the
bottom of the arcs and bends with too few fitted sections), no level strip wider than 15 mm (a runner is ≈ 22 mm).

## Checks before the child is kept (rule 19)

`assertRepairQualityV2` branches to `assertFloorRemoval` when the stored operations hold `remove_floor`. From the
analyses of the root and of the normalised child only:

- the child is measured too, and no fused floor is detected in it;
- watertight if the root was (boundary edges not more), non-manifold and branched counts not worse, components not
  more, no safety limit, no omitted loop;
- surface removed ≤ 2.5 × the layer's area + 2 % of the root's surface; the child gained nothing (`after ≤ before`);
- **closed round, on the tubes' own undersides**: the child's new lowest point (root height − child height, above the
  root's lowest) is at most the supports' seen undersides p50 + 3 mm and 2 mm below the cut, and at least their p10 −
  5 mm; level downward faces within 3 cm of the bottom form no strip wider than the supports' height (a lying tube's
  diameter, measured in the root) and cover at most 25 % of the cut's section (what a flat closure would cover);
- width and depth not larger than the root's (+2 mm) and not smaller than the extents above the cut (−5 mm); every
  dimension ≤ 1.10 × declared (best of the two footprint turns), or not larger than the root's when it was already over;
- **nothing above the slab lost**: the projected areas (top, front, side) of the root above cut + 1 cm, against the
  child's at the same height (its profile is measured every 1 mm above its own lowest point, so the level is matched
  after `normalizeGlb` recentres and regrounds it), each within 3 %;
- the six review renders are made as today (`processRepair`).

A failed check rejects the child (`RepairQualityError`, no retry); the root goes to review as before.

## Flag, metadata, wiring

- `SCAN_REPAIR_FLOOR_REMOVAL=off|on` (worker; default `off`; only with `SCAN_REPAIR_VERSION=v2`). Off: `analyse-v2` gets
  no option, measures nothing, the report has no `fusedFloor` key: exactly today's bytes and time.
- On: the checkpoint's analysis carries `fusedFloor` (evidence, decision reasons). `selectStrategyV2` reads only the
  report, so `repairScanV2`'s re-derivation agrees whatever the flag says later. The child's after-analysis measures the
  floor whenever the root's report has `fusedFloor`.
- New operation and strategy `remove_floor` (contracts, `CHILD_STRATEGIES` of `db.ts`; the column is text, no
  migration). Metrics carry `floor` (cut height, new lowest point, faces removed, debris components, cap loops, round
  and flat loops, fitted sections, median radius). The child goes through
  the existing lineage, renders and judge. The partial-scan size check is unchanged (no floor measurement there).

## Tests

- Unit (`heuristic-floor.test.ts`): detection on evidence for slab / none / plinth / rug / base plate; selection is
  exclusive and flag-free; the gate accepts the measured case and rejects each failing check; v1 and v2 paths unchanged.
- Wiring: the flag decides the analysis option; the after-analysis measures when the root's report has `fusedFloor`.
- Blender (`floor.integration.test.ts`, `RUN_BLENDER_REPAIR_INTEGRATION=1 BLENDER_MODE=local`): synthetic slab under a
  sled, no slab, a plinth cabinet, a rug: analyse → select → repair → normalise → re-analyse → gate → six renders.
- Owner's chair (`FLOOR_REMOVAL_SCAN=/path/model.glb`, optional `FLOOR_REMOVAL_SCAN_NEGATIVE=` for the 2026-11-15
  chair): skipped when absent; nothing is committed.

## Acceptance

The 2026-11-16 chair is detected and its child passes the gate with renders to look at; the 2026-11-15 chair and the
synthetic plinth, rug and slab-free cases are not detected; packages build, worker `tsc`, worker tests and eslint on
changed files pass; with the flag off nothing changes.

## Results (2026-11-16, local Blender 5.2.2, not on the server)

Through the production chain (`floor.integration.test.ts`: normalise, analyse with the floor, select, repair, normalise,
validate, re-analyse, gate, renders). Renders and analyses outside git, in the session's `floor-removal` folder.

| | Chair 2026-11-16 (sled) | Chair 2026-11-15 (hallway) |
| --- | --- | --- |
| Decision | `remove_floor` | kept: small (3 cells), not a sheet, not flat, no supports, other contact |
| Layer | 0.275 m², core 0.207 m², top 23.4 mm, spread 2.3 mm, tilt 0.2°, thickness 10.6 mm | — |
| Underside p10 / p50 / p90 | 8.1 / 12.9 / 17.9 mm | — |
| Supports, stray contacts | 515 cells (0.013 m²), 0 | — |
| Colour (linear, recorded only) | layer (0.28, 0.24, 0.21), rest (0.20, 0.02, 0.02), contrast 0.30 | — |
| Cut | 25.8 mm; 2 474 source faces removed, 3 loose pieces dropped | — |
| Supports' seen undersides, height | p10 13.2 mm, p50 19.7 mm; 22.1 mm (≈ runner diameter) | — |
| Closure (rounded, 2026-11-16 evening) | 1 loop round (1 888 sections fitted, median radius 12.7 mm), 1 tiny loop flat; 7 581 triangles | — |
| Lowest tube point above the root's lowest | slice 1 (flat): 25.8 mm (the cut) → rounded: 13.0 mm | — |
| Level faces left at the bottom | slice 1: the whole cut section (≈ 3.3 dm², ≈ 19 mm strips) → 0.3 dm², widest 15 mm | — |
| Triangles | 25 000 → 30 442 (slice 1: 23 508) | 25 000, unchanged |
| Bounds (m) | 0.615 × 0.676 × 0.884 → 0.615 × 0.676 × 0.871 (slice 1: 0.858) | 0.466 × 0.541 × 0.987, unchanged |
| Watertight, pieces | 0 → 0 boundary edges, 1 → 1 | — |
| Projections above cut + 1 cm | top 0.3423, front 0.2819, side 0.1272 m², equal before and after (≤ 0.01 %) | — |
| Time | analysis with the floor about 1.5 s, removal about 2 s | — |

Synthetic sled (radius 15 mm runners, undersides 10 mm up, slab reaching 8 mm into them): 3 loops round, median fitted
radius 14.9 mm, new lowest 10.2 mm, widest level strip under 6 mm.

Doubts: calibration is one real scan; the scanned tubes' sections are noisy (rms 1.2 / 2.4 / 4.7 mm at p10 / p50 / p90),
so only about half of the points (the rule's minimum) fit on their own and the rest take their neighbours' depth along the tube; the
closure's lowest point (13.0 mm) is 0.2 mm under the lowest seen tube underside p10; a lumpy-bottomed real base plate
would be taken for a floor.
