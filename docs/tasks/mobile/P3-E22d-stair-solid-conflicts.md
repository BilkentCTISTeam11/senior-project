# P3-E22d — Block confirmed stair/wall/column intersections at save

Status: architect-approved (see amendments). 2026-11-11 implementation: D1-D3 partial and working, D4 open (see P3-E22-validation.md).
2026-11-11, baseline `9837b217`. Covers feedback 3 and the collision predicate used later by E22e. No migration expected.

### Independent architect approval (2026-11-11)

The Astra Building Architect approved implementation with these binding amendments:

- Prune using conservative candidate bounds before declaring required geometry unresolved. An unrelated distant unsupported
  object must not block the home. A potentially intersecting unsupported primitive remains unresolved, never clear or an AABB hit.
- The 1 mm epsilon is a linear contact/penetration tolerance, not a cubic-volume threshold. Document a coverage matrix for each
  current wall, structure, stair and rail primitive and verify the decomposition against generated geometry.
- D1–D3 may be recorded as partial enforcement; full delivery requires the D4 mutation paths below. Capture failures retain
  locally captured input and retry state. Never silently delete capture data or accept an invalid seed to bypass validation.
- Display clipping and headroom proxies are not physical intersection evidence. Intentional self-owned well/newel geometry
  is not an external obstacle; an independently captured structural column remains one.

Independent API/concurrency/security implementation review and tests remain required after coding.

## Problem and decision

Current hard save guards cover stair-room eligibility and stair/stair overlap. `RAILING_IN_WALL` tests samples outside room
polygons; `stairwellObstruction` is a plan-area approximation. Neither proves solid stair/wall/column intersection. Rendering
short walls cannot make the underlying intersection valid. Add one pure canonical geometry validator consumed by editors and
transactional server saves. A confirmed intersection is a conflict in the modeled geometry, not certification of the real site.

Alternative: make current plan warnings hard errors. This would reject valid over/under geometry and U-shaped central voids,
yet miss thin columns between samples. Reject that shortcut. A full external mesh-boolean engine adds dependency/license and
runtime cost; prefer analytic wall cells and convex decomposition of the solids already generated from the stair layout.

## D1 — Pure engine contract and ownership

Own new `packages/scene-engine/src/stairSolidConflicts.ts` and focused support/test modules, plus barrel export. Read the existing
layout/extrusion/evidence helpers. Coordinate edits to `homeStairs.ts`, `stairEditor.ts`, `stairs.ts` warning types and tests with
the fit implementer. Do not edit renderer `homeDollhouse.ts`; E22b owns additive display parts. Do not read three.js/React here.

Input: current placed spaces with actual room polygon, outer openings, internal structures/structureOpenings and full heights;
levels/elevations; stair params and resolved endpoints; evidence-resolved wall apertures from E22c. Missing data is explicit.
Output per stair: `CLEAR`, `CONFIRMED_MODEL_INTERSECTION`, or `UNRESOLVED_EVIDENCE`, plus stable conflict records identifying
connection, space, wall/structure, stair part and a home-frame witness location/bounds. Limit details deterministically.

1. Construct uncut wall solids at actual `level + space` Y, with the same wall thickness/structure footprint and vertical
   extents as the model. Subtract exact evidence-supported aperture cells only. A floor-well ring subtracts horizontal slab
   only; it never cuts a wall/column. Shared display filler has no authority to invent a measured obstacle or void. Duplicate
   observations of one shared wall must not produce contradictory closed solids across a supported aperture.
2. Test the actual staircase solid, including flights/treads/risers, landings/winders/radial parts, modeled well column/infill,
   and actual rail/newel solids. Use broad-phase bounds followed by positive-volume solid intersection. Stair footprint/bounds
   are broad phase only: U central void and space beneath a raised flight are not automatically solid. A thin column entirely
   inside a stair solid and a stair entirely inside a wall must be detected (surface crossing alone is insufficient).
   Distinguish obstacle provenance: captured room column/wall versus this stair's intentionally generated well/newel/support.
   Never register its own generated well/newel again as an external room obstacle or report intentional internal contact as a
   room-column conflict. The screenshot's round body has not been proven to be a captured column. Headroom/regulation clearance
   warnings remain diagnostic unless a separately reviewed measured-evidence rule establishes a true solid collision.
3. The decomposition must represent existing stair solids faithfully. Document each primitive/decomposition and check it against
   actual generated mesh vertices/occupied geometry. If a supported stair/structure shape cannot be evaluated, return unresolved;
   do not silently call it clear or substitute its entire bounding box. Handle straight/L/U/winders/spiral/helical before claiming
   general save coverage; the API can reject an unsupported attempted operation with a truthful validation-unavailable code.
4. Boundary touching is legitimate wall seating. Use one explicit numeric geometry epsilon (proposed 1 mm) and ignore only
   intersections within that geometric tolerance; test both sides. Do not reinterpret survey uncertainty or 3 cm railing sample
   tolerance as permission for penetration. Evidence confidence is diagnostic and distinct from the intersection predicate.
5. Keep existing coarse warnings as diagnostics. Do not hard-block from `RAILING_IN_WALL` or plan obstruction alone. An absent
   captured aperture leaves a closed modeled wall: report confirmed *model* conflict plus missing-evidence note if relevant,
   rather than claiming knowledge of an unscanned physical doorway. Missing/unparseable required geometry is unresolved.
6. Read full geometry regardless of viewport stage/clip, wall visibility, active level or hidden rail display. Deterministic,
   bounded work: broad-phase prune, cache canonical static room solids per immutable version, cap returned records rather than
   silently skipping candidate pairs. Set a synthetic fixture budget test; no wall-clock-only proof of completeness.

## D2 — Editor contract

Own focused changes/tests in `stairEditor.ts`, web `StairEditorPanel.tsx`, mobile `capture/StairEditor.tsx`, localized messages,
and clients' error mapping after coordinating file ownership. Use the same D1 function for draft validation. A confirmed model
intersection shows offending wall/column/room and disables Save. A required unresolved geometry result disables this operation
with `Geometri doğrulanamadı; duvarları ve merdiveni kontrol edin.`; it must not silently pass. Existing rows remain readable and
editable toward resolution. A failed save does not discard the draft. Fit may reject D1-conflicting candidates after D1 lands;
pose-only E22e before that remains honestly scoped to containment/existing overlap.

## D3 — Transactional server contract, only after review

Own `apps/api/src/homes/homes.service.ts`, focused service tests, `apps/api/test/homes.e2e.ts` and needed rules helper/tests. No
Prisma migration, native payload expansion or generated API-client changes unless a concrete wire-contract change requires it.

- STAIR POST/PATCH validates the complete candidate inside the existing ownership/home lock transaction after resolving stored
  endpoint spaces and current room geometry, before commit. Reject 409 `STAIR_GEOMETRY_CONFLICT` with bounded stable identifiers;
  reject 422 `STAIR_GEOMETRY_UNRESOLVED` when required canonical geometry cannot be evaluated. Exclude self correctly. Do not trust
  client conflict flags, display clipping, or cached client openings. Existing stale-base and owner isolation guards remain.
- A save of an existing invalid stair must resolve its confirmed model conflicts, even when params are unchanged. Existing invalid
  rows remain GET-readable; no silent repair/deletion. Unrelated home name/metadata edits are not blocked.
- Placement batch: form the complete candidate placement plus rebased lower-stair origins atomically. Check affected stairs,
  including a moved UPPER landing room, neighboring wall or column, not only rewritten LOWER-space stair ids. Affected set is
  endpoint changes plus stair solids whose pre/post bounds intersect a changed obstacle's pre/post swept bounds. A simple initial
  implementation may evaluate all stairs and filter by this explicit dependency rule; unrelated legacy invalid stairs must not
  freeze a distant placement. Check the final batch, not intermediate row order. Failure rolls back all room and stair writes.
- For room structure/opening edits or single-space elevation/level updates, enumerate existing mutation paths before dispatch.
  If those paths can introduce the same intersections, add a separate small follow-up to enforce D1 under compatible lock order.
  Do not claim those save paths protected until tested. Avoid a home-lock/room-lock inversion in `rooms.service.ts`.
- Old clients cannot bypass a server conflict guard. Malformed geometry fails closed for an affected operation, with a useful
  code; no owner geometry/raw scans/tokens in logs or error payload. Existing legacy unreadable stairs remain read-only rather
  than overwritten. No paid calls or native capture required.

## Acceptance and tests

## D4 — Complete the remaining geometry mutation gates

This is a tracked required follow-up, not implicit coverage from D3. Own service/rules/tests in homes, rooms and capture, with
independent API/concurrency review before edits. Enumerated live paths to audit and guard with D1:

| Path | Geometry dependency to validate atomically |
|---|---|
| `HomesService.updateLevel` | Every stair whose endpoint or intersecting obstacle belongs to the changed elevation band. Name-only edit excluded. |
| `HomesService.updateSpace` | Changed level, X/Z/rotation/elevation/placed status and affected neighboring obstacles, not only endpoint stairs. Kind/name-only edit follows existing eligibility rules. |
| `HomesService.moveSpace` | Source and destination homes after movement; retain deterministic existing two-home lock order. |
| `RoomsService.update` | Polygon, height, structures, structure openings and outer openings changes in a room with home placement; compare complete candidate room under compatible room/home lock order. Non-geometric fields excluded. |
| `HomeCaptureService` room creation/layout/seeding | New/replaced placed geometry and seeded connection candidates; capture retries/idempotency must remain safe. Never erase captured geometry to force acceptance. |

Use the D3 affected-set/final-state rules, stable errors and full rollback. Tests must include a neighboring wall/column moved
through a stair via each applicable path, not just direct stair PATCH. Unresolved required geometry fails that affected operation
truthfully. Record unsupported mutation paths explicitly and do not call E22d fully delivered while an unguarded geometry save
can introduce the same conflict. Existing room mutation lock ordering is a real dependency; no new cross-service lock inversion.

## Acceptance and tests (D1–D4)

Geometry-backed tests, with actual occupied solids: wall contact vs >epsilon penetration; column through tread; thin column
between sample positions; column in U void (clear); column below a high flight (clear); upper landing into wall; door aperture
passes while lintel/sill collision fails; stacked apertures retain solid strip; rotated space; raised floor/column actual Y;
radial/winder cases; invalid/missing required data unresolved. Hiding/cutting walls must leave results identical. Translation and
rotation invariance; duplicate shared walls do not erase a supported opening. Assert witnesses lie in the actual common volume.

API tests: valid POST/PATCH; conflict and unresolved codes; stale base/foreign home; existing invalid GET; invalid no-change
stair PATCH; upper room move into stair; neighboring column room move into stair; full batch rollback incl rebases; moving away
resolves; distant unrelated invalid row does not block. Use only an inspected isolated RoomPlan test DB/environment; inspect
scripts and environment before any write. If DB unavailable, record tests not run and use a pure transaction-stub test as limited
evidence, never an E2E substitute.

Run focused engine/client/API tests and affected typechecks/lint. Independent reviews: geometry/code, API/concurrency and
security; web/mobile UX for actionable errors. Physical scan completeness/measurements remain LV/M9 dependencies.
