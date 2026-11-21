# P3-E22g — Preserve captured aperture elevation through the complete pipeline

Status: proposed bounded end-to-end contract, 2026-11-11; independent architecture/schema/API review required before edits.
Baseline `9837b217`. Supports E22 feedback 2/6; depends on E22c exact evidence resolution. No automatic legacy-data rewrite.

## Evidence and decision

Native `RoomCaptureSerializer.swift` retains aperture transforms/dimensions. Both `normalizeCapture.ts` and `interiorWalls.ts`
force the bottom of non-window openings to zero. Downstream X-only overlap handling and cursor-based extrusion cannot reliably
represent vertically stacked openings with the same horizontal span. Preserving only one normalizer field would therefore
create rejected payloads or incorrect geometry. Implement vertical rectangles throughout the bounded aperture path together.

Alternative: view-only neighbor transfer (E22c) is independently useful where the neighbor has correct data, but cannot recover
a hall aperture's lost vertical measurement. Use E22c immediately, and this separate complete pipeline change for new captured
evidence. No claim that RoomPlan guarantees every doorway or accurate stair risers.

## Ownership / implementation slices

G1 owns `packages/scene-schema/src/index.ts` opening validation helpers/tests, `packages/scene-engine/src/extrude.ts` and focused
extrusion tests, and any exact rectangle decomposition helper shared with E22c. G2 owns mobile capture
`normalizeCapture.ts`, `interiorWalls.ts`, related tests, `StyleSheets.tsx` door-resize path and focused tests. Verify exact paths
with `rg --files` before editing; there are multiple StyleSheets components. G3 owns API room/capture DTO/rules/services/tests,
and generated API client only if the wire constraints change. Coordinate G1 with E22c `sharedWalls*` ownership and G2 with fit
panel work. No renderer changes except consuming the shared correct extrusion result.

1. Captured aperture bottom is transformed into the hosting room/structure floor frame from the native observed center and
   dimensions. Preserve its measured height and sill/base together; keep below-floor/above-ceiling diagnostics. Only snap
   within a named near-zero noise tolerance (proposed 1 cm) to zero; no arbitrary upstairs landing guess or 2.10 m default for
   captured data. Manual new ordinary doors keep their current zero defaults. WINDOWS retain existing sill semantics.
2. Audit outer doors/openings AND `structureOpenings`. Room-local `floorY`, source wall transform, room placement elevation and
   level elevation must each be applied exactly once. Synthetic rotated/elevated native input must produce the expected local
   rectangle before home placement. Keep source capture evidence/confidence as already supported; no new unproven precision.
3. Opening overlap and merging operates on the actual horizontal AND vertical rectangles. Same-X doors on two floors do not
   overlap. Do not union same-type rectangles into a larger bounding rectangle that erases the intervening wall. Handle partial
   X/Y overlap explicitly: exact union/decomposition, duplicate reconciliation, or actionable rejection; never silent enlargement.
4. API `rooms.service.ts` and capture rules must use the same 2D overlap predicate. Validate finite nonnegative bottom, positive
   height/width and actual host bounds. Audit DTO `Max(3)` sill limits: a measured opening higher in a tall hall is accepted only
   if room-height-bound validation permits it; otherwise return an explicit unsupported/invalid diagnostic, never clamp it to
   zero or 3 m. Schema/DTO/client constraints must agree; backward-compatible optional fields retain defaults.
5. Extrusion subtracts the exact union of vertical aperture rectangles from wall/internal-host cells. A one-pass horizontal
   cursor that suppresses the second same-X aperture is not sufficient. Preserve solid islands between stacked apertures,
   reveals/sills/lintels, full outer/inner faces and wall-cap cross-sections. Use common 2D cell decomposition; no mesh-boolean
   package. E22c display transfers and E22d canonical wall solids consume the same geometric aperture semantics.
6. Door resize/edit round-trips preserve an existing nonzero bottom unless the user changes it; inspect `StyleSheets` and all
   editor opening-input mappers rather than changing the normalizer alone. Horizontal room resize/reprojection preserves Y.
   Old-client omission semantics must not reset a stored elevated bottom to zero; audit whether current full opening arrays
   allow safe preserve-by-id and specify it before changing API behavior. Existing manual zero defaults stay zero.
7. Legacy zero-base apertures cannot be reconstructed from a flattened persisted rectangle. Leave them unchanged. If retained
   original capture input is explicitly available, a later owner-reviewed reprocessing flow may propose exact corrections;
   no automatic raw-scan crawl, production rewrite, destructive migration or native capture session change in this work.

## Verification and gates

Synthetic pipeline fixtures: native door centered upstairs in a tall hall; ordinary ground door with noise around zero;
negative/over-ceiling base; internal host; same-X two-storey openings with solid strip; overlapping duplicate observations;
rotated room and nonzero space elevation. Assert exact normalized values, DTO/API acceptance/rejection, saved round-trip,
resize preservation, and actual wall triangle areas/visible solid bands. Include old-client omission behavior and translated
home-frame geometry. No source-text snapshots.

G1–G3 ship together only after capture/schema/API/extrusion/client focused tests and typechecks pass. Run isolated room/capture
API E2E only after inspecting scripts/environment; record unavailable DB checks as not run. A new-device scan of an elevated
opening and an ordinary door is owner validation after the full pipeline is available. Until then, label this path unverified on
device. LV-6 measured stair evidence, LV-7 floor-level evidence and M9 opening detection/reclassification remain separate work;
this path preserves available input and cannot create evidence those systems did not capture.

Independent reviews: schema/geometry/code, API/security, mobile capture/editor. No migration expected because sill/base fields
already exist; if inspection reveals a required wire-shape change, stop that slice for explicit contract review.

## Approved architecture amendments (2026-11-11)

Use a new 2D aperture overlap predicate; preserve the existing horizontal `WallSpan` predicate for placement. Reject partial overlapping aperture rectangles with an actionable validation error instead of replacing them with their bounding envelope. Existing IDs omitted by older clients retain the stored sill; new omitted sills default to zero. Captured source trace remains intact without raw media. E22c retains conservative duplicate common-span reconciliation; unions contain only accepted cells.

## Capture overlap decision (2026-11-11)

Same-type overlapping observations must preserve their exact accepted union as rectangle cells, retaining stable source indices in local review metadata. Conflicting types or manual precedence retain the complete candidate rectangle for an explicit review diagnostic and manual correction. Neither a bounding envelope nor an unreviewed drop satisfies this policy. Capture metadata is local only and contains no media or paths; any persisted wire change requires a separate review.

## Nonrepresentable overlap review (2026-11-11)

When exact union cells would violate the 0.30 m DTO minimum, retain both complete source rectangles in local review and block save with a clear conflict until the owner corrects or excludes one. Do not reduce the DTO minimum or discard a candidate. Different types and manual precedence also require explicit review. Same-height same-type rectangular unions remain valid.
