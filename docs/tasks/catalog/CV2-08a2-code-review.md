# CV2-08a2 — Independent code review

Date: 2026-10-26. Reviewer: independent Codex Code Reviewer sub-agent.
Base: `ca84dde`, branch `feature/catalog-v2`.
Status: **IN PROGRESS — no acceptance approval**. Implementation/tests are still in flight.

## Review boundary

Reviewed AGENTS.md, CV2-08a2-support-geometry.md and the binding architect A1–A8.
Read-only source review; this reviewer owns this report only. No source, DB, network,
service, storage, seed, migration or commit operation. No tests executed concurrently
with the implementer. Root owns the separately inspected isolated API execution.

## Early source review

No concrete blocker found in the initial core snapshot:

- `surfaceSupport.ts` validates finite geometry and computed coordinates, rejects
  degenerate polygons, inverse-transforms guest corners using the engine convention,
  requires actual positive host intersection, samples positive polygon/cell intersections
  and preserves the specified overhang/flatness/base-height tolerances.
- The local unknown-map guard implements A2's bounded whole-map validation, millimetre
  rounding limits, null-hole semantics and invalid-map bounds fallback. A supported
  result requires a finite final height.
- `surfaceBindings.ts` counts complete raw-scene IDs before resolving a unique,
  parentless FLOOR/WALL host. Saved bindings record identity rather than transforms
  or unsupported historical capability claims.
- Validator integration keeps graph/capability/geometry/Y checks independent of
  anchor compatibility and AI origin. Existing room/vertical/opening/structure checks
  remain in place, and only SURFACE loses STEP_STRADDLE.
- Server passes a binding map derived from its separate stored-scene argument.
  Browser derives it from raw load input, forwards it through every wrapper call,
  and preserves it when `markSaved` omits authoritative saved-scene input.
- The offline owned-mesh generator calls production worker `computeHeightMap`.
  Checked-in fixtures include provenance, dimensions and mesh hashes. Worker tests
  compare regeneration byte-for-byte and assert actual raster hole/uneven/shelf
  properties; the engine gains no worker/glTF runtime dependency.

## Pending acceptance

The in-flight tests reveal three concrete coverage gaps communicated to root before
the final snapshot:

### T1 — Wall-normal regression is rotationally symmetric

The four-wall-normal test uses a square host, centered guest and no map; ignoring
   wall-derived rotation would still pass. Use a non-square host/off-centre guest or
   asymmetric map so all four normals affect the expected result.

### T2 — Diagonal success does not distinguish polygon and AABB sampling

The successful diagonal-cell case remains wholly within one cell even by AABB,
   so it does not reject an AABB sampling implementation. A narrow rotated diagonal
   centered at (-0.1,-0.1), width 1/depth 0.1/rotation π/4, with n=2 and max
   [1,1,1,null], reaches that null cell by AABB but misses it by actual polygon.

### T3 — Host-product identity failure is masked by anchor failure

The changed-host-product test substitutes a SURFACE-only product; independent
   anchor failure masks a broken host-product identity comparison. Substitute an
   otherwise valid disabled FLOOR/WALL host product and assert host-disabled plus
   absence of the saved capability warning.

The engine's parent-reassignment case already uses another valid parentless
disabled FLOOR host at the same coordinates (`host2`), rather than only a missing
parent. Removing the saved parent-ID comparison would make that case saveable
(the overlapping floor hosts only warn), so that existing assertion is meaningful.
Server/web/real-API draft reassignment cases currently use missing parents; those
prove graph rejection but do not independently pin reassignment compatibility.

Review the completed source/test snapshot and concrete evidence for geometry edge
cases, all identity/graph changes, retained hard checks, actual server get/check/save
baseline wiring and browser baseline transitions. Independently assess test quality
and complete required source review before acceptance. Root's actual isolated API
execution and broader validation remain separate evidence; none is implied here.
