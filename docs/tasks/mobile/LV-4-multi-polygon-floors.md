# LV-4 — Several raised areas, free polygons and rings (spec)

Status: rev 2, 2026-11-13 (building-architect review applied, §12). Shared-schema and editor work; independent of the LV-1 device run. Decision 3b (limits, §3) was taken by the
owner on 2026-11-13. Needs the sign-off of the editor readers (M9, Katalog v2) before implementation. Specs only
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
- Further readers found in review: `compositions.ts`, `validation.ts`, `stairFromScan.ts`, web `WalkthroughRig.tsx`,
  `buildPlacedItem.ts`, `editor.store.ts`, `FloorPlanCanvas.tsx`; mobile `capture/levels.ts`, `flow.ts`,
  `placementLayout.ts`.
- M8-00 item 6: the lowest level is the base; everything else is raised. Elevations stay positive.

## 3. Decision 3b: limits (owner, 2026-11-13)

Owner: "sınırları baya bi arttır. Birisi özel bir tavan tasarımı ya da yerde bir tasarım yapmak isterse bunu
sınırdan dolayı yapamaz." So the limits are **safety caps** against runaway documents, not design rules. A person
drawing a floor design should never meet them.

| Limit | Value | Why it exists at all |
|---|---|---|
| Raised areas per room | **32** | bounds validation (pairwise overlap is quadratic) and the editor list |
| Vertices per outline | 64 (the schema's cap today) | scans simplify to far fewer; hand drawing rarely passes 20 |
| Holes per area | **8**, each 3–32 vertices | sunken middles, planters, pits |
| Vertices per room, all raised outlines and holes | **1024** | document size and extrude cost on a phone |
| Minimum area | 0.05 m² for a drawn area; 0.25 m²† for a **scan candidate** only | a drawn 20 × 25 cm plinth is legitimate; a scan reading that small is furniture |
| Minimum edge | 2 cm | keeps risers drawable |
| Overlap | none; areas may share an edge | a shared edge between different heights gets a riser of the difference |
| Nesting | a higher area inside a lower one is drawn as the lower area with a hole plus the higher area in it | one elevation per point, no stacking order |

The scan side keeps its own, smaller numbers (LV-3: candidates per room, minimum region size); they limit what is
**proposed**, never what can be drawn. The editor list (§7) must stay usable at 32 rows: it scrolls, and each row
highlights its area in the plan.

## 3b. Several steps (added after the M9 review, 2026-11-14)

The owner needs as many steps as he likes. A `split` covers all of the room on one side of a line, so two parallel
steps nest and LV-4's no-overlap rule refuses them. This spec therefore also defines the **band step** (see
`LV-8-surface-design-plan.md` §3): a raised area derived from **two lines** and the room outline (a `bandSplit {first, second}` carrying two `AreaSplit` lines, server-derived polygon like `split`; fixed in `LV-8a-many-zones-editors.md` §3), or an ordered list of splits clipped by the
areas above them. Guaranteed and tested: two parallel steps (three levels), a step plus a platform, two diagonal
steps that do not cross; crossing lines are refused with a named code. A step's height is relative to the level it
starts from; the list shows absolute levels. The exact representation is fixed in the 8a spec.

## 4. Schema (additive, no `schemaVersion` bump)

- `RaisedAreaSchema` gains `holes?: Vec2[][]` (at most 8; each 3–32 vertices, clockwise from above, strictly inside
  `polygon`, not touching each other).
- A free `polygon` is accepted on raised areas (`RAISED_POLYGON_UNSUPPORTED` retired). Exactly one of: rectangle
  fields alone, `split`, `polygon` (+ optional `holes`). `x, z, width, depth` stay the bounding rectangle, so a reader
  that ignores `polygon` still finds the area roughly where it is.
- `raisedAreas` max length 1 → 32, with the per-room vertex cap of §3.
- Ceiling areas get their count, holes and overlap rule in LV-5b.

## 5. Engine

1. **Outline helpers.** `raisedOutline(area)` keeps returning `Vec2[]` (the outer outline; `extrude.ts`,
   `floorProfile.ts` and `stairFromScan.ts` depend on that) and a new `raisedHoles(area)` returns the holes.
   **Hazard to remove first:** the private `raisedPolygon` returns a polygon only when `polygon && split`, so a free
   polygon or a ring would silently fall back to its bounding rectangle in `overlapsRaisedArea`,
   `floorElevationAt` and `footprintTouchesBothLevels`. Every one of those reads the true outline and the holes
   after this change, with a test per function. The readers of §2 are walked file by file.
2. **Ceiling against floor**: `outlineOverlapsRectangle` (`ceilingAreas.ts`) falls back to the bounding rectangle
   for non-split polygons, which would raise false `CEILING_FLOOR_HEADROOM_CONFLICT` on L-shaped and ring
   platforms, and the frame is never checked against a raised area. Headroom over each raised area is read from
   the local ceiling surface (`minCeilingOverFootprint` on the area's true outline). Headroom 1.8 m is an app rule,
   not a building rule; the message says so.
2b. **Validation** (`validateRaisedAreas`): each outline simple, counter-clockwise, inside the room (1 cm
   tolerance), area and edge minimums; each hole inside the outer by ≥ 2 cm and clear of the other holes; areas pairwise non-overlapping (shared
   edges and points allowed, tolerance 1 cm); elevation range and headroom per area; the base must remain: the
   union of the areas may not cover the whole room (`RAISED_NO_BASE`). Codes are new and named; existing ones keep
   their meaning.
3. **`floorElevationAt(x, z)`**: the **maximum** elevation over the areas whose outline (minus holes) contains the
   point, else 0 (today it returns the first match). On a shared edge the higher side wins.
4. **Extrude**: there is **no hole path today** (`triangulate` in `extrude.ts` is a plain ear-clipper and the floor
   is `planeMesh(poly)`). The work is named: top faces with holes by a bridge cut of each hole into the outer
   outline before ear-clipping (used for triangulation only, never stored), or by splitting the ring into
   quads; the implementer picks one and tests rings with 1 and 8 holes. Risers: `raisedRiserSegments` draws every
   non-wall edge from 0 to `elevation` and `stepEdges` hard-codes `yLow: 0` (`floorProfile.ts`); both change so
   that a shared edge gets **one** riser from the neighbour's elevation to this one, facing the lower side, and the
   LV-FP invariant "`stepEdges` equals the emitted risers" stays tested. Hole edges get risers facing inward. UVs
   and materials as today's riser.
   - Neighbours sharing an edge must differ by at least 2 cm in height (else `RAISED_NEIGHBOUR_SAME_HEIGHT`: draw
     them as one area), and vertices within the 1 cm tolerance of a neighbour's vertex or edge are snapped onto it
     on the server, so no cracks or slivers appear.
5. **Placement**: `footprintTouchesBothLevels` keeps its exact polygon test (no sampling: a table over a pit with
   its corners on the rim must be caught), generalised to every area outline and every hole boundary; items on an
   area stand at its elevation.
6. **Openings**: `openingsBelowRaisedFloor` per area (a door on a wall segment in front of a raised area).
7. **LV-FP** (`floorProfile.ts`): wall spans read each area's contact with the wall, so skirting steps at every area
   end. Katalog v2 reviews this hunk.
8. **Stairs and home views** (`stairwell.ts`, `roomStairwell.ts`, `homePlan.ts`, `homeDollhouse.ts`): the RoomPlan
   window reviews these hunks. `homeDollhouse.ts` and the overview components are being rewritten on
   `fix/p3-owner-walls-e31` (2026-11-13): this part is not built until that branch is on main; behaviour for rooms with zero or one rectangle or split area is byte-identical
   (regression tests exist: `raisedSideRegression.test.ts`).
9. **AI layout** (`layout/candidates.ts`, `runs/layout.ts`): candidates on mixed elevations are refused as today,
   through the generalised helper.

## 6. API

- DTO descriptions and item schemas updated ("up to 32 raised areas"); validation stays Zod + engine in the
  service.
- `buildDocument` / `shiftIntoNewFrame`: polygons and holes shift with the frame, as ceiling polygons already do.
- Stale-client guards. Today `keepStoredAreaSteps` matches by id and rectangle and only restores a `split`;
  omission of an area means delete. Two new cases:
  - an older client re-sends a stored free polygon or ring as its **bounding rectangle** (it knows nothing else),
    which would fill the ring: when the id matches and the rectangle equals the stored bounding rectangle at
    centimetre precision, the stored `polygon` and `holes` are kept;
  - an older client holds one area and would delete the others.
  The marker is a DTO field, not left to the implementer, and it is **one marker shared with LV-5b**: the room update
  DTO gains `shapes?: number` (optional integer 2–9; clients built on this change send it; one marker shared with LV-5b, rules in `LV-8a-many-zones-editors.md` §9); native phone readers that look
  only at the first ceiling area (`HomeRoomOpenings.tsx` reads `ceilingAreas[0]` and clears the list on "Bu bir
  dolap") are fixed in 8a before any room holds more than one area. Without it the server applies both rules above and keeps every
  stored area the payload does not mention beyond the first; with it the payload is taken as the full list.
- Hole winding: either winding is accepted and normalised on the server.
- LV-3s `origin` per area is untouched by this change.
- Share and home projections carry the new fields where they carry areas today.

## 7. Editors (web, and the phone through the WebView)

- Today a save writes `raisedAreas: raised ? [raised] : []` (`DimensionsTab.tsx`). The list editor below ships
  **before** any capture proposes more than one raised area, a free polygon or a ring (LV-3 keeps answering
  "henüz çizilemiyor" until then).
- **Ölçüler → Yükseltilmiş zemin** becomes a scrolling list (up to 32 rows; tapping a row highlights its area in the plan: name by size "Alan 1 · 30 cm", height stepper,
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
  ≥ 0.9†) and **ring** (outline + holes) after split and rectangle.
- Up to four **candidates** per room (a proposal limit, not a drawing limit), each with its own Doğru / Düzelt / Kaldır; Düzelt on a polygon candidate edits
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

Owner (limits of §3: decided 2026-11-13); RoomPlan window (stairs and home hunks); Katalog v2 (LV-FP, skirting); M9 (readers of
`raisedAreas`). API and web deploy together; an older API refuses N > 1 and free polygons with today's codes, so the
app sends them only after the API is live.

## 11. Out of scope

Free-polygon drawing by hand (the limits already allow it; the drawing tool is its own item and, given the owner's
words, the next one after this); platforms stacked on platforms beyond the hole rule; ramps as geometry; floor finish zones
(`floorFinishes`, unassigned in LV-00).

## 12. Review record (rev 1 → rev 2, building architect)

1. Editors save one raised area → the list editor ships before capture proposes more (§7).
2. "The triangulator already handles holes" was false → the hole work is named (§5.4).
3. Free polygons would fall back to bounding rectangles in three helpers; `raisedOutline` keeps its return type,
   `raisedHoles` is added; `floorElevationAt` returns the maximum (§5.1, §5.3).
4. Shared-edge risers and `stepEdges`, minimum 2 cm difference, vertex snapping (§5.4).
5. Straddle test stays exact (§5.5). 6. Ceiling-against-floor headroom on true outlines, frame included (§5.2).
7. Stale-client guard for the real case (ring re-sent as a rectangle) and a defined marker (§6).
8. Reader list completed (§2). Limits were raised by the owner after the review started (§3).
