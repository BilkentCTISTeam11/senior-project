# LV-4 — Several raised areas, free polygons and rings (spec)

Status: rev 1, 2026-11-13. Shared-schema and editor work; independent of the LV-1 device run. Needs the owner's
decision 3b (limits, §3) and the sign-off of the editor readers (M9, Katalog v2) before implementation. Specs only
until the owner says otherwise. Part of `LV-00-plan.md` (row LV-4, correction 5).

## 1. Goal

A room's floor can hold what a scan can measure and a person can draw: more than one raised area, an area of any
simple outline, and a ring around a sunken middle. LV-3 then stops answering "ölçüldü, henüz çizilemiyor" for these.

## 2. Current state (verified on main 59a93340)

- Schema: `RaisedAreaSchema` = `AreaBaseSchema {id, x, z, width, depth, elevation > 0, polygon?}` + `split?`.
- Engine `raisedAreas.ts`: at most **one** area (`TOO_MANY_RAISED_AREAS`); a rectangle, or a `split` whose polygon
  the server derives (`areaOutline`, `raisedOutline`); a free `polygon` is refused (`RAISED_POLYGON_UNSUPPORTED`);
  range 0.02–1.00 m; headroom ≥ 1.8 m; `floorElevationAt`, `overlapsRaisedArea`, `footprintTouchesBothLevels`,
  `openingsBelowRaisedFloor.ts`.
- Ceiling areas already accept a free polygon (LV-5c) and have polygon-aware validation and plan outlines; they are
  also limited to one.
- Readers of `raisedAreas` outside the validator: `extrude.ts`, `elevation.ts`, `floorProfile.ts` (LV-FP, skirting),
  `stairwell.ts`, `roomStairwell.ts`, `homePlan.ts`, `homeDollhouse.ts`, `structures.ts`, `ceilingFit.ts`,
  `ceilingCheck.ts`, `ceilingHoles.ts`, `captureChecks.ts`, `layout/candidates.ts` and `runs/layout.ts` (AI layout),
  web `FloorPlanView`, `DimensionsTab`, `raisedSideDraft`, `PlacedItemMesh`, `RoomConfiguratorPage`; API
  `rooms.service.ts` (re-anchoring, stale-client guards), `homes.service.ts`, `sharing.views.ts`.
- M8-00 item 6: the lowest level is the base; everything else is raised. Elevations stay positive.

## 3. Decision 3b, proposed limits (owner and editor owners)

| Limit | Proposal | Why |
|---|---|---|
| Raised areas per room | **4** | covers a platform, a second platform, a stage step and a hearth; keeps lists short on a phone |
| Vertices per outline | 64 (the schema's cap today) | scans simplify to far fewer |
| Holes per area | **1** | the sunken middle; more is a different drawing problem |
| Minimum area | 0.25 m² | below it a scan reading is furniture |
| Minimum edge | 5 cm | keeps risers drawable |
| Overlap | none; areas may share an edge | a shared edge between different heights gets a riser of the difference |
| Nesting | not allowed (a higher area inside a lower one is two areas sharing edges, the outer one a ring) | one elevation per point, no stacking order |

## 4. Schema (additive, no `schemaVersion` bump)

- `RaisedAreaSchema` gains `hole?: Vec2[]` (3–32 vertices, clockwise from above, strictly inside `polygon`).
- A free `polygon` is accepted on raised areas (`RAISED_POLYGON_UNSUPPORTED` retired). Exactly one of: rectangle
  fields alone, `split`, `polygon` (+ optional `hole`). `x, z, width, depth` stay the bounding rectangle, so a reader
  that ignores `polygon` still finds the area roughly where it is.
- `raisedAreas` max length 1 → 4.
- Ceiling areas keep one hole-less polygon; their count is LV-5b's.

## 5. Engine

1. **One outline helper.** `raisedOutline(area)` returns `{outer, hole?}` (today a bare polygon). Every reader goes
   through it or through `floorElevationAt`; the list of §2 is walked file by file, each with a test. A reader that
   only needs "is this point raised, and by how much" uses `floorElevationAt` and needs no change beyond N areas.
2. **Validation** (`validateRaisedAreas`): each outline simple, counter-clockwise, inside the room (1 cm
   tolerance), area and edge minimums; the hole inside the outer by ≥ 5 cm; areas pairwise non-overlapping (shared
   edges and points allowed, tolerance 1 cm); elevation range and headroom per area; the base must remain: the
   union of the areas may not cover the whole room (`RAISED_NO_BASE`). Codes are new and named; existing ones keep
   their meaning.
3. **`floorElevationAt(x, z)`**: the elevation of the area whose outline (minus hole) contains the point, else 0. On
   a shared edge the higher side wins (as on today's single edge).
4. **Extrude**: top faces triangulated with the hole (the triangulator already used for room floors with
   structures); risers along every outline edge not on a wall: down to the base, or to the neighbour's elevation on
   a shared edge (the riser spans the difference and faces the lower side); hole edges get risers facing inward.
   UVs and materials as today's riser.
5. **Placement**: `footprintTouchesBothLevels` generalised to "the footprint's corners and edge samples do not all
   share one elevation"; items on an area stand at its elevation.
6. **Openings**: `openingsBelowRaisedFloor` per area (a door on a wall segment in front of a raised area).
7. **LV-FP** (`floorProfile.ts`): wall spans read each area's contact with the wall, so skirting steps at every area
   end. Katalog v2 reviews this hunk.
8. **Stairs and home views** (`stairwell.ts`, `roomStairwell.ts`, `homePlan.ts`, `homeDollhouse.ts`): the RoomPlan
   window reviews these hunks; behaviour for rooms with zero or one rectangle or split area is byte-identical
   (regression tests exist: `raisedSideRegression.test.ts`).
9. **AI layout** (`layout/candidates.ts`, `runs/layout.ts`): candidates on mixed elevations are refused as today,
   through the generalised helper.

## 6. API

- DTO descriptions and item schemas updated ("up to four raised areas"); validation stays Zod + engine in the
  service.
- `buildDocument` / `shiftIntoNewFrame`: polygons and holes shift with the frame, as ceiling polygons already do.
- Stale-client guards: an older web client that knows one rectangle would drop the others on save. Rule: a PATCH
  whose `raisedAreas` omit a stored area with a free polygon or a hole, from a client that did not send the
  capability marker of this change, keeps that area (same pattern as `keepStoredAreaSteps`; the implementer writes
  the exact detection after reading those guards). Geometry comparisons at centimetre precision (LV-3s rule 4).
- LV-3s `origin` per area is untouched by this change.
- Share and home projections carry the new fields where they carry areas today.

## 7. Editors (web, and the phone through the WebView)

- **Ölçüler → Yükseltilmiş zemin** becomes a list (up to four rows: name by size "Alan 1 · 30 cm", height stepper,
  delete). **Alan ekle** offers what exists today: **Dikdörtgen**, **Yükseltilmiş taraf** (split).
- A scanned free polygon or ring is shown in the plan with its true outline; its row allows height and delete. Its
  outline is **not editable** in this step ("Taramadan gelen şekil. Değiştirmek için silip dikdörtgen ya da
  yükseltilmiş taraf ekleyin."). Free-polygon drawing is a later item.
- A split area together with other areas: the split is cut from the room outline as today; overlap with another
  area is a validation error shown on the row.
- `FloorPlanView`, the 3D shell and the phone's room plan draw every area with its riser lines; a ring shows its
  sunken middle at base colour.
- Rooms with zero or one rectangle or split area look and save exactly as today.

## 8. Capture (extends LV-3 §3)

- Shape order gains **free polygon** (the region's simplified outline, ≤ 64 vertices, IoU with the measured region
  ≥ 0.9†) and **ring** (outline + one hole) after split and rectangle.
- Up to four candidates per room, each with its own Doğru / Düzelt / Kaldır; Düzelt on a polygon candidate edits
  the height only.
- A sunken middle: LV-2 rebases to the lowest level, so the candidate is the ring at the rim's height.

## 9. Tests

- **Engine**: validation (overlap, shared edge, nesting refused, no base, hole rules, limits); `floorElevationAt`
  on N areas, on shared edges, in a hole; extrude vertex counts and riser heights for two adjacent platforms and a
  ring; placement across a shared edge; openings; LV-FP spans with two areas on one wall; regression: one rectangle
  and one split render identical buffers to today's.
- **API**: PATCH round trips, frame shift, limits, stale-client guard, share projection.
- **Web**: list editing, read-only scanned shapes, plan and 3D snapshots, phone WebView smoke.
- **Mobile**: candidates of §8 on synthetic blocks.
- No real scan in the repo.

## 10. Sign-off needed

Owner (limits of §3); RoomPlan window (stairs and home hunks); Katalog v2 (LV-FP, skirting); M9 (readers of
`raisedAreas`). API and web deploy together; an older API refuses N > 1 and free polygons with today's codes, so the
app sends them only after the API is live.

## 11. Out of scope

Free-polygon drawing by hand; more than one hole; nested platforms; ramps as geometry; floor finish zones
(`floorFinishes`, unassigned in LV-00).
