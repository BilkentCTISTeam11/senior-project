# OC-07 — Scan repair v2: closing what the camera never saw

Status: revision 3 (2026-11-13). 07a is built. Of 07b-1 the repair itself is built and measured (analysis, alignment,
the back panel, gate, harness: "07b-1 core" below); its wiring into the worker (stored versions, the size check,
owner decision D1) is next. 07c and 07d are outlines. Results: [OC-07-eval.md](OC-07-eval.md).
Umbrella: [OC-00-plan.md](OC-00-plan.md). Branch `feature/object-capture`. Builds on AI-08
(`docs/tasks/ai/AI-08-scan-repair.md`).

## Goal

A vendor scans a product that stands against a wall and cannot be turned over: a sofa in a room display, a bed base,
a wardrobe. The scan has no back and no bottom, sometimes no top or side. Today the repair only closes a flat hole at
floor level and holes under 5 cm, and a scan that is much shallower than the declared depth (below about 74 %) is
rejected for its size before any repair runs. After OC-07 the worker closes the unseen faces of such a scan at the
declared size, records which faces it guessed, and refuses when it cannot do so safely.

Claude makes no geometry here. The operations are code; OC-08 later lets Claude choose among them.

## Parts

| Part | What | Waits for |
| --- | --- | --- |
| **07a** | Evaluation harness: partial scans made from complete models, repaired, measured against the original | nothing |
| **07b-1 core** | Alignment to the declared box; closing the open back, and with it a bottom or top that the same loop runs over; gate v2 | built |
| **07b-1 wiring** | Version plumbing in the worker, the size check in the aligned frame, owner decision D1 | 07b-1 core |
| 07b-2 | A bottom or top that is open on its own, open sides, hints | a real partial scan |
| 07c | Clean stage: floor, wall and debris removal | a real partial scan |
| 07d | Good-half mirroring, light flattening of scanned textures | a real partial scan |

**What Apple's reconstruction leaves where it saw nothing** decides 07b-2, 07c and 07d. Two reconstructions of
rendered half orbits (OC-07-eval.md) show an open back as one non-flat loop, and top and bottom closed by fused
surroundings. That is enough to build 07b-1 and to start 07c; a scan of a real product is still needed before either
is called done. Two ways to get one without new app work:

- OC-06a on the owner's phone (the current app finishes only after a full orbit, so this needs a product one can walk
  around, shot from the front half only if the app allows finishing; to be tried);
- **Mac reconstruction:** this Mac runs Apple's `PhotogrammetrySession`, the same reconstruction the phone uses, on a
  folder of photos or video frames (tried on renders, see OC-07-eval.md). A slow 20–30 s video or 30 or more photos
  of one wall-standing product from the front half is enough. No cost. The scale is arbitrary without the phone's
  depth data and is set from the declared size.

## Verified code

Checked by the architect review against the code on 2026-11-13; line numbers drift.

| Location | Today |
| --- | --- |
| `apps/worker/src/pipeline.ts` `processAsset` | `validateGlb(…, declared)` runs before `scanCheckpoint`; `SCALE_MISMATCH` when any axis differs by more than 1.35× in either of two yaws 90° apart. It compares axis-aligned bounds, so a 2:1 footprint turned more than about 10° fails, complete or partial. A partial whose sides reach the wall keeps its depth and passes. |
| `pipeline.ts` `scanCheckpoint`, `enqueueScanChild`, `processRepair` | Analysis for `TIER3_VENDOR_SCAN` roots; a child when the strategy is not `none`; repair → normalise → validate against `declared` → re-analyse → `assertRepairQuality`. The source row is never updated. A throw in `createRepairChild` is logged and swallowed. |
| `apps/worker/src/repair/analyse.py` | Welded world-space copy, closed boundary loops, per-loop Newell area, diameter, plane residual. `simple` is true only when the loop's 3D tessellated area equals its Newell area within 0.1 %: **in effect a planarity test**. The loop normal's sign is arbitrary. Loop ids are welded edge indices and do not survive a repair operation. Analysis and repair are told apart by argument count. |
| `apps/worker/src/repair/repair.py` | `cap_base` projects a base loop to y = 0 with a skirt; `fill_holes` for loops under 5 cm; both need residual ≤ 2 mm. Every ring vertex is copied into the patch. `crosses_retained` does not detect a coplanar skirt or a cap edge that touches a retained face. |
| `apps/worker/src/repair/heuristic.ts` | `selectStrategy` returns `UNSAFE_TOPOLOGY` for any branched boundary vertex; `assertRepairQuality(before, after)` sees analysis reports only (bounds within max(5 mm, 2 %)). |
| `apps/worker/src/repair/contracts.ts` | `schemaVersion: 1`, `selector: 'heuristic-v1'`, four operations, `operations.max(3)`, strict metrics schema. |
| `apps/worker/src/repair/repair.ts` | Re-derives `selectStrategy` from the stored analysis and throws a plain `Error` on a mismatch, which `processRepair` treats as an infrastructure failure and retries. |
| `apps/worker/src/db.ts` | `'heuristic-v1'` is hard-coded at lines 165, 186, 217, 237, 287, 294; line 179 whitelists strategy names; `createRepairChild` (161–162) requires the root's status. `packages/jobs/src/index.ts` 40, 43: `repairJobId`. |
| API | Does not read the algorithm version. `admin-assets.controller.ts` 117–130 approves any `ADMIN_REVIEW` row with no size guard; `vendor-products.controller.ts` 321 blocks publishing while a root is in `ADMIN_REVIEW`; `vendor-assets.controller.ts` 79 exposes five analysis fields. Nothing in `apps/web` or `apps/mobile` reads `repairReview`. |
| `apps/worker/src/blender/runner.ts` | Config-free local runner. `analyseScan` and `repairScan` do **not** use it: they go through `convert.ts` `blenderWorkspace`, which loads `config.ts` (database and storage environment). |

## 07a — Evaluation harness

Purpose: a number for "how close is the repaired scan to the real product", before any repair code changes. No
production code path changes. Everything is in `apps/worker/src/repair/eval/` and is config-free.

### Making a partial scan — `partial.py`

1. Import a complete model. Bake every mesh's world transform into its vertices (the reference GLBs carry scaled
   parent nodes), join.
2. **Skin.** Voxel-remesh at 8 mm, decimate to at most 40 000 triangles (under the asset budget of 50 000),
   triangulate. A catalogue model is many intersecting shells; a scan is one fused surface. Textures are lost: 07a
   measures shape only. The skin is the **ground truth**.
3. **See.** Cameras every 15° on an arc of `arc` degrees centred on the front (+Z), at 0.4 m, 1.0 m and 1.7 m above
   the floor (crouching, chest, raised arm), at a distance of 1.2 × the box diagonal, not less than 1.2 m. A vertex is
   seen when some camera looks at it from at least 8.6° above its surface (cosine ≥ 0.15 to the vertex normal) and
   the ray reaches it first. A face stays when all three of its vertices are seen.
4. **Tidy.** Visibility culling leaves faces that meet at one vertex; real scans are not known to. Repeatedly delete
   faces at boundary vertices with more than two boundary edges, and faces with two or more boundary edges, until
   none is left. Drop components under 0.1 % of the kept area. Every boundary vertex then has exactly two boundary
   edges.
5. **Turn.** Rotate the partial about the vertical by `yaw` degrees (default 0). The ground truth is not turned.
6. Write `skin.glb`, `partial.glb` and `partial.json`: the arc, cameras, triangles of the skin, kept and removed,
   **branched boundary vertices before and after the tidy step**, components and area dropped, removed area by
   facing (front, back, left, right, top, bottom), yaw.

Deterministic: no random numbers.

### Measuring — `measure.py`

Candidate and ground truth are compared **in the ground truth's frame**: the harness undoes the yaw it applied, and
never normalises between the cut and the repair (normalising recentres on the partial's own bounds and would count a
missing back as a shifted front).

- **Coverage** (the closure measure): for each ground-truth face, the distance from its centre to the nearest
  candidate surface. Coverage is the area share within 1 cm, in total and by the facing of the ground-truth face.
  A back panel in the right plane raises "back" coverage; a silhouette cannot show this, because opposite
  orthographic silhouettes are mirror images.
- **Excess**: the area of candidate surface further than 1 cm from any ground-truth surface (a cap in the wrong
  place, a panel a product does not have), in m² and as a share.
- **Size**: candidate bounds over ground-truth bounds, per axis.
- **Topology**, from the production analysis: boundary edges, loops, branched vertices, non-manifold edges.

### Candidates

- `unrepaired`: the partial as it is.
- `v1`: today's repair. The harness runs the production `analyse.py`, `repair.py`, `selectStrategy` and schemas
  unchanged through `blender/runner.ts` (a short prelude rewrites the script arguments), because `analyseScan` and
  `repairScan` need the worker's environment.
- `v2`: added by 07b.

### Running

    pnpm --filter @keyif/worker repair-eval <data-dir> <out-dir> [--arc 180,245,270] [--yaw 0] [--products a,b] [--sheets]

For each folder of `<data-dir>` with `reference.glb` and `spec.json` (the six ABO products in `capture-spike-data`,
outside git; CC BY 4.0, not copied into the repository) and each arc: partial, candidates, measures. Writes
`eval.json` and `eval.md`; with `--sheets`, a contact sheet per case (ground truth, partial, each repaired candidate).

### Acceptance (07a)

- Unit tests without Blender: argument parsing and the table.
- An opt-in Blender test (`KEYIF_BLENDER_IT=1`, as the photo-model tests): a closed 1.0 × 0.5 × 1.2 m box at arc 180
  → front, left, right and top coverage above 0.9, back and bottom below 0.1, no branched boundary vertex, and the
  same input gives the same `partial.glb` twice.
- **Exit criterion:** on the six products no case is refused for topology that the cut made (branched and
  non-manifold counts are 0 after the tidy step).
- `docs/tasks/capture/OC-07-eval.md`: the baseline table at arcs 180, 245 and 270 for `unrepaired` and `v1`, the time
  per step, and what the harness does not model: scanned texture, photogrammetry noise, membranes, floor and wall
  fragments, reflective surfaces. Expectation to confirm or refute: v1 changes almost nothing.

Not in 07a: floor, wall and noise options (07c), more silhouette views.

## 07b-1 — Alignment and the back

### Owner decision D1 (taken 2026-11-13: option 1): what a vendor sees while a too-shallow partial scan is being repaired

A partial scan below the size rule cannot simply go to admin review as it is: approving it is one click with no size
guard and would publish a backless model, and the vendor's product stays locked until an admin rejects the source by
hand. Options:

1. **(chosen, worker only)** The source is rejected with today's `SCALE_MISMATCH` message, as now, but its
   normalised model is kept and a repair child is still made. Admins see only the child. The vendor sees a rejection
   for a few minutes, then a new version in review if the repair passes. Cost: the vendor may re-shoot in the
   meantime, and the rejected source counts in their rejected total.
2. (not chosen) A state of its own ("being completed") for the source: clearer for the vendor, needs an API, schema
   and UI change.

Worker changes for option 1: the rejected source keeps its normalised model (`glb_object_key` set, `glb_url` left
null) and repair metadata `partialScan: { faces }`; `createRepairChild` accepts a `REJECTED` root that carries
`partialScan`. The rejection reason and its parameters are today's `SCALE_MISMATCH`, so the vendor UI needs no new
text.

### Version plumbing

- `analysisReportSchema`: a union of version 1 (unchanged, frozen selection) and version 2 (adds `declared`,
  `alignment`, `openFaces`, hints as given, `selector: 'heuristic-v2'`, operations up to 8). Metrics schema v2 beside
  v1. `processRepair` picks operations and gate **by the stored version only**.
- `db.ts`: the six `'heuristic-v1'` sites and the strategy whitelist accept v2; `packages/jobs` `repairJobId` and
  `RepairAssetJob.algorithmVersion` likewise. The database needs no migration (both columns are text; the unique
  index is on source, hash and version).
- A stored v1 analysis and a queued v1 job give the same operations and the v1 gate as today.
- `analyse.py` gets its mode from an explicit argument, not from the argument count.
- The API's reader of repair metadata must return the same shape for a v2 blob (unit test in the API; no API change).

### Alignment (analysis v2, built)

Object Capture output is upright but turned about Y by an unknown angle (both reconstructions arrived a quarter turn
off).

1. Loops are oriented against their retained faces, so the vector area of a loop points out of the model through
   the hole. The **opening** is the largest loop whose vector area is at least 0.35 horizontal and at least a quarter
   of the declared back face.
2. Yaw: for every edge direction of the footprint's convex hull, in its four quarter turns, the extents along width
   and depth are compared with the declared ones. An extent above 1.10 × declared is infeasible (a reconstructed sofa
   was 5.5 % deeper than declared). The cost is the misfit in width, plus the misfit in depth (a depth below declared
   is free when there is an opening), plus, with an opening, how far the opening is from looking out of the back.
3. The best turn is used unless its cost is above 0.30 or the runner-up (more than 5° away; without an opening a
   half turn counts as the same answer) is within 0.03: then `ALIGNMENT_UNCERTAIN`, and no back is closed.

The repair checks that its geometry still gives the stored turn (within 0.5°), applies it to the objects'
transforms and writes the model facing +Z. No source vertex is edited.

### The back panel (`cap_back`, built)

The opening is the missing back when, in the aligned frame: its vector area is at least 0.35 backwards; every point
of it is inside the declared box grown by 10 %; and its **outline** covers at least 30 % of the declared back face
and does not cross itself. The outline is the ring seen from behind, on the panel's plane, tidied: points closer
than 2 % of the smaller of width and height (at least 1 cm) run together, and out-and-back spikes are dropped. Plane
residual is not limited.

- The plane is the further of the declared back plane (front extent − declared depth) and the ring's own furthest
  point, so a panel never sits in front of its ring.
- The panel is a fan from the outline's middle when the whole outline is seen from there, otherwise a polygon
  tessellation that must use every outline edge; if neither works the operation is skipped.
- The ring is **swept** straight back to the outline. Where the ring runs along the back rim the sweep is a narrow
  skirt. Where it runs along the floor or under the top (a scan without back and bottom is one loop, as is the
  harness's wardrobe with back, top and bottom missing) the sweep *is* the bottom or the top. This is why no loop
  splitting was needed.
- The new surface may not cut retained surface: a pair of triangles that do not meet at a vertex and each have
  points more than 1 cm on both sides of the other's plane refuses the operation. (v1's test also refuses mere
  contact, which a sweep along the floor always has with the sides' bottom edges; the rim of a reconstructed scan
  curls up to 9 mm across the sweep that starts at it.)
- Colour: v1's neighbouring texels, averaged along the ring.

Small flat holes and a flat floor-level loop are closed by v1's `fill_holes` and `cap_base` unchanged; mirroring
is not part of v2. Large openings that are not the back are reported (`OPEN_FACE_UNSUPPORTED`, with facing and
area) and left.

### The size check for partial scans

For a `TIER3_VENDOR_SCAN` that fails only `SCALE_MISMATCH`, and only when no extent exceeds 1.35 × hypot(W, D) or
1.35 × H (a unit error is rejected without spending Blender time): analyse, then apply the rule to the **aligned**
extents, with an axis that has an open face allowed to be shorter. Pass → D1's path. Fail, analysis failure, timeout
or Blender off → rejected exactly as today (never `FAILED`). A complete scan that is merely turned also passes this
aligned check and gets an align-only child; say so in the result.

Blender is off on the live server until OC-02, so none of this runs there yet.

### Gate v2 (built)

Measured by the analyses of the scan before and of the model after; nothing the repair reports about itself is used.

- Topology not worse, source not shrunk, boundary reduced: as v1.
- The model after is aligned (its own best turn is within 1° of none, or of a half turn).
- Each dimension is at most 1.10 × declared, and no more than two points further from declared than the scan was.
- New surface is at most 5 % of the scan's (holes), plus, for a back panel, 1.25 × the declared back face and the
  ring's perimeter × its largest distance to the panel, plus, for a base cap, 1.21 × the declared footprint.

### Acceptance (07b-1)

Done for the core (2026-11-13): unit tests of the v2 selection and gate; Blender tests on boxes built in the test
(back missing at four turns with a ragged edge; 6 % deeper than declared; far too deep; complete; back and bottom
missing; a side missing); the harness table with `v2`; both reconstructions; v1 fixtures and tests unchanged.
Open for the wiring: everything below that names the database, the pipeline or stored versions.


- Unit tests: v1 reports and jobs behave as before; v2 selection; gate v2 accepts and rejects on measured values;
  the aligned size rule (short on an open axis passes, short without an open face fails, long fails, unit error is
  not analysed).
- Worker database tests: a v2 child is created, claimed and reconciled.
- Pipeline tests for `processAsset`: turned partial, full-depth partial, Blender off, analysis failure.
- Blender fixtures, generated at test time: a box without a back (flat), with a ragged back edge (up to 3 cm),
  turned 30°, 4 % deeper than declared (cap not recessed), a square footprint, an open-backed shelf (documents the
  guessed panel), a rail slit (not capped). Yaw recovered within 1° at three yaws on the harness.
- The 07a table with `v2`: every product and arc, including those skipped or made worse, and why.
- Analysis and repair time against the 120 s local and 180 s docker limits.

## 07b-2, 07c, 07d — outlines

- **07b-2.** A bottom or a top that is open on its own (not part of the back's loop): close it at the ring's own
  height, not at the floor (a rail's underside must not grow a wall to the floor). Open sides. Hints (`unseen` faces
  from the vendor or Claude) restrict or break ties; they never allow what the geometry guards refuse. The loop
  splitting first planned here is not needed: the sweep closes a loop that runs over several faces.
- **07c.** Surface fused from the wall and the floor (both reconstructions have it on top or underneath), debris. It
  also decides the panel's colour: the wardrobe's panel came out light grey because its ring runs along wall- and
  floor-coloured surface.
- **07d.** Mirroring the well-lit half, flattening light in scanned textures. Designed from a real scan.

## Out of scope

- API, schema, mobile and review UI changes (D1 option 2 would be one).
- Generative completion. A cap is a flat panel in the neighbouring colour.
- Showing guessed faces to anyone: the record exists in the repair metadata only until OC-09 reads it.

## Risks

- **Synthetic is not real.** The harness shows whether the closing logic is right on clean open edges. It does not
  show that real scans arrive with open edges at all.
- **The scan route's own products are the hard ones.** OC-00 sends box-like products to the photo route and sofas and
  chairs to the scan route, where a straight skirt and a flat panel are least faithful. The eval set has one sofa.
- A product that is open at the back (a shelf without a back panel) gets a panel it does not have, and until OC-09
  nobody is told the panel is a guess. The admin still sees before and after renders.
- Blender runs one job at a time in the worker; alignment adds an analysis pass to each scan.
