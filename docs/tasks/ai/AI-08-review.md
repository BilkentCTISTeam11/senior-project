# AI-08 independent review (scan analysis, Blender repair, versioned review)

Reviewer: independent, read-only. Scope: `apps/worker/src/repair/*` (TS + `analyse.py`, `repair.py`, `render.py`), `pipeline.ts`,
`convert.ts`, `db.ts`, `storage.ts`, `main.ts`, `scripts/copy-repair-scripts.mjs`, `packages/jobs/src/index.ts`, migration
`20261029170000_ai_scan_repair`, `schema.prisma`, and the API asset/admin/storage changes.

Checks run: worker `tsc --noEmit` clean; worker repair/pipeline/db/storage/convert unit tests 95 pass / 1 skipped (the opt-in Blender
integration); API typecheck clean; API `src/assets`, `admin-assets.controller.spec.ts`, `src/storage` 155 pass. Blender is not installed, so
the Python was reviewed by reading against the Blender 4.2 API only; nothing in it has ever been executed (the `__pycache__` in the tree is
from a syntax compile only).

## Summary

The architecture is sound and the source-preservation design is good: the child is a separate row created under the product lock, every
worker write on the child is fenced by token + lease + `status='CONVERTING'`, the unique index plus deterministic job id give real
idempotency, the repair script only writes a separate patch object and never touches imported meshes, the original raw upload and
normalised GLB are never overwritten (child GLB key uses the child id + content hash), the migration is additive and forward-safe
(NULLs are distinct in the unique index; FK is `RESTRICT`), the runner has strong output allow-listing, size caps, PNG/GLB signature checks
and docker container cleanup, and the glTF Y-up <-> Blender Z-up mapping is correct in all three Python files (checked by hand:
`(x,y,z)->(x,-z,y)` and its inverse are proper rotations, so no winding flip; render camera directions and the camera basis are consistent).
Review PNGs fail closed when the private bucket is not configured.

However the analysis script has a hard API bug that makes the feature dead for exactly the meshes it targets, the admin "retry" path can
corrupt a repair child, and a failed/rejected child is visible to the vendor as the product's model status. Nothing found can delete or
modify the original scan or promote a child to current.

## MUST-FIX

### M1. `analyse.py:181-183` misuses `mathutils.geometry.tessellate_polygon` (crashes on every mesh that has a boundary loop)
`tessellate_polygon([points])` returns a list of **index tuples** into the polyline, not vertex coordinates. The code does
`(t[1]-t[0]).cross(t[2]-t[0])` on ints, so the first closed boundary loop raises `AttributeError: 'int' object has no attribute 'cross'`.
`repair.py:250-251` uses the same function correctly (`for a,b,c in tessellated` and indexes `cap_points`), which confirms the analysis
copy is wrong.
Failure scenario: an open-bottom box (the headline case) makes `analyse.py` throw; `analysis.json` is left as an empty file by
`open(dst,'w')` before `analyse()` runs, `JSON.parse('')` throws in the runner, `scanCheckpoint` records `ANALYSIS_FAILED`, and no repair is
ever attempted. `repair.py` also calls `analyse(src)` for every operation (line 317), so it would crash the same way. The source is preserved,
so this is "feature dead", not data loss, but it is silent (only a warn log) and the unit tests cannot see it.
Fix: `triangulated_area = sum((points[b]-points[a]).cross(points[c]-points[a]).length/2 for a,b,c in tris)`. Compute the JSON before
opening the destination file. Add a Blender-run test with a synthetic open-bottom box (see S6) so this class of API misuse is caught.

### M2. Admin retry of a repair child re-queues it as `process-asset` (`apps/api/src/admin/admin-costs.controller.ts:127,136-160`)
The "failed" list (line 127) marks any FAILED row `retryable` when `rawObjectKey !== null`; repair children copy the source's
`raw_object_key` and are stored with `source_format='GLB'` (`db.ts` `createRepairChild`). `retry` flips the child to PENDING and enqueues
`{type:'process-asset', rawObjectKey: <source raw>, sourceFormat:'GLB'}`.
Failure scenario: a child that exhausted its two attempts (FAILED, `state:EXHAUSTED`) is retried by an admin. `processAsset` runs on the
child: if the source raw was GLB the child becomes an unrepaired byte-for-byte clone of the source, status `ADMIN_REVIEW`, still carrying
`repairStrategy`/`repairMetadata.state` of a repair that never happened (an approver would believe it is a repaired version). If the raw was
FBX/OBJ/USDZ/GLTF it is parsed as a GLB and is REJECTED. `scanCheckpoint` skips children, so nothing detects this. It violates the spec rule
that a retry reuses the same child and immutable input.
Fix: in `retry`, reject `repairSourceAssetId != null` (409/404) or enqueue `repair-asset` with the persisted identity and reset the
attempt counter through a worker-owned path; exclude children from `retryable`. Consider storing `raw_object_key = NULL` on children so no
generic path can reprocess the parent's raw upload (provenance can live in `repair_metadata`).

### M3. A failed/rejected/pending repair child masks the valid source in the vendor product list (`apps/api/src/catalog/vendor-products.controller.ts:112,133`)
`assets: { orderBy: [{isCurrent:'desc'},{version:'desc'}], take: 1 }` is "the version in use, else the newest upload". The child always has the
highest version. For any product without a current model (every first scan upload) the vendor sees the child's status and
`rejectionReason`: PENDING/CONVERTING while repair runs, and FAILED ("Scan repair infrastructure failed.") or REJECTED
("REPAIR_VALIDATION ...") if repair fails, even though the uploaded scan is valid and sitting in `ADMIN_REVIEW`.
This is exactly the outcome the task says must never happen ("a failed repair can never reject ... a valid source version"), at the
user-visible level. The same pattern exists wherever "newest version" is used to describe the product's model.
Fix: restrict that query (and any similar "latest version" status lookup) to roots (`repairSourceAssetId: null`), or only surface children
once they are `ADMIN_REVIEW`+ and always as a separate field (`repairedAssetStatus`, which the asset endpoints already provide). Add an API test
that a REJECTED/FAILED child does not change the product-list asset status.

### M4. No executed evidence for any Python behaviour (acceptance criteria 3 and 7 are unmet)
`scripts.test.ts` only greps the script text (`toContain('remove_doubles...')`, `not.toContain('holes_fill')`); there are no synthetic mesh
fixtures (open-bottom box, small hole, concave base, feet, mirrored UVs, invalid topology), no coordinate assertions, and the five-scan
integration test is opt-in and has not been run. M1 shows the cost of this. The feature must not be enabled (and the review treats the
Python as unverified) until a Blender 4.2 run produces: the synthetic fixture results, the five licensed-scan before/after sheets and metrics
JSON, and a check that `dist/repair/*.py` resolve from the compiled runner. See also S6.

## SHOULD-FIX

### S1. Deterministic "no safe repair" is treated as an infrastructure failure (`repair.ts:15`, `pipeline.ts:398-405`)
`repairScan` throws `ConversionError(..., 'REPAIR_VALIDATION')` when no operation survived the guards, but `processRepair` only maps
`RepairValidationError` to REJECTED. A `ConversionError` falls into the infra branch: child FAILED, error rethrown, BullMQ retries, a second
identical Blender run, then `EXHAUSTED`. Result: two wasted Blender runs, and a permanently FAILED child that is vendor-visible (M3) and
admin-"retryable" (M2). Map `ConversionError` (and `BLENDER_UNAVAILABLE`) explicitly: no-op/guard outcomes -> terminal non-retry state
(REJECTED with a clear code, or better a dedicated skipped state that is hidden from vendors), as the spec's "skip reasons" intend.

### S2. Post-repair quality gate does not prove the repair did anything or kept the source (`pipeline.ts:302-311`, `heuristic.ts:24-29`)
Only "not worse" is checked (`boundaryEdgeCount` after <= before, bounds within max(5 mm, 2%)). A patch that fails to weld (still adds its own
boundary edges would be caught, but an equal count or a replaced/shifted source passes), a Blender round trip that loses material features,
or a repair that closed nothing, can all become an `ADMIN_REVIEW` child. Require strict improvement (boundary edges decreased by at least
the targeted loops, or closed targeted loops), non-decreasing triangle count and surface area, and unchanged component count; reject
non-finite geometry explicitly (`inspectGlb` bounds only). Also remove the duplicate `assertRepairQuality` in `heuristic.ts` (the integration
test uses it, the pipeline uses its own `checkRepairQuality`, so the integration run would not test what production runs).

### S3. Child interacts badly with publish lock and vendor moderation signals
- `vendor-products.controller.ts:309`: the V26 publish lock counts any `ADMIN_REVIEW` row, so an unreviewed repair child blocks publishing
  even after the admin approved the vendor's actual scan. Either count only roots or auto-resolve the child on source approval; at minimum
  document it for the admin UI (AI-09).
- `admin-products.controller.ts:177` (`rejectedAssets` in `vendorSummary`) counts all REJECTED rows, so system-rejected repair children are
  counted as vendor rejections. Exclude `repairSourceAssetId != null`.
- `admin-costs.controller.ts:68` counts every `asset3D` as a vendor "model job" for cost estimation, now inflated by children (arguably
  correct for compute cost, but should be a deliberate decision).

### S4. Colour continuation is likely in the wrong colour space (`repair.py:79-105,136-143`)
`image.pixels` for 8-bit images returns the stored (sRGB-encoded) values without colour management, while the Principled `Base Color` and
glTF `baseColorFactor` are linear. Sampling a texel and writing it straight into `default_value` will make repaired patches lighter than the
surrounding texture. Convert sRGB->linear when `image.colorspace_settings.name == 'sRGB'` and the image is not float, and verify on the
five-scan run. Also the sampled value ignores the material's base-colour factor multiplier.

### S5. Time budgets are tight and queue wait is charged to them (`pipeline.ts:266,328`, `convert.ts:167-205`)
A repair job serialises up to five Blender launches (repair, re-analysis, two renders, USDZ) under one 240 s deadline, while every Blender call
also waits behind `blenderTail` for unrelated conversions. The source checkpoint has the same 240 s across analysis + render, and holds the
`process-asset` slot for sources that validation will then reject (the checkpoint runs before `validateGlb`). A slow queue turns into
`ANALYSIS_FAILED` for the root, which is never retried (the job succeeds), or repeated deadline aborts -> `EXHAUSTED`. Start the deadline when
the Blender call actually begins (or per stage), run the checkpoint only after the source passes validation, and make `ANALYSIS_FAILED` eligible
for the sweeper.

### S6. Tests exercise mocks of themselves rather than the risky paths
- Python: string greps only (M4).
- `db.test.ts`/`pipeline.repair.test.ts` mock `pg` and every collaborator; nothing runs the `INSERT ... SELECT` with unresolved param types
  against an enum column, the jsonb `||`/`-` merges, `leaseExpiresAt` timestamp round trip, the exhausted CTE (`FOR UPDATE SKIP LOCKED` inside a
  CTE), or concurrent create/claim. These are the idempotency guarantees the spec asks to be proven. Add a real-DB e2e (the repo has the pattern)
  for: concurrent `createRepairChild` + upload version allocation, double `claimRepair`, stale `finishRepair` after reclaim/admin decision,
  sweeper idempotence.
- Runner tests do not cover docker timeout kill, or that a Blender Python exception (which exits 0 without `--python-exit-code`) is surfaced
  as a clear error.
- No API test for the new `retry`/list paths with children (M2/M3).

### S7. Review previews silently never work in any environment
`S3_REVIEW_BUCKET` is read straight from `process.env` in both `worker/src/storage.ts:37` and `api/src/storage/storage.service.ts:128`; it is
not in either env schema, `.env.example`, CI env, or any compose file. Both sides fail closed (good), but every `renderManifest` then
throws and is swallowed as `BEFORE_PREVIEW_UNAVAILABLE`, so the product ships "no previews" with only a metadata flag. Add it to the typed
configs, `.env.example` (the CI job requires this for new CI vars) and the deployment notes, and log a one-time warning at worker start when
Blender is on and the bucket is missing.

### S8. Cap/skirt emits zero-area faces (`repair.py:242-269`)
When any ring vertex is above `EPS` the skirt is built for the whole ring, including vertices already at y=0, producing coincident `top_ids`
/`cap_ids` vertices and degenerate triangles (e.g. top[v]==cap[v], top[u]==cap[u]) that are never removed (the spec requires removing
degenerate new faces). Only duplicate/project vertices with `y > EPS` (reuse the top id otherwise) and skip triangles with area <= EPS.

### S9. `crosses_retained` is a weak overlap guard (`repair.py:191-205`)
A new triangle is accepted as soon as it shares *any* vertex (within 2e-6) with the old triangle it intersects, so a cap triangle that slices
through retained geometry at one shared vertex passes. Tighten to "shares an edge, or intersection is only along the seam" or test the new
patch against retained faces excluding the loop's adjacent faces. `repair_mirror` does not call it at all and does not check winding
consistency against the neighbouring boundary edges the way `repair_loops` does.

### S10. Blender round trip re-encodes the whole scan
The child is a full `export_scene.gltf` of the imported scene: textures are re-encoded (JPEG quality 75 default), extensions Blender does not
round-trip are dropped, and the file can exceed the 5 MiB `maxFileBytes` that the source met. The latter is handled safely (child REJECTED by
`validateGlb`), but the first two silently degrade the vendor's asset in the child. Set explicit exporter image options and record the
round-trip deltas (file size, texture count/size) in the metrics so the admin can compare.

## NITS

- `apps/worker/src/repair/__pycache__/` is untracked and not gitignored; it will be committed. Delete it and ignore `__pycache__/`.
- Blender is launched without `--python-exit-code 1` (`convert.ts:187-190`): a Python exception exits 0 and surfaces only as a missing/empty
  output file. Add the flag so errors are explicit and the first stderr line can be logged.
- `analyse.py`: open `dst` only after `analyse()` returns (prevents empty-file artefacts), close the `open(src,'rb')` handle, and consider
  logging the traceback to stdout with a `KEYIF_REPAIR_ERROR` prefix.
- `mirror_candidates` requires reflected vertices to match within 1e-5 m, and the mirror plane is the post-normalise bbox centre, so on real
  scans `mirror_x/z` will practically never fire and, when it does, it only fills triangular holes whose three edges are existing boundary
  edges (not a "missing patch"). Fine as a conservative placeholder, but the `score` (1 - mean distance/diagonal) is not discriminative
  (almost always > 0.95) and the name oversells it. Also the dict/frozenset build is O(faces) memory x2 axes up to the 500k cap, which can
  exceed the 120/180 s Blender timeout (safe failure).
- `selectStrategy` pushes `MIRROR_UNCERTAIN` for every object without symmetry and never records skip reasons for rejected base/hole candidates
  (non-simple loop, residual too large, hole too big), so reviewers cannot see why strategy is `none`.
- Fill-hole guard (<= 5 cm planar loop) will also close genuine small openings (cable grommets, handle slots, pen cups). Spec-level, but
  worth a skip reason + admin visibility (`COLOUR_*`/face counts are recorded; hole count and loop ids are not).
- `admin-model-requests.controller.ts:215` still allocates `count + 1`; it is under the product lock, but use `max(version)+1` like
  `allocateVersion`. Consider `@@unique([productId, version])` after a data check, since correctness depends on every creator using the lock.
- Child `product`/parent consistency is only enforced in application code; a DB trigger or composite FK would stop a mis-parented child.
  Verify `DELETE FROM products` (hard delete cascade) with a parent+child pair on the `RESTRICT` self-FK in the e2e DB.
- `render.py` frames with the source bounds only; the pipeline passes the common frame so this is fine, but the script itself cannot detect a
  repaired model that exceeds the frame (no clipping check). Cycles denoising is not bit-reproducible, so "immutable content-hashed" preview
  keys will differ on retry (harmless, extra private objects).
- `putObject` now has `(key, body, contentType, cacheControl, signal)`; callers passing `undefined` for cache control are easy to misorder.

## What was verified OK (no action)

- Original scan safety: `repair.py` never assigns `.co`, never edits source meshes/UVs/images/materials, outputs only to the temp workspace;
  all DB writes in `processRepair` target the child id; `fullGlbObjectKey(childId, ...)` cannot overwrite the source key; `promoteAsset` is
  never called from the repair path; `finishRepair` refuses `isCurrent` and non-allowed statuses.
- Fencing/idempotency: claim is one conditional UPDATE; heartbeat and final write require matching token, `CONVERTING` and a live lease; attempts
  capped at 2 and mirrored by an `EXHAUSTED` state; terminal `ADMIN_REVIEW/VALIDATED/REJECTED` children return early and are never re-enqueued;
  deterministic job id with remove-completed/retry-failed logic in `main.ts`; `createRepairChild` is serialised by the product row lock and reuses
  an existing child by the unique key; `getRepairTarget` rejects recursive repairs, wrong parent/product/tier/hash, drifted strategy/analysis and
  a source whose normalised key changed.
- Migration: additive columns, nullable, FK `ON DELETE RESTRICT ON UPDATE CASCADE`, unique index tolerant of ordinary NULL rows; matches the
  Prisma schema (`map: "assets_3d_repair_attempt_key"`).
- API: `repairMetadata` (token/lease) is stripped from every response through `assetReviewResponse`; previews are 300 s presigned URLs from a
  separate bucket with a strict key regex and are only built inside owner/admin handlers; upload and parametric creation now allocate versions
  under `lockObjectProduct` with `max+1`; public product endpoints select VALIDATED rows through explicit mappers (no repair fields found).
- Coordinate mapping: `gltf()`/`blender()`, base plane `y=0`, mirror axes (0 -> X, 2 -> Z in glTF space), render directions
  (front = glTF -Z -> Blender +Y, etc.) and the camera basis construction are mutually consistent; `export_yup=True` returns the patch to Y-up.
- Winding: loop ring orientation is derived from the retained face's traversal direction (and skipped when inconsistent), cap triangles are
  aligned to the ring normal, and skirt triangles traverse the shared edge opposite to the retained face and the cap edge opposite to the cap.

## Verdict

**Request changes** (4 must-fix: M1 analyse.py `tessellate_polygon` misuse, M2 admin retry re-queues repair children as `process-asset`, M3 child
status masks the source in the vendor product list, M4 no executed Blender evidence for the Python / acceptance criteria 3 and 7).

## Fixes applied

Date: 2026-10-29. Executed with a real Blender: `/opt/homebrew/bin/blender` **5.2.2 LTS** on the arm64 dev Mac (`BLENDER_MODE=local`). Production
uses Blender 4.2.3 in an x86_64 Docker image that cannot run on this machine, so the 4.2 behaviour is still unexecuted (see the risk list below).

| Finding | Fix | Evidence |
| --- | --- | --- |
| M1 `tessellate_polygon` indices | `analyse.py` now sums `(points[b]-points[a]).cross(points[c]-points[a])` over the index triples. The only other use (`repair.py` cap tessellation) already used indices correctly and was re-checked. `analysis.json` is now written only after `analyse()` succeeded (no empty file), the source file handle is closed. | open-bottom box analyses and repairs; `scripts.test.ts` forbids `t[0..2]` coordinate use |
| M2 admin retry of a child | `AdminCostsController.retry` answers 409 `ASSET_NOT_RETRYABLE` for any row with `repairSourceAssetId`, the claim `updateMany` also requires `repairSourceAssetId: null`, and the failed list marks children `retryable: false` (and returns `repairSourceAssetId`). Chosen over enqueueing `repair-asset`: the worker sweeper already re-queues FAILED children below the attempt cap and only the worker may reset attempts. | `admin-costs.controller.spec.ts` (4 tests: child refused with no claim/audit/queue, root still `process-asset`, claim cannot match a child, list flags) |
| M3 child masks source | Vendor list query `assets.where = { OR: [{ isCurrent: true }, { repairSourceAssetId: null }] }`: a child is shown only when an admin made it the current model; otherwise the newest upload is shown. The child's state stays available through the asset endpoints (`repairedAssetStatus`). | `vendor-products.controller.spec.ts` (list: PENDING/CONVERTING/REJECTED/FAILED child, approved child, current source) |
| M4 executed evidence | `fixtures/generate_fixtures.py` (Blender builds six small GLBs: open-bottom textured box, same with a one-colour texture, box with a 2 x 2.5 cm side hole, X-symmetric block missing one triangle, closed box, degenerate/empty), `fixtures/manifest.json` (expectations), `fixtures/assert_repair.py` (Python assertions inside Blender), rewritten `repair.integration.test.ts`. GLBs (about 130 KB) are generated at test time, not committed. Assertions: source triangles unchanged incl. winding, added count equals metrics, welded surface closed, manifold, consistently wound, signed volume exact (outward normals), base cap plane `y=0` facing down, hole patch in the wall plane, no zero-area triangles, patch colour in linear space, six non-blank distinct PNGs before and after, shared `assertRepairQuality` gate, `NO_IMPROVEMENT` for a no-op, `NO_SAFE_REPAIR` for a closed box. Mutation check: forcing the sRGB decode off makes the run fail on the colour assertion. | integration run: 6 passed, 1 skipped (licensed scans, opt-in) |
| S1 no safe repair is not infrastructure | `repair.ts` throws `ConversionError(..., 'NO_SAFE_REPAIR')`. `processRepair` maps it, quality failures and validation failures to a terminal REJECTED child (`state: SKIPPED_NO_SAFE_REPAIR` / `REJECTED`, `rejectionCode`), no rethrow, `enqueuePending: false`, so no second Blender run and no sweeper pick-up. `BLENDER_UNAVAILABLE` becomes FAILED with `state: SKIPPED_BLENDER_UNAVAILABLE` (excluded by the sweeper) and no throw. Only real infrastructure errors still rethrow. | `pipeline.repair.test.ts`, `db.test.ts` |
| S2 quality gate | One gate, `assertRepairQuality` in `heuristic.ts`, used by pipeline and integration test (the duplicate is gone). It rejects worse topology (boundary edges, branching, non-manifold, extra components), dropped triangles or shrunk surface (`REPAIR_SOURCE_CHANGED`), bounds drift, and anything without a measurable boundary improvement (fewer boundary edges, fewer loops or a shorter total boundary) as `NO_IMPROVEMENT`. Non-finite values were already rejected by the strict zod schema. | `heuristic.test.ts` (7 new cases) |
| S3 publish lock and moderation signals | `activate` counts `ADMIN_REVIEW` only for roots (`repairSourceAssetId: null`); admin product detail `rejectedAssets` and admin vendor insights (`rejectedAssets`, activity feed) exclude children. `modelJobs` in the costs overview keeps counting children on purpose (each is a Blender job); commented. | `vendor-products.controller.spec.ts`, `admin-products.controller.spec.ts` |
| S4 colour space | `sample_texture` decodes sRGB to linear for non-float sRGB images (`Image.pixels` is stored-encoding on 5.2, verified: 0.8/0.4/0.2 read back unchanged). Base-colour factor of a `Mix(MULTIPLY)` node in front of the texture is applied to the texel. | integration: patch colour 0.6038/0.1329/0.0331 |
| S5 time budget | `REPAIR_TASK_TIMEOUT_MS` (default 900 s) and `SCAN_CHECKPOINT_TIMEOUT_MS` (default 480 s) in the worker config. The source checkpoint now runs only after `validateGlb` passed (rejected sources no longer hold a Blender slot). Per-call Blender caps (120/180 s) unchanged. | `pipeline.repair.test.ts` (deadline from configuration) |
| S7 previews | `S3_REVIEW_BUCKET`, `REPAIR_TASK_TIMEOUT_MS`, `SCAN_CHECKPOINT_TIMEOUT_MS` appended to the worker section of `.env.example` and described in the README; worker logs a warning at start when Blender is on and the bucket is unset, and each missing before/after preview logs a warning with the error. | `main.test.ts` (2 tests), `pipeline.repair.test.ts` |
| S8 zero-area skirt | Only ring vertices above the plane are projected (others reuse their id); every triangle with a repeated vertex or area below EPS^2 is dropped. | box fixtures: exactly 2 added triangles, no degenerate added triangle |
| S6 (partial) SQL fencing | `db.test.ts` pins the whole fencing text: final write and heartbeat WHERE (`id`, `status = 'CONVERTING'`, token, live lease), token/lease removal and `is_current = false` on the final write, claim conditions and attempt cap, sweeper never selects terminal rows, analysis metadata only on roots. This is still a mock of `pg`; the real-DB concurrency e2e remains open. | `db.test.ts` (6 new tests) |
| Nits | `--python-exit-code 1` on every Blender launch (local and docker) so a Python exception fails the run; `apps/worker/.gitignore` ignores `__pycache__/` and the stale directory was deleted. | `convert.test.ts`, `usdz-source.test.ts` |

### Not done / still open

- S6 real-DB e2e (concurrent create/claim, stale finish, sweeper idempotence), S9 (`crosses_retained` still accepts a shared single vertex; `repair_mirror` does not call it nor check winding against the neighbour, though the integration fixture proves consistent winding for the supported triangle case), S10 (Blender re-encodes textures, round-trip deltas not recorded), `ANALYSIS_FAILED` is still not swept, and the five licensed-scan sheets (needs the real scans: set `REPAIR_FIXTURES_MANIFEST`).
- Nothing has run on Blender 4.2.3 or on x86_64 Docker. Run the same integration command against the production image before enabling the feature.

### Blender 4.2 vs 5.2

Verified on 5.2.2 only. Calls the scripts rely on and the 4.2 risk:

- `Image.pixels` colour handling (stored sRGB values for 8-bit images, no colour management): behaviour documented for both, asserted by the integration test, but only observed on 5.2.
- Shader node layout produced by the glTF importer: a texture is linked directly when baseColorFactor is white; with a non-white factor 4.2 builds a Mix(MULTIPLY) node. The script accepts both `MIX` and `MIX_RGB` and only reads enabled RGBA inputs. The factor path is not covered by a fixture on either version.
- `material.use_nodes = True` (deprecated from 5.0, removed in 6.0) and `bpy.data.worlds.new` + `world.use_nodes` in `render.py`: fine on both; will need changing when the image moves to 6.x.
- `export_scene.gltf(export_apply=True, export_yup=True)` and `import_scene.gltf`: same options on both. The 5.2 exporter drops mesh objects without faces ("no primitives"); 4.2 should too.
- `mathutils.geometry.tessellate_polygon`, `BVHTree.FromBMesh/FromPolygons/overlap`, `KDTree`, `bmesh.ops.remove_doubles`, `Mesh.loop_triangles`, `foreach_get` on `image.pixels` (numpy bundled in both): unchanged API; `BVHTree.overlap` triangle-level behaviour was only observed on 5.2.
- Cycles render (`samples`, `use_denoising`, disk area lights, `view_transform = 'Standard'`): PNGs rendered fine on 5.2; pixel values and denoising will differ slightly on 4.2, the test only demands non-blank, distinct, 256 x 256 images.
- `--python-exit-code 1` placed before `--python`: supported by both.
