# P3-E22c — Wall openings come from existing geometry evidence

Status: reviewed architecture contract, 2026-11-11; baseline `9837b217`. Covers feedback 2 (arbitrary wall aperture), 6 and 10.
Independent architectural advice: E22 advisor. No persistence change in this part; elevated capture support is E22g.

## Decision and observed paths

Delete `sharedWalls.inferStairHalls` and the rule deriving a wall opening from stair `topEdge`, width plus 0.60 m, upper floor
plus 2.10 m, and a presumed lintel. The presence of an upper room or absence of its wall is not opening evidence. Keep stair
floor-well derivation (`stairwellOpening`) as modeled design geometry, explicitly distinguished from scanned wall apertures.

Alternative: constrain the current guessed opening to the stair width. This still invents its size and position; rejected.
Use existing room/adjacent-room opening rectangles, transformed through current placement, and keep unknown areas visibly unknown.
This can yield a closed modeled wall where the old guess made a passage; that is intentional until actual evidence is available.

## Ownership and parts

C1 (small removal): `packages/scene-engine/src/sharedWalls.ts`, `sharedWalls.test.ts`, `sharedWallsView.ts`,
`sharedWallsView.test.ts`; update obsolete inferred-output comments/tests. Retain an empty deprecated `inferred` array only if
needed to avoid a simultaneous breaking interface change; it MUST always be empty, and no consumer adds a substitute guess.
Do not remove independent floor-well geometry or unrelated shared-body matching. Do not edit renderer-owned HomeOverview or
HomeDollhouse files without coordination; notify their owner of changed comments/types.

C2 (exact transfer): the same engine files plus a focused new helper/test if needed, `homeDollhouse.test.ts`,
`apps/web/src/rooms/{HomePlanSvg,overviewHome}.tsx/ts` as applicable and focused tests. `HomePlanSvg.tsx` is the real file;
`overviewHome.ts` is the real cache file. Plan copy goes in web locale files. No API/native/schema writes.

1. Existing facing parallel shared-wall matching remains the gate for adjacent-room aperture transfer, including lower-owned
   tall hall versus upper-room walls where their actual Y ranges overlap. Recompute from current `space` placement and room
   version. A nearby unrelated door/window, stair arrival point, or room interior never cuts a wall.
2. Aperture data carries source room/opening id, source opening type/kind, source wall/structure id and exact projected span.
   These are transient engine metadata. Map room-local endpoints to home XZ, project onto the matched hall wall axis, and map
   bottom/top via `level.elevation + space.elevation + sillHeight`. Clip to the actual shared host interval and Y extent; never
   center on the stair or enlarge width/height. A window remains a window aperture; never label it a walkable stair exit.
3. Fix `mergeOpenings`: its X-only matching and Y bounding union can join two vertically disjoint apertures into an unobserved
   tall void. Only reconcile duplicate observations when horizontal AND vertical rectangles overlap. Exact aperture union may
   be decomposed into nonoverlapping rectangles/cells; no bounding envelope may erase the solid strip between stacked openings.
   Keep the existing duplicate-observation X reconciliation policy where it does not invent Y area; document any changed policy.
4. `sharedRoomOpenings`, body meshes, wall caps and plan gaps all consume the same resolved aperture cells. Ensure the current
   extrusion can represent stacked cells correctly. If it cannot, do not paper over that limitation in the view helper: move
   the necessary bounded stacked-rectangle extrusion fix forward from E22g and review that shared-file dependency explicitly.
5. View geometry and canonical conflict geometry must agree about which apertures are supported by evidence. E22d consumes
   pure evidence resolution, not colors, low-wall clipping or a cached React view result. Expose a dependency-safe helper.
6. Missing hall apertures show a localized note explaining that scan opening evidence is missing. Evidence from an adjacent
   matched wall may fill that exact aperture for display; it never changes the saved hall room document. Legacy zero-sill data
   cannot be reconstructed merely by moving an opening upstairs; raw-evidence recapture/review is E22g/LV/M9 work.

## C3 — Plan interpretation, a small copy/legend change

`HomePlanSvg` currently draws the incoming/down footprint dashed and the floor stairwell as a separate solid polygon; these
are different symbols. Add a concise legend/help adjacent to the plan, reachable by keyboard and readable at phone width:

- TR `Kesik çizgi: alt kattaki merdivenin izdüşümü.`
- TR `Döşeme boşluğu: merdiven modelinden türetilen açıklık; taranmış bir duvar açıklığı değildir.`
- EN equivalent. Make the upper landing/top edge legible without suggesting the dashed footprint itself is the measured floor
  hole. Do not add another inferred-aperture dashed symbol after C1. No new drawing measurements or standards claims.

## Acceptance and verification

- C1 regression: moving/rotating/resizing a stair cannot create or resize any wall aperture; no opening evidence yields no new
  aperture. Existing own/shared openings remain; modeled floor-well remains unchanged.
- C2 real geometric fixtures: lower tall hall next to upper corridor with a 0.83 m by 1.94 m aperture at a nonzero absolute Y;
  rotated/reversed walls; partial host overlap; window; nearby non-facing wall; no opening; same-X vertically disjoint openings;
  overlapping duplicate scans; placement change invalidates old mapping. Numeric values are synthetic test data, never owner
  dimensions. Assert exact removed wall area and retained solid between stacked apertures in actual mesh triangles.
- C3 component test checks visible localized legend, incoming/outgoing roles and separate floor-well geometry; no source-string
  tests. Verify plan and overview/classic consume identical aperture resolution under the same placement.
- Run focused engine shared-wall/view/dollhouse/home-shell tests, plan tests, engine/web typechecks and changed-file lint.
- Synthetic browser screenshots and actual owner/device checks are separate evidence entries; unavailable checks stay pending.

No migration or automatic rewrite. Code/geometry and web/editor review required; coordinate the shared helper contract with
E22d and E22g before implementation. E22c does not guarantee a RoomPlan scan captured every physical opening.

## Edge-touch rule (2026-11-11, reviewer's proposal as default; owner may change)

Scanned openings of DIFFERENT types that overlap by under 5 cm in width AND under 25 % of the narrower opening are an edge touch: the
narrower one's edge is trimmed to the wider one's edge, counted as merged (`OPENINGS_MERGED`), its source indices are kept and
`meta.edgeTrimmed` (metres) records the diagnostic. Larger overlaps, manual marks and same-height same-type unions keep their rules
(blocking review issue / exact union). When a conflict names no scanned entry the home review lists every scanned opening of the room.

