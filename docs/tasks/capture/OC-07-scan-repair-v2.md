# OC-07 — Scan repair v2: closing what the camera never saw

Status: revision 4 (2026-11-13). 07a and 07b-1 are built: the repair itself (analysis, alignment, the back panel,
gate, harness) and its wiring into the worker behind `SCAN_REPAIR_VERSION` (default `v1`: nothing changes until
the owner switches it), with the size check for partial scans and owner decision D1, independently reviewed and
run end to end with real Blender and a real database. 07b-2, 07c and 07d are outlines. Results: [OC-07-eval.md](OC-07-eval.md).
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
| **07b-1 wiring** | Version plumbing in the worker, the size check in the aligned frame, owner decision D1 | built and reviewed |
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

### Wiring into the worker (07b-1 wiring)

**Which version runs.** A new setting `SCAN_REPAIR_VERSION` (`v1` | `v2`, default `v1`). With `v1` nothing changes for
new scans. The owner switches to `v2` after it has been seen on real scans. Children already stored keep the version
they were made with, whatever the setting says. (Blender is off on the live server until OC-02, so neither runs
there yet.)

**Contracts.** `packages/jobs`: `RepairAssetJob.algorithmVersion` is `'heuristic-v1' | 'heuristic-v2'`;
`repairJobId(assetId, version = 'heuristic-v1')` keeps today's id for v1. The API does not read the version (checked);
its reader of repair metadata must return the same shape for a v2 blob (one unit test in the API, no API change).

**`apps/worker/src/repair`.** `analyseScanV2(glb, declared, signal)` and `repairScanV2(glb, analysis, signal)` beside
the v1 functions, through `blenderWorkspace` as v1 (the harness's local versions stay for the evaluation).
`repairScanV2` re-derives `selectStrategyV2` from the stored analysis and refuses a mismatch as a
`RepairValidationError`-class outcome (deterministic, never retried), not as a plain `Error`.

**`apps/worker/src/db.ts`.** The six `'heuristic-v1'` sites and the strategy whitelist take the version:
- `createRepairChild` gets `algorithmVersion` (default v1); the allowed strategy names depend on it (v2: `cap_back`,
  `fill_holes`, `cap_base`, `combo`); the lookup of an existing child and the insert use it;
- `getRepairTarget` accepts either version, and still requires the job's version to equal the row's;
- `claimRepair` and `pendingRepairJobs` accept both; `pendingRepairJobs` returns each row's own version.
The database needs no migration (both columns are text; the unique index is on source, hash and version).

**`pipeline.ts`.**
- `scanCheckpoint` analyses with the configured version and stores that analysis; `enqueueScanChild` passes the
  version to the child and the job.
- `processRepair` chooses by `job.algorithmVersion` only: schema, repair function, re-analysis and gate. A v1 job
  takes exactly today's path.
- Previews: the child's "before" is rendered from the scan as it arrived, the "after" from the aligned model, so the
  two differ by the turn. Known limit until OC-09; the repair metadata carries the yaw.

**As built (2026-11-13).** The setting, the two functions, the database helpers and the pipeline branch are in
place as described. Three things go beyond the text above: the child's version is taken from the stored analysis's
`selector`, not from the setting read again later; a v2 analysis whose strategy the guards no longer give, and a
stored turn that no longer matches the geometry, both end the child as a terminal rejection without a retry; D1's
metadata also carries `schemaVersion` and `before: null` (no preview is rendered for a rejected source).
`pendingRepairJobs` selects both versions whatever the setting is, so that stored v2 children are reconciled after
a switch back to v1; this is the one query whose text changed for v1.

**Independent review (2026-11-13).** v1: every SQL statement and 45 differential cases of the database helpers
are identical to the parent commit. The new statements were run on a real Postgres 16 with all migrations applied
(a throwaway database): atomic, no duplicate child from concurrent calls, lock order as the API's. The whole path
was run with real Blender and that database: a box with its back missing at 60 % depth, straight and turned 30°,
ends with the source rejected, the model kept, and a v2 child repaired to `ADMIN_REVIEW` at the declared size;
the same job run again makes no second child; a v2 child finishes under setting v1. One major fault (the unit-error
rule above) and three minor ones were fixed. Not verified: Blender's docker mode.

**Not in this part:** a child for a scan that is complete but merely turned (it stays rejected by the size check, as
today), and any use of the stored hints.

### Alignment (analysis v2, built)

Object Capture output is upright but turned about Y by an unknown angle (both reconstructions arrived a quarter turn
off).

1. Loops are oriented against their retained faces, so the vector area of a loop points out of the model through
   the hole. The **opening** is the largest loop whose vector area is at least 0.35 horizontal and at least a quarter
   of the declared back face.
2. Yaw: the **angle** comes from the footprint's shape alone: the edge of its convex hull whose enclosing rectangle
   is the smallest. The declared size only chooses among that rectangle's four quarter turns: an extent above
   1.10 × declared is infeasible (a reconstructed sofa was 5.5 % deeper than declared); the cost is the misfit in
   width, plus the misfit in depth (a depth below declared is free when there is an opening), plus, with an opening,
   how far the opening is from looking out of the back. (The first version let the declared size choose the angle
   too; the code review showed that it then turns a scan that is a little narrower than declared until its width
   matches, and that the gate agrees with it.)
3. The best quarter turn is used unless its cost is above 0.30, the runner-up is within 0.03 (without an opening a
   half turn counts as the same answer), or a second opening of at least 70 % of the first one's area looks another
   way: then `ALIGNMENT_UNCERTAIN`, and no back is closed.
4. The front is taken from the opening when there is one (`alignment.opening`): the opening is assumed to be the
   back. A scan whose *front* is missing cannot be told from one whose back is missing and would come out back to
   front; on a square footprint a missing side is taken for the back. Only a hint can decide these (07b-2).

The repair checks that its geometry still gives the stored turn (within 0.5°), applies it to the objects'
transforms and writes the model facing +Z. No source vertex is edited.

### The back panel (`cap_back`, built)

The opening is the missing back when, in the aligned frame: its vector area is at least 0.35 backwards; every point
of it is inside the declared box grown by 10 %; and its **outline** covers at least 30 % of the declared back face
and does not cross itself. The outline is the ring seen from behind, on the panel's plane, tidied: points closer
than 2 % of the smaller of width and height (at least 1 cm) run together, and out-and-back spikes are dropped. Plane
residual is not limited.

- The plane is the further of the declared back plane (front extent − declared depth) and a millimetre behind the
  ring's own furthest point: a panel never sits in front of its ring, and every ring point has a sweep of its own
  (a ring point lying on the plane and merged into its neighbour left the panel's edge beside two retained edges).
- The panel is a fan from the outline's middle when the whole outline is seen from there, otherwise a polygon
  tessellation that must use every outline edge; if neither works the operation is skipped.
- The ring is **swept** straight back to the outline. Where the ring runs along the back rim the sweep is a narrow
  skirt. Where it runs along the floor or under the top (a scan without back and bottom is one loop, as is the
  harness's wardrobe with back, top and bottom missing) the sweep *is* the bottom or the top. This is why no loop
  splitting was needed.
- The new surface may not cut retained surface. From every retained face that meets a new triangle the retained
  surface is followed through neighbours that stay over the triangle and within 5 cm of its plane; if it reaches
  more than 1 cm to both sides, the operation is refused. The answer does not depend on how finely the scan is
  tessellated. (v1's test also refuses mere contact, which a sweep along the floor always has with the sides'
  bottom edges; the rim of a reconstructed scan curls up to 9 mm across the sweep that starts at it.)
- Known limit: a ring edge that runs exactly front to back has a sweep of no area, so a seam of no width stays
  along it. On the test's grid boxes the surface is complete and the gate passes. On the harness's box (a voxel skin,
  1.0 × 0.5 × 1.2 m, back and bottom missing) the seam leaves one or two branched boundary vertices at yaw 0° and
  30° and the gate rejects the child (`REPAIR_TOPOLOGY_WORSENED`); at 90° it passes. The rejection is safe, the
  result is not: fixing it means giving such an edge a triangle to the neighbouring outline point (07b-2).
- Colour: v1's neighbouring texels, averaged along the ring.

Small flat holes and a flat floor-level loop are closed by v1's `fill_holes` and `cap_base` unchanged; mirroring
is not part of v2. Large openings that are not the back are reported (`OPEN_FACE_UNSUPPORTED`, with facing and
area) and left.

### The size check for partial scans, and D1

Only with `SCAN_REPAIR_VERSION=v2`, Blender on, a `TIER3_VENDOR_SCAN` root, and when `SCALE_MISMATCH` is the **only**
issue of `validateGlb`:

1. Unit errors are rejected without spending Blender time: if the scan's width or depth exceeds
   1.35 × hypot(declared width, declared depth) (the footprint of a scan that arrived turned), or its height exceeds
   1.35 × the declared height. (Revision 4 applied the diagonal to the height too, which refused every product
   taller than its footprint's diagonal: wardrobes, bookcases. Found by the code review.)
2. Otherwise analyse (v2). The scan is a **partial scan** when the alignment is certain, the analysis selects
   `cap_back`, and its aligned extents pass today's 1.35× rule in width and height, and in depth from above (a
   shallow depth is what the panel completes).
3. A partial scan takes D1's path: the source row is set to `REJECTED` with today's `SCALE_MISMATCH` reason and
   parameters, but keeps its normalised model (`glb_object_key` set, `glb_url` null) and repair metadata
   `{ state: 'ANALYSED', analysis, partialScan: { faces: ['back'] } }`; a v2 child is created and enqueued.
   `createRepairChild` accepts a `REJECTED` root only when its metadata carries `partialScan`. The transaction
   takes only the worker's own rejection (`reviewed_at` is null): a rejection an admin made is never touched.
   The model is written to storage before the transaction; if the transaction then fails, the object stays without
   a row pointing at it (content-addressed, in the bucket where review sources already live; the worker has no
   delete). Accepted.
4. Anything else — not a partial scan, an analysis failure or timeout, Blender off, child creation failing — ends
   exactly as today: `REJECTED` with `SCALE_MISMATCH`, never `FAILED`.

A scan that passes the size check as it is (its sides were seen to the wall) goes to `ADMIN_REVIEW` as today and
gets its v2 child through the ordinary checkpoint.

**As built, the check's mark (2026-11-15, after the owner's test).** The phone could not tell "the check is still
running" from "the check ended without a child", so a real size mismatch (a chair at 0.47 × 0.54 × 0.99 m listed as
0.70 × 0.80 × 0.85 m, alignment uncertain) read "checking your model" for the phone's whole 10-minute limit although
the worker had decided within 7 seconds. The worker now marks the root's repair metadata with `sizeCheck` (a new key;
nothing parses root metadata strictly, checked):

- the gates of rule 1 and its unit-error bounds are decided before the rejection is stored (`sizeCheckPlan`:
  `skip`, `unitError` or `analyse`); only `analyse` writes anything;
- `analyse`: `sizeCheck: 'RUNNING'` is stored *before* the `REJECTED` row, so that no reader sees the rejection
  without knowing that a check follows;
- a partial scan: `sizeCheck: 'REPAIR_CHILD'` in D1's metadata, inside the same transaction as the child;
- every other way out of the analysis (not partial, other bytes, analysis failure or timeout, storage or child
  creation failing): `sizeCheck: 'NO_REPAIR'`, best effort. If that write fails, the mark stays `RUNNING` and the
  phone stops at its own 10-minute limit (known gap, no staleness rule).

This is the one change to rule 4's "exactly as today": an analysed rejection now also carries the two marks. Skipped
and unit-error rejections are unchanged. No migration (`repair_metadata` is JSON). The API reads the mark into the
vendor routes' `repair` field (OC-06 06d-4).

### Gate v2 (built)

Measured by the analyses of the scan before and of the model after; nothing the repair reports about itself is used.

- A scan that could not be aligned was not turned and got no panel (only holes and a flat base): v1's rules judge it.
- Topology not worse, source not shrunk, boundary reduced: as v1.
- The model after is aligned (its own best turn is within 1° of none, or of a half turn).
- Each dimension is at most 1.10 × declared, and no more than two points further from declared than the scan was.
- New surface is at most 5 % of the scan's (holes), plus, for a back panel, 1.25 × the declared back face and the
  ring's perimeter × its largest distance to the panel, plus, for a base cap, 1.21 × the declared footprint.

### Acceptance (07b-1)

Done for the core (2026-11-13): unit tests of the v2 selection and gate; Blender tests on boxes built in the test
(back missing at four turns with a ragged edge; narrower and shallower than declared with bowed sides; a rim of 64
cells, also 6 % deeper than declared; a sheet reaching through the back plane in coarse and fine cells; front and
back both missing; front missing; far too deep; complete; back and bottom missing; a side missing); the harness
table with `v2`; both reconstructions; v1 fixtures and tests unchanged. An independent code review found one
blocker and four major faults in the first version; all are fixed and each has a test.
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

## 07e — What the phone shot, and the closed-side flag

Status: built 2026-11-15 (not committed, not on a device). From OC-00 rule 27 and the case "a hallway chair, back
closed by a draped sheet" in [OC-07-eval.md](OC-07-eval.md): Apple's reconstruction can close a side the camera never
saw. The mesh then has no opening, and every v2 rule starts from an opening, so v2 can do nothing. Such a scan reached
admin review unrepaired and unflagged, and the judge was told to excuse a plain back. 07e does two things. The phone
tells the server what it shot. Until that evidence is all there is, a flag computed from the file is shown, and it
repairs nothing.

### What the phone sends (`captureFacts`)

When the user taps Finish, or the scan is interrupted, the native model writes the facts into the capture's
`meta.json`. The record stays `[String: String]`, because a non-string value would make the folder unparseable and
pruned. The facts come back with every reconstruction result, a resumed one included. The upload sends them as one
multipart text field, `captureFacts`, holding a JSON string. The field goes before the file:

| Field | Type | Meaning |
| --- | --- | --- |
| `schemaVersion` | `1` | |
| `userCompletedScanPass` | boolean | At least one scan pass of this capture was completed. The SDK's own flag resets when a new pass begins, so the app counts. |
| `shotsTaken` | integer 0–10000 | `ObjectCaptureSession.numberOfShotsTaken` at the end. |
| `scanPasses` | integer 1–100 | Passes begun: 1, plus one per "new pass". |
| `completedScanPasses` | integer 0–100 | Passes completed. Never more than `scanPasses`; it is 0 exactly when `userCompletedScanPass` is false. |

- **Strict shape.** The API (`assets/capture-facts.ts`) parses the field with a strict zod schema. A field that is
  present but malformed (bad JSON, an unknown key, an out-of-range value, the two counts disagreeing) is a 400
  `CAPTURE_FACTS_INVALID`; the phone checks the same shape before sending. A missing field is accepted and stored as
  NULL. NULL means **unknown** (an old app, a capture made before this build), never "complete".
- **No personal data, no image data.** The facts are four numbers and a boolean.
- **Stored** on `assets_3d.capture_facts` (jsonb, nullable; CHECK: NULL or a JSON object). Migration
  `20261213110600_asset_capture_facts`, rollback `prisma/rollbacks/20261213110600_asset_capture_facts.sql`.
- **Who reads it.**
  - The worker reads it for the flag.
  - The asset routes return it as `captureFacts`, because they return the row. This holds for both vendor routes
    (`GET vendor/products/:id/assets` and `GET …/:assetId`) and the admin routes.

**Camera directions are not sent.** `PhotogrammetrySession.Request.poses` / `Result.poses(Poses)`, with
`posesBySample: [Int: Pose]` (translation and rotation), is available at iOS 17.0, the app's deployment target. The
iPhoneOS 27.2 SDK's `RealityFoundation.swiftinterface` declares it, and the request would run in the same session
before the raw shots are deleted. Two things are not established from the code or the headers, so poses stay out:

1. **The frame.** Nothing states the frame of the poses relative to the output USDZ, which Apple centres and puts on
   the floor. So "the direction relative to the object" cannot be computed honestly.
2. **The reconstruction would be put at risk.** `ObjectReconstruction.run()` cancels the whole reconstruction on any
   `.requestError`. Adding `.poses` to `process(requests:)` therefore needs error handling per request, which cannot
   be tested without a device.

A device test must show three things first:
- the poses come back;
- what they cost in time and size;
- the camera positions lie outside the model's bounds, on the side that was shot.

### The flag (`CLOSED_SIDE_SUSPECTED`)

Computed in the worker (`repair/closed-side.ts`) for root vendor scans (`TIER3_VENDOR_SCAN`, not a repair child). It is
computed on the normalised model, before validation. It needs no Blender, so it also works when Blender is off or the
analysis fails. It is never a repair.

**Rule.** Suspected when **either** of the following holds:

- **The phone says so** (`PHONE_NO_SCAN_PASS`): `captureFacts.userCompletedScanPass === false`. This is the strong
  signal.
- **The file alone shows it** (`FILE_SIGNALS`). For old apps, and independent of the phone. **All** of these must
  hold, on **the same side**:
  1. **Closed.** The mesh, welded at 10 µm, has no boundary edge.
  2. **Corner off the floor.** At least one corner of that side's footprint is off the floor (lowest point ≥ 10 % of
     the height), while both corners of the opposite side touch it (lowest point ≤ max(1 cm, 1 % of the height)).
  3. **Coarse.** The opposite facing has at least 4× the triangles per m² of that side.
  4. **Plain.** That side's texture contrast is at most 0.70× its opposite's. The contrast is the mean absolute
     luminance difference to the pixels 3 px away, at each triangle's UV centroid, weighted by area.

**Footprint frame.** The footprint's smallest enclosing rectangle, turned by at most 45° from the file's axes. Sides
are named after the file's directions (front = +Z), like the review renders. No side is assumed to be the product's
front.

**Calibration.** All thresholds are named constants calibrated on **one** real scan, the hallway chair. The numbers are
the module's own measurements of the eval's `chair.glb`, read-only:

| Signal | Unseen back vs front | Seen left vs right |
| --- | --- | --- |
| Triangle density ratio | 5.08× | 3.50× |
| Contrast ratio | 0.59 | 0.58 |
| Rear corners off the floor | 18.0 cm (back right) and 1.5 cm (back left) | — |

- The front corners touch the floor (0.0 and 0.8 mm). The mesh is closed: 0 boundary edges, as Blender found.
- The eval's Blender script gave 4.9× and 3.7× for density, and 0.58 and 0.69 for contrast. The differences come from
  the facing classification and the sampling.
- **On this scan, contrast does not tell a seen side from an unseen one.** The density ratio (threshold 4) and the corner
  signal do. Contrast only keeps a detailed side from being flagged.
- The file-only rule is built to under-flag: all four signals must agree on one side.
- The rule flags only the chair's back. On the six synthetic repair fixtures it flags nothing (the open box, the closed
  box, the side hole, the half chair, the empty mesh, the textured open box). They are plain boxes, so this is weak
  evidence.
- A product without legs (a wardrobe, a box), or one without a texture, is never flagged from the file alone. Only the
  phone's fact covers it.
- Before the file-only rule is trusted, it must be measured on the two recon-1 scans and on complete real scans (rule
  18).

**Stored** as `repair_metadata.closedSide`, beside `analysis` and `skipReasons`:

```json
{ "schemaVersion": 1, "code": "CLOSED_SIDE_SUSPECTED" | null, "basis": ["PHONE_NO_SCAN_PASS", "FILE_SIGNALS"],
  "side": "front" | "back" | "left" | "right" | null, "phone": "NO_SCAN_PASS" | "SCAN_PASS" | "UNKNOWN",
  "file": { "closed": bool, "boundaryEdgeCount": n, "sides": { … measured numbers … } } | null }
```

- **When it is stored.**
  - When the scan goes to admin review: before the status changes.
  - When the size check makes a partial-scan child: with the partial-scan metadata. A plain rejection does not store
    it.
- **A repair child copies its root's record** (`insertRepairChild`), so the model that is reviewed carries it.
- **A failure of the computation is logged.** It never rejects the upload: the record is then `file: null`, and the
  phone's fact still decides.

### What the admin and the vendor see

`repairReview.closedSide` is in every asset route, vendor and admin, whenever the record exists. Otherwise the key is
absent:

```json
"closedSide": { "suspected": true, "code": "CLOSED_SIDE_SUSPECTED", "basis": ["PHONE_NO_SCAN_PASS"], "side": null,
                "phone": "NO_SCAN_PASS", "advice": [{ "code": "SIDE_NOT_SHOT", "params": {} }] }
```

With `suspected: false`, `code` is null and `advice` is `[]`. The measured numbers stay in the database and are not
sent.

`advice` is also `[]` in one case: a repair child whose repair added a back panel and whose flag comes from the phone
alone. The flag itself stays. There the panel is the side the camera never saw, and the approved rule says that such a
panel needs no advice (owner question 6).

The web (not changed here; another agent) needs:

- **Admin model detail.** One line in the review card when `closedSide.suspected`, giving:
  - the code;
  - the basis: the phone reports no completed pass, or the file shows a closed, coarse, plain side;
  - the side when there is one ("in the render called *back*").
- **The vendor's model page.** The advice entry, through the shared advice texts (the code is in the shared list,
  below).
- `captureFacts` may be shown to the admin as "pass completed: yes/no/unknown, N shots, N passes".

**The vendor's sentence is released (owner-approved 2026-11-15).** The code `SIDE_NOT_SHOT` is in
`packages/scene-schema` as its own small group, `CAPTURE_CLOSED_SIDE_ADVICE_CODES`, spread into `CAPTURE_ADVICE_CODES`
(like `CAPTURE_LEAVE_CHECK_ADVICE_CODES`). Its sentences are in `captureAdviceTexts.tr.json` / `.en.json` and in
`OC-09-advice-texts.md`. The proposed-code mechanism (`CAPTURE_PROPOSED_ADVICE_CODES` / `CAPTURE_PROPOSED_ADVICE_TEXTS`)
is removed; nothing else used it.

The code is code's alone. It is in no enum of the judge's, the pre-check's or the leave check's answer schema, and the
tests of those schemas pin that. No prompt or schema version changes: the models' enums are the same.

It is shown to the vendor:

- on the web model page (`closedSide.advice` through `CaptureAdviceList`);
- on the phone's status screen, in its own "Çekim önerileri" card. It is not shown while a root is still being
  completed, because its repair child may withhold it.

The approved sentences:

- tr: "Ürünün bir tarafı çekilmemiş görünüyor; modelde o taraf doğru olmayabilir. O tarafı da çekebiliyorsanız yeniden
  çekin."
- en: "One side of the product seems not to have been shot; the model may not be right on that side. If you can shoot
  that side too, shoot again."

### The judge (`judge-v2`)

- **The system prompt.** A flat, plain side is no longer excused by default. It is expected only:
  - in the "after repair" renders of a repaired model whose task says that the repair added a back panel;
  - on the underside, which no scan sees.

  A plain, smooth, coarse side in a scan that arrived closed may be a surface the reconstruction made up where the
  camera never looked. Parts that are missing there are `MISSING_PART`, and the note says so. No flaw code is added,
  because a new flaw code needs a schema bump and web labels.
- **The task.** It now says two things per asset:
  - whether the repair added a back panel (a child whose `analysis.operations` holds `cap_back`);
  - when the flag is set, what is known: the phone reports that no full pass was completed, and/or the file shows a
    closed side that is coarser and plainer than its opposite, and which render view that side faces.

  One case is phrased differently: a repaired child with a back panel whose flag comes from the phone alone. This is
  the usual wall-standing scan. There the task says that the panel closes the side the camera never saw, and that a
  made-up surface elsewhere, or in the renders before the repair, is still a flaw. Without that sentence the judge would
  be pointed at the repair's own panel.
- **The version.** `JUDGE_PROMPT_VERSION` goes to `judge-v2`. Both facts are part of `judgeInputsHash`.
  `JUDGE_SCHEMA_VERSION` is unchanged: the answer's shape and codes are the same.

### Tests

- **Swift host tests** (`util`): the facts record (strings only, clamped, consistent).
- **Mobile jest:** reading the facts from a reconstruction result, and the upload's field.
- **API:**
  - the strict parser;
  - the upload storing the facts or NULL, and the 400;
  - the `closedSide` projection;
  - the judge task and hash.
- **Worker:**
  - the measurements and the rule on small synthetic GLBs built in the test (a closed, legged box whose one side is
    coarse, plain and off the floor; the same box seen all round; an open mesh);
  - the pipeline storing the record and the child copying it.

  An opt-in test runs on a real scan given by `CLOSED_SIDE_REAL_SCAN=/abs/path.glb`, read-only, without copying it into
  the repo.
- **Scene-schema:** the closed-side code is in the shipped list with the approved sentences, and in no other source's
  list (released 2026-11-15; before that, a test pinned it outside the shipped lists).
- **Mobile jest:** the status screen shows the sentence in its own card, shows nothing else of the flag, and shows
  nothing while a root is being completed.

### Not verified

- **On a device:**
  - the facts written at Finish and at an interruption, and kept across a resume;
  - whether a front-and-sides arc can ever set `userCompletedScanPass` (if it can, only poses would catch the chair).
- **The file rule beyond one scan:** its false positives on complete real scans, and its misses on unlegged products.
- **Poses**, as above.

### Owner questions (the conservative option is built)

1. **Vendor sentence.**
   - (a, recommended, built) Read the `SIDE_NOT_SHOT` sentences; they join the shared list after that.
   - (b) Show the approved `RESHOOT_SIDE_PASS` now. It is less exact: it says "walk round more", which a vendor
     against a wall cannot do.
   - (c) Ship the proposed sentence unread.
   - **Answered 2026-11-15: (a).** The owner read and approved the sentences; they are released (owner-approved
     2026-11-15).
2. **Judge version bump.** `judge-v2` makes every scan in admin review with consented evidence eligible for one new
   automatic judgement after the deploy, under the daily caps and the spending ceiling.
   - (a, recommended) Accept.
   - (b) Deploy with the judge switched off and switch it on later.
3. **The flag in review.**
   - (a, recommended, built) A visible flag only; the admin decides.
   - (b) Approval asks the admin to confirm the flag.
4. **A flaw code for an invented side.**
   - (a, recommended, built) Not now: `MISSING_PART` plus the note.
   - (b) Add one, with an admin label (schema bump, web).
5. **Camera directions.**
   - (a, recommended) One device test that logs the poses next to the model, not uploaded, before 07f.
   - (b) Leave poses out for good and rely on the pass facts.
6. **The advice on a repaired wall-standing scan.** The phone's fact fires on almost every scan finished without a full
   pass, which is the "finish anytime" route that the back panel repairs.
   - (a, recommended, built) No `SIDE_NOT_SHOT` advice on a child with a back panel whose flag is the phone's alone; the
     admin flag stays.
   - (b) Show it there too.
7. **The phone's own texts.** `objectCapture.tips.server` and `objectCapture.native.finishAnytime` promise that the
   server closes what was not shot. That is untrue for a side the reconstruction closed by itself.
   - **Answered 2026-11-15.** Both texts were replaced with owner-approved wording (owner-approved 2026-11-15); see
     OC-06 06d-3. The keys are `objectCapture.flow.tips.server` and `objectCapture.native.finishAnytime`.

### As built on the web (2026-11-15, night; not committed)

- **Admin model detail** (`pages/admin/model/ClosedSideNote.tsx`), at the top of the "Görüntüler" card:
  - When `closedSide.suspected` is set, one line: the code, then one sentence per basis, then the side as the renders
    name it (`captureReview.view.<side>`), when there is a side.
  - For a root vendor scan, a capture-facts line: pass completed yes / no / unknown, the shots, and the passes begun.
    It reads "unknown" when `captureFacts` is NULL or of another shape. A repair child shows none, because the facts
    are stored on the root only.
  - Parsing is in `components/capture/closedSide.ts`.
- **The vendor's model page** shows `closedSide.advice` through `CaptureAdviceList` (the shared advice texts), with no
  heading. `SIDE_NOT_SHOT` is released (owner-approved 2026-11-15), so its sentence shows and nothing else of the flag
  does; a test pins that. Another shipped code in the same field shows too; a test pins that as well.

New admin sentences for the owner:

| Key | tr | en |
| --- | --- | --- |
| `admin.models.closedSide.basis.PHONE_NO_SCAN_PASS` | Telefon tamamlanmış bir tarama turu bildirmedi. | The phone reported no completed scan pass. |
| `admin.models.closedSide.basis.FILE_SIGNALS` *(superseded 2026-11-16: it left out the corner; see the fixes below)* | Dosya kapalı, kaba ve düz bir taraf gösteriyor. | The file shows a closed, coarse, plain side. |
| `admin.models.closedSide.side` | Görüntülerdeki adı: {{side}}. | In the renders it is called {{side}}. |
| `admin.models.captureFacts.known` | Çekim bilgisi · tur tamamlandı: {{completed}} · çekim: {{shots}} · başlanan tur: {{passes}} | Capture facts · pass completed: {{completed}} · shots: {{shots}} · passes begun: {{passes}} |
| `admin.models.captureFacts.unknown` | Çekim bilgisi · tur tamamlandı: bilinmiyor | Capture facts · pass completed: unknown |
| `admin.models.captureFacts.yes` / `.no` | evet / hayır | yes / no |

### Re-checking a size rejection without scanning again (OC-00 rule 28 b; as built 2026-11-15, night; not committed)

**Route.** `POST vendor/products/:productId/assets/:assetId/size-recheck`. It is throttled at 20 a minute and audited
as `asset.size_recheck`.

**Answers.**
- 202 with the new version and `created: true`.
- 202 with `created: false` when a repeat finds the version it made still on its way or in review (a double click).
  Nest's reply applies the route's own code, so only `created` tells the two apart.
- 409:
  - `ASSET_RECHECK_NOT_ALLOWED` with `details.reason`, which is one of `NOT_A_SIZE_REJECTION`, `CHECK_RUNNING`,
    `SIZE_UNCHANGED`, `SUPERSEDED`;
  - `ASSET_RECHECK_BUSY`;
  - `ASSET_RECHECK_FILE_GONE`.
- 503 `QUEUE_UNAVAILABLE`.
- 404 for a version of another product.

**The rule** is one function, `assets/size-recheck.ts` `sizeRecheckBlock`. The vendor asset routes show its answer as
`sizeRecheck: boolean`. A re-check is allowed only for a version that meets all of these:
- a root `TIER3_VENDOR_SCAN` that the worker rejected (not an admin: `reviewedAt` NULL);
- the worker's structured reason has `SCALE_MISMATCH` as its only issue;
- the size check for partial scans is not `RUNNING`;
- it has a raw key, and the object exists (asked only by the action);
- the product's size, written as the worker writes it (metres, two decimals), differs from the rejection's
  `params.listing`. That listing is the size the scan was checked against at its upload.
- no newer version of the product is `PENDING`, `CONVERTING`, `VALIDATING` or `ADMIN_REVIEW`;
- no newer root from the same raw file has been checked already, rejected again or approved (`SUPERSEDED`). Only
  that newest check may be re-checked. A `FAILED` one, from a refused enqueue, does not count.

**What it does.** All of it happens under the product lock, then the version's row lock:
- It makes the next version with:
  - the same raw key (shared, as a repair child shares its source's);
  - the same tier and source format;
  - `captureFacts` copied;
  - status `PENDING`;
  - no `fileSize` (the phone finds its own upload by size).
- It moves the live `SCAN_FRAMES` set of every root of the product with that raw key to the new version (an
  `UPDATE … asset_id`, no copy).
- It writes the audit row.
- After the commit it queues the normal `process-asset` job at the current size. That job runs conversion, the
  closed-side flag, validation, the partial-scan size check, the checkpoint, review and the judge.

**Why the set moves, and why consent still holds.**
- A set belongs to the root it is kept beside. Without the move, approving the new version would leave the photos
  alive, because `expireForApprovedAsset` keys on the root. The judge would also find none.
- The set keeps its uploader and its consent version. Every use still checks the uploader's own consent
  (`objectCaptureConsentVersion`). A withdrawal expires sets by uploader, wherever they are attached.
- Nothing about consent is read or written by the re-check.
- No migration.

**A refused enqueue** fails the new version with `Kuyruğa eklenemedi; yeniden kontrolü biraz sonra tekrar başlatın.`
(a new sentence). The old version stays eligible, so the re-check can be started again.

**Web.** On the vendor model page, under each version for which `sizeRecheck` is true, there is a size sentence, a
button and the refusal sentences. The new version becomes the newest and is followed and polled like any upload.

New web sentences (vendor, "siz") and the audit label:

| Key | tr | en |
| --- | --- | --- |
| `vendorModel.recheck.size` | İlandaki ölçü artık {{size}} m. Taramayı yeniden çekmeden bu ölçüyle kontrol ettirebilirsiniz. | The listed size is now {{size}} m. You can have the scan checked against it without scanning again. |
| `vendorModel.recheck.button` | Yeni ölçüyle kontrol et | Check against the new size |
| `vendorModel.recheck.errors.ASSET_RECHECK_BUSY` | Bu ürünün daha yeni bir sürümü işleniyor veya incelemede. O sürüm bittikten sonra yeniden deneyin. | A newer version of this product is being processed or is in review. Try again once that version is done. |
| `vendorModel.recheck.errors.ASSET_RECHECK_FILE_GONE` | Bu sürümün dosyası artık yok. Modeli yeniden yükleyin. | The file of this version is gone. Upload the model again. |
| `admin.audit.actions.asset_size_recheck` *(superseded 2026-11-16: written before the check is queued; see below)* | 3D model yeni ölçüyle yeniden kontrole gönderildi | 3D model sent to be checked again against the new size |
| API `RECHECK_ENQUEUE_REFUSAL.reason` (stored as the new version's reason) *(held back 2026-11-16 until read; read and released by the owner 2026-11-16, OC-00 rule 31)* | Kuyruğa eklenemedi; yeniden kontrolü biraz sonra tekrar başlatın. | (message) The 3D queue is unavailable; start the re-check again later. |

**Not handled.** If the phone's outbox sends frames for the old root after a re-check, they form a new set on the old
root (a rejected root still takes evidence). *Superseded by the fixes below (2026-11-16).*

### As built: fixes after the independent review of 2026-11-16 (not committed)

**M1, the scan's photos follow the version in review.** "The versions of a scan" are the roots of the product that share
its raw key (`capture-evidence.service.ts` `scanRootsOf`; a repair child is not a root).
- **Upload.** An upload addressed to a root that has a newer root of the same scan (not `FAILED`) is stored beside the
  newest one (`newestScanRoot`), in the unlocked pre-check and under the product lock alike; that root is locked and its
  status decides (an approved one is 409 `EVIDENCE_ASSET_APPROVED`). The phone cannot know the new id, so the server
  redirects; the 201 answer gains `assetId`, the version that holds the set (additive; the phone reads only status and
  code). "The earlier set goes" now expires the live sets on every version of the scan, so a set left on a `FAILED`
  re-check cannot live beside a later one.
- **Move.** The re-check's move also requires `product_id`; of the sets it brought, only the newest stays live
  (`evidenceSetsExpired` in the audit row).
- **Approval.** `expireForApprovedAsset` expires the live sets of every version of the approved root's scan.
- **Rejection.** No rejection hook touches scan photos (an admin's or the worker's rejection writes none; a rejected
  scan keeps its set for a re-check). Unchanged.
- **Readers.** The judge, the admin evidence routes and `forAsset` read the set on the version they are given; since
  the set is always on the newest version, they find it on the version in review. The leave check, which the phone sends
  with the first asset id, reads through `forScan` (the newest version); its cap of 3 stays on the id the phone sends.

**M2, side names.** `closed-side.ts` names a side after the review render whose camera looks at it (`VIEW_DIRECTIONS`,
moved to `repair/contracts.ts`, the one table `render.py` follows): the face whose outward normal is glTF -Z is
`front`. Before, +Z was `front`, the inverse of the renders; left and right agreed. The eval's own probe renders
(OC-07-eval.md "Case 2026-11-15", "glTF +Z = front") are not the review renders: by the stored names the chair's
unseen back (at -Z) is now `front`, the side the "front" render shows. Records written before carry the old names; none
are deployed; the local test database (`oc_test_1115`) may hold some and was not read or changed.

**M3, a RUNNING mark that is never ended.** The worker writes `sizeCheckAt` and `sizeCheckUntil` with the mark:
`sizeCheckUntil` = mark + the Blender line's wait (660 s) + `SCAN_CHECKPOINT_TIMEOUT_MS` + 300 s. One API rule,
`size-recheck.ts` `sizeCheckRunning`, read by `sizeRecheckBlock` and `repairFollowState`: RUNNING counts only until
`sizeCheckUntil`; a mark without it (a worker before this fix) counts from the row's `updated_at` with today's defaults.

**M4, a repair child's decision.** `sizeRecheckBlock` refuses `CHILD_DECIDED` (409 `ASSET_RECHECK_NOT_ALLOWED`) when a
child of the root is `VALIDATED` or has `reviewedAt`, and `BUSY` while a child is on its way or in review, whatever its
version number.

**Minor.** The re-check reads the caller's team standing again under the product lock (403 `VENDOR_MEMBERSHIP_ENDED`,
`VENDOR_NOT_APPROVED`). A refused enqueue writes `asset.size_recheck_failed` after `asset.size_recheck`. The admin's
audited first look is per set and the root it is kept beside (`metadata.rootAssetId`): after a move the next look writes
a new record naming the new version. The closed-side texture limit is read from the image header before decoding.

**Sentences held back (OC-00 rule 29), released 2026-11-16 (rule 31).** Until the owner had read them, the vendor saw
`common.error` for the re-check's refusals and for `vendorPhotoModel.consent.notRenewed` (web `lib/unreadSentences.ts`,
`UNREAD_VENDOR_SENTENCES_RELEASED`), and a version failed by a refused re-check enqueue carried the upload's refusal
sentence (`RECHECK_REFUSAL_SENTENCE_READ` in `vendor-assets.controller.ts`). The owner read and approved all of them on
2026-11-16; both constants are `true`: each refusal shows its own sentence, the consent step shows `consent.notRenewed`,
and the failed version stores the re-check's own reason.

No migration: the new fields live in `repair_metadata` (jsonb) and existing columns.

New or changed sentences of these fixes (the vendor ones read and released by the owner 2026-11-16, rule 31; the admin
ones not read by him yet):

| Key | Who sees it | tr | en |
| --- | --- | --- | --- |
| `admin.audit.actions.asset_size_recheck` (changed) | admin | Satıcı 3D modelin yeni ölçüyle yeniden kontrolünü istedi; yeni bir sürüm oluşturuldu | Vendor asked for a 3D model to be checked again against the new size; a new version was made |
| `admin.audit.actions.asset_size_recheck_failed` (new) | admin | Yeni ölçüyle kontrol başlatılamadı: 3D kuyruğu kullanılamıyordu | Check against the new size could not start: the 3D queue was unavailable |
| `admin.audit.actions.asset_reject_auto` (changed) | admin | Fotoğraf modeli sistem tarafından reddedildi: fotoğrafları artık saklanmıyor ya da yükleyenin veya kabul edenin izni onları artık kapsamıyor | Photo model rejected by the system: its photos are no longer kept, or the uploader's or accepter's consent no longer covers them |
| `admin.audit.actions.capture_evidence_expire` (changed) | admin | Bir yönetici, silme talebi üzerine çekim fotoğraflarının saklanmasını sonlandırdı | An admin ended the keeping of shoot photos at a deletion request |
| `admin.models.closedSide.basis.FILE_SIGNALS` (changed) | admin | Dosya kapalı; bir taraf karşısındakinden çok daha kaba ve düz, bir köşesi yerden kalkık, karşı taraf ise yere basıyor. | The file is closed; one side is much coarser and plainer than its opposite and has a corner off the floor, while the opposite side stands on it. |
| `admin.models.captureFacts.noFlagNote` (new) | admin | Burada bayrak olmaması her tarafın çekildiği anlamına gelmez. | No flag here does not mean that every side was shot. |
| `vendorModel.recheck.errors.ASSET_RECHECK_NOT_ALLOWED` (new; read and released 2026-11-16) | vendor | Bu sürüm listelenen ölçüye göre yeniden kontrol edilemez. | This version cannot be checked again against the listed size. |
| `vendorModel.recheck.errors.QUEUE_UNAVAILABLE` (new; read and released 2026-11-16) | vendor | Kontrol şu anda başlatılamadı. Biraz sonra yeniden deneyin. | The check could not be started right now. Try again in a little while. |

Held back as well until 2026-11-16 (written before): `vendorModel.recheck.errors.ASSET_RECHECK_BUSY`,
`.ASSET_RECHECK_FILE_GONE`, `vendorPhotoModel.consent.notRenewed` and the API's `RECHECK_ENQUEUE_REFUSAL_OWN.reason`.
While held, a vendor saw `common.error` (Bir şeyler ters gitti. / Something went wrong.) on the page, and the products
page's tooltip of a version failed by a refused re-check showed the upload's stored refusal, `Kuyruğa eklenemedi;
dosyayı yeniden yükleyin.` **Read and released by the owner on 2026-11-16 (OC-00 rule 31):** each shows its own
sentence now, and a version failed by a refused re-check stores `Kuyruğa eklenemedi; yeniden kontrolü biraz sonra tekrar
başlatın.`

## Out of scope

- API, schema, mobile and review UI changes (D1 option 2 would be one). 07e is the exception, as specified above.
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
