# LV-8a — Many zones, multi-step semantics, list editors (spec)

Status: rev 1, 2026-11-14. Implementation spec for part 8a of `LV-8-surface-design-plan.md` (rev 2; §3, §4.2, §5, §6).
It carries the engine, API and editor halves of `LV-4-multi-polygon-floors.md` (§4–§7, §9) and `LV-5b-bulkhead-beam.md`
(LV-5b-s: §3, §6 and the editor), plus what LV-8 adds: bands, slope overlap, groups, one stale-client marker. Capture
parts (LV-4 §8, LV-5b-d, LV-3 candidates) are **not** in 8a. Specs only until the owner says otherwise.

Verification baseline: code read at `841109e5` (branch `docs/lv-specs`, main-based). `origin/main` is `f0fd0807`; every
engine, API and web file cited below is unchanged there, except `apps/mobile/src/capture/{flow,levels,structures}.ts`
and `PlacedItemMesh.tsx` (changed upstream, not at the cited `raisedAreas` lines): their line numbers are
"verified at 841109e5 only". Claims I could not check are marked **(unverified)** and collected in §13.

## 1. What 8a ships, and what it does not

| In 8a | Not in 8a (stays for) |
|---|---|
| Up to 32 raised and 64 ceiling areas, with the caps and validation of §5 | Drawing a free polygon, a ring or holes by hand; editing a polygon's vertices (**8b**) |
| `bandSplit` (two-line area) on raised **and** ceiling areas; the "Basamak ekle" operation (§3) | A platform standing on a step (nested higher area, needs holes): refused with a named code until **8b** |
| Free polygons and rings **stored** (scanned or imported): drawn, height-editable, deletable | Ceiling `holes` (refused, `CEILING_HOLES_UNSUPPORTED`, until **8d**; overlap already covers "panel inside border") |
| `groupId` + `preset` display fields, list rows per group, detach (§7) | A preset generator and the preset catalogue (**8d**; CV2-23 owns coffered/grid/slat) |
| List editors on web and in the phone WebView sheet (§8) | Visual drag editing and named-wall labels in the plan (**8b**) |
| One stale-client marker for both lists; phone native reader fix (§9) | `resolveFloorPlacement` (**8h**) |
| Re-anchoring of all new carriers (§10) | A slope that starts at a step's level ("step, then slope from there"): FULL starts at the main ceiling (**8d**) |

Rooms with 0 or 1 area (rectangle or split) and a ceiling frame must save, validate and render byte-for-byte as today (§12).

## 2. Verified current state (HEAD 841109e5) and hazards found

- Schema (`scene-schema/src/index.ts`): `AreaBaseSchema {id,x,z,width,depth,elevation,polygon?}` (l.217); `AreaSplitSchema`
  (l.232); `RaisedAreaSchema = base + split?` (l.247); `CeilingAreaSchema = base + split? + transition?` (l.265);
  `CeilingFrameSchema {width, elevation, transition?}` (l.278). No `holes`, `bandSplit`, `groupId`, `preset`, `origin`
  (LV-3s is spec-only). No array length limit in the schema; the limits live in validators.
- `raisedAreas.ts`: `TOO_MANY_RAISED_AREAS` at `length > 1`; `RAISED_POLYGON_UNSUPPORTED` for polygon without split;
  **`raisedPolygon()` returns a polygon only when `polygon && split`**, so a free polygon silently reads as its bounding
  rectangle in `floorElevationAt`, `overlapsRaisedArea`, `footprintTouchesBothLevels`; `floorElevationAt` returns the
  **first** match; **`footprintTouchesBothLevels` reads `raisedAreas[0]` only** (l.224).
- `floorProfile.ts`: `raisedRiserSegments` emits every non-wall edge from 0 to `elevation`; `stepEdges` hard-codes
  `yLow: 0`; `extrude.ts:754-760` draws tops and risers from them; `planeMesh` has no hole path (LV-4 §5.4).
- `ceilingAreas.ts`: `TOO_MANY_CEILING_AREAS` at `length > 1`; `outlineOverlapsRectangle` falls back to the bounding
  rectangle unless `rect.polygon && rect.split`; `ceilingElevationAt` has a legacy loop and, with any transition or
  member, reads `ceilingSurfaceFaces` (min over faces). `ceilingSurface.ts` already gives "lowest wins" per face plane
  and memoises faces per room object; `clipFacesToFootprint` triangulates faces (outline only, no holes).
- API `rooms.service.ts`: `update()` (l.303) runs `keepStoredAreaSteps` (split areas only, by id + bounding rectangle at
  cm precision, returns early when `split !== undefined` **or** `polygon !== undefined`), `keepStoredCeilingTransitions`,
  `keepStoredFrameTransition`; `buildDocument` (l.990) prechecks `ceilingAreas.length > 1`, `shiftArea` moves only
  x/z/polygon/split, `stripNullSplit` deletes `split` **and `polygon`** when `split === null`; the rename-only fast path
  tests `Object.keys(dto)`; `main.ts` has `whitelist` + **`forbidNonWhitelisted`**, so an API without the marker
  rejects any request carrying it.
- Web `DimensionsTab.tsx`: one `raisedDraft` and one `ceilingDropDraft` (l.452-458); saves write `raisedAreas: raised ?
  [raised] : []` and `ceilingAreas: dropped ? [dropped] : []` (l.363-365); **l.673 sends `split: r.split ?? null` for every
  raised area**; `parseRect` returns the stored object while its texts are untouched (`raisedSideDraft.ts:77`); no undo
  in the file (grep). `FloorPlanView.tsx:122-190` draws every area, no holes, no highlight hook.
- Phone: `HomeRoomOpenings.tsx` reads `ceilingAreas[0]` (l.406), sends `ceilingAreas: []` for "Bu bir dolap" (l.561) and
  filters nothing else; the phone room editor is a `react-native-webview` page (`app/editor/[designId].tsx`).

## 3. Decision 1a: multi-step floors = `bandSplit` (not ordered clipping)

**Chosen: `bandSplit`.** Ordered splits "clipped by the areas above" need a polygon difference the engine does not have
(only `clipConvex` and triangle overlap exist), would add a boolean-ops dependency (licence check), can return
multi-part or holed results, and make list order change geometry (breaks stale-client and AI readers). `bandSplit`
uses `deriveSplitRegion` (`ceilingSplit.ts`) twice and always returns one polygon.

```ts
// scene-schema, additive, no schemaVersion bump
export const AreaBandSchema = z.object({ first: AreaSplitSchema, second: AreaSplitSchema });
RaisedAreaSchema  = AreaBaseSchema.extend({ split?, bandSplit?: AreaBandSchema, holes?: Vec2[][] (≤8, 3–32 each), groupId?, preset? });
CeilingAreaSchema = AreaBaseSchema.extend({ split?, bandSplit?, transition?, groupId?, preset? });
```

- **Meaning.** The band is the connected piece **adjacent to the chord** of `first` (the maximal interior chord through the
  midpoint of a-b, as `deriveSplitRegion` defines it) that lies on `first.side`, further cut by `second` the same way. It is
  not "everything on `first.side`" in a non-convex room. `side` is explicit on both (raised: goes up; ceiling: drops).
  The midpoint of `second.a-b` must lie **strictly inside `r1.polygon`**, else `BAND_INVALID` ("İkinci çizgi birinci çizginin
  tarafında olmalı").
- **Derivation (server and web, one engine function `deriveBandRegion(floorPolygon, band)` in new `bandSplit.ts`):**
  1. `r1 = deriveSplitRegion(floor, first)`; `r2 = deriveSplitRegion(floor, second)` (room chords `r1.cut`, `r2.cut`).
  2. Crossing: the two chords intersect with the crossing point **at least 1 cm from both ends of both chords** ->
     `BAND_LINES_CROSS`. Closer to an end (touching at a wall point, sharing an endpoint, two diagonals meeting at a wall) is
     allowed. The 1 cm margin keeps the verdict stable under `shiftArea`'s 1 mm rounding and the web's cm rounding (F3 tests both).
  3. `region = deriveSplitRegion(r1.polygon, second)` (the second line cuts the first region; the polygon argument may be
     any simple polygon). Failure -> `BAND_INVALID`. Region area >= 0.05 m², every edge >= 2 cm, both line lengths >= 0.10 m.
  4. The server stores `polygon` (snapped to 1e-6 unless that pushes a vertex outside the room, as `rederiveSplitArea`
     does today) and the bounding rectangle; client values are never trusted.
- **Exactly one of:** rectangle fields alone, `split`, `bandSplit`, `polygon` (+ optional `holes`). `holes` with `split`
  or `bandSplit` -> `RAISED_SHAPE_CONFLICT`.
- **Heights.** `elevation` stays **absolute** above the base floor (every reader depends on it). A step is *entered*
  relative to the level it starts from: engine function `startLevel(room, area)` (new `areaSteps.ts`) = the floor
  height at a probe 2 cm across `first` (toward `-first.side`) from the chord midpoint, ignoring the area itself
  (`split`: its one line). The editor shows `+15 cm -> 30 cm` and stores `30 cm`. Editing a row's rise changes only that
  row; rows above keep their absolute level and the plan shows the new riser. No cascade in 8a (open question 2).
  Ceilings use the same rule on the drop (`startLevel` = ceiling height across the line).
- **Operation "Basamak ekle" (`addStep(room, kind, {a, b, side, rise})`, pure, in `areaSteps.ts`, shared by web and phone).**
  The new line is first checked against **every** existing chord (all areas, not only the host): a crossing (1 cm rule above)
  is refused `*_BAND_LINES_CROSS`. Host = the raised area containing the chord midpoint, else the base (ceilings: the area
  giving the lowest face there, tie lowest index, else the main ceiling). The tapped `side` is the piece that takes
  `start + rise`; the other piece keeps the host's level.

  | Host | Result |
  |---|---|
  | base / main ceiling, tapped side holds no area | new `split` on the line |
  | base, tapped side holds an area X whose chord is parallel or non-crossing | new area = `band(new line, X's nearest chord)` (X stays), else refused `AREA_STEP_SHAPE` |
  | `split` A, tapped side = the side away from A's line | `A' = band(A.line, new)` keeps A's id and level; tapped piece `split(new)` gets a new id and the new level |
  | `split` A, tapped side = the side toward A's line | the **tapped piece** is `band(A.line, new)` and takes the new level with **A's id**; the far piece is `split(new)` with a new id and A's old level |
  | `bandSplit` A | two bands; the tapped piece takes the new level; the id stays with the piece that keeps A's level |
  | rectangle, free polygon, ring, area with `transition`, group member | refused `AREA_STEP_SHAPE` ("Bu alan çizgiyle bölünemez") |
  | level 0 (floor) / main ceiling | no area is emitted for that piece; `< 0` floor: `RAISED_ELEVATION_RANGE` |

  End to end, the owner's three cases: **(1) two parallel steps** = tap line L1 (base host) -> `split(L1) 0.15`; tap L2 on the
  far side with +15 (host = that split, tapped side away) -> `band(L1,L2) 0.15` + `split(L2) 0.30` = three levels, 2 risers.
  **(2) step + platform:** "Dikdörtgen" adds the 2 x 1 m platform and a second "Dikdörtgen" the step flush to its edge (no
  host cut involved, shared-edge riser); a step line through a rectangle is refused, which is the stated limit.
  **(3) two non-crossing diagonals:** same flow as (1) with diagonal lines; a second line crossing the first chord is refused
  with the named code, one meeting it at a wall point is accepted.

- **Delete** removes one area; the others keep their levels; the removed region falls back to the base (floor) or the
  main ceiling. The list says so in one line (§8). **No "merge steps" in 8a.**
- **Guaranteed cases (floors), each a test in `bandSplit.test.ts` / `raisedAreas.test.ts` (names in §11):**
  F1 two parallel steps on a 5 x 4 m room: `A = band(L1,L2) 0.15`, `B = split(L2) 0.30`: levels 0/0.15/0.30 at x=0.5/2/4 (an edge belongs to the raised level, so a point on the line x=1 reads 0.15);
  tops' area sum equals the stepped part exactly (no crack, within 1e-6); two risers, the second from 0.15 to 0.30;
  `stepEdges` equals the emitted risers (LV-FP invariant). F2 step + platform: a 2 x 1 platform (0.40) at a wall and a
  0.20 rectangle step flush against its front edge, same width: shared-edge riser 0.20 -> 0.40; with a disjoint band
  step elsewhere. F3 two non-crossing diagonal steps (`band` + `split`), including lines that meet at a wall point, **re-checked after rounding
  every line point to 1 mm and to 1 cm** (same verdict).
  F4 refusals: crossing band lines `RAISED_BAND_LINES_CROSS`; two splits whose regions nest `RAISED_AREAS_OVERLAP`
  (with `otherAreaId`); a platform inside a step area `RAISED_AREAS_OVERLAP` ("8b: halkalı alan").
- **Limit stated to the owner:** a step with a platform standing *on* it, a ring around a step, or three lines on one
  area cannot be built from lines in 8a. Three levels in a row (A, B, C) and every combination of bands and splits can.

## 4. Decision 1b: ceilings (several steps, several slopes, overlap with a transition)

- Overlap of ceiling areas is allowed (LV-5b §3); the surface is the **minimum over face planes** (`ceilingFaces`,
  verified). Several steps therefore need no band when each goes lower (nested splits). A step that goes **back up**
  needs a band or the cut of `addStep`, because lowest wins hides a higher nested area; the list shows a quiet row note
  "Başka bir alanın altında kalıyor" when `minFaceHeightAt` shows the area never shows (computed in the list, never an error).
- **Slope rule (new `ceilingOverlap.ts`, called from `validateCeilingAreas`).** For each pair of **areas** (frame pairs
  keep LV-5e behaviour, so existing area + frame rooms cannot start failing) whose bounding boxes overlap and where at
  least one has a `transition`: triangulate both face sets (reuse `clipFacesToFootprint`'s triangulation cache), clip each
  face pair to convex pieces of positive area, evaluate both planes at the clip vertices (planes are linear, so vertices
  decide). **Allowed** iff one face is nowhere more than 1 cm above the other over the whole overlap (a flat inside a slope's lower part, a slope next to a slope; "a slope under a flat one" is reachable only when the flat lies above the slope, because a chamfer starts at the MAIN height at its free edge). **Refused** with `CEILING_OVERLAP_CROSSING`
  `{areaId, otherAreaId}` when the faces cross (each is more than 1 cm above the other somewhere). Flat-flat overlap, also
  coplanar, is never refused (plan `[x,z]` UVs and one material make it invisible; 8e/8f finishes reopen that).
- A `CHAMFER` on a band slopes up to the **main** height at both chords, even beside a deeper area (the pair rule then decides).
- `CHAMFER` is allowed on a band (both chords wall to wall are free edges, the LV-5e partly-free-edge rule is unchanged);
  `FULL` on a band is refused `CEILING_TRANSITION_INVALID` (it needs one free edge). `AREA_STEP_SHAPE` also covers "cut an
  area that has a transition" (set "Dik" first).
- Mesh: ceiling risers stay as today (h to the area's underside); hidden parts under a lower area are accepted. Floor risers
  change only when a room has two or more raised areas (§6), so every 0/1-area and area+frame hash stays.

## 5. Decision 2: limits, caps and fast validation

| Limit | Value | Where enforced |
|---|---|---|
| raised areas / ceiling areas | 32 / 64 **target**; `areaLimits.ts` exports `RAISED_MAX = 1`, `CEILING_MAX = 1` until the step-2 commit flips both (shared validators run in `buildDocument` ~l.1167, so lifting them in step 1 would let a deployed API accept N areas before the step-2 guards exist); step-1 tests inject the caps (`TOO_MANY_RAISED_AREAS`, `TOO_MANY_CEILING_AREAS`, texts say the numbers) | API precheck **before any derive**, then `validate*` |
| vertices per room, **stored** outlines + holes (a rectangle counts 4, a derived region its stored polygon) | raised 1024, ceiling 2048 (`RAISED_VERTEX_BUDGET`, `CEILING_VERTEX_BUDGET`) | precheck counts the vertices **sent**; `validate*` recounts after derive |
| vertices per outline / hole, holes per raised area | 64 / 3-32, 8 (`RAISED_HOLES_LIMIT`) | schema (64) + validator |
| minimum area / edge | 0.05 m² raised; ceiling polygon/split/band min 0.05 m², deliberate (today's rule; 0.02 would loosen it); 2 cm | validator (`RAISED_POLYGON_INVALID` / `CEILING_POLYGON_INVALID`) |
| `preset` | <= 16 params, <= 1 KB JSON, one preset per group | validator `AREA_GROUP_INVALID` |

Caps live in the validators, not in the zod types: polygon stays `max(64)`, **holes, hole vertices, regexes, `kind` and `params` limits are validator checks, not zod** (an unknown newer group `kind` must parse; `homes.service.ts:172` `.catch([])` would drop every raised area on one failure and `update()` runs `RoomDocumentSchema.parse` on the stored document and would throw). Caps live in the validators, not in the zod array types: a document above a cap must still parse everywhere (a schema
failure would make `homes.service.ts:172` turn the list into `[]` through `.catch([])`). A 40-vertex room holds about 24
split areas under the 1024 budget; the message says "toplam köşe sayısı" so it is not read as an area limit.

New raised codes (all carry `areaId`, pairs also `otherAreaId?`; add it to `RaisedAreaIssue` and `CeilingAreaIssue`):

| Code | When |
|---|---|
| `RAISED_BAND_INVALID`, `RAISED_BAND_LINES_CROSS` | band derivation fails / chords cross (§3) |
| `RAISED_SHAPE_CONFLICT` | more than one of split/bandSplit/polygon, or holes with split/band |
| `RAISED_HOLE_INVALID` | hole outside the outer by < 2 cm, touching another hole, self-intersecting |
| `RAISED_AREAS_OVERLAP` | two areas overlap with positive area (shared edge/point allowed, 1 cm tolerance) |
| `RAISED_NEIGHBOUR_SAME_HEIGHT` | areas sharing an edge differ by < 2 cm |
| `RAISED_NO_BASE` | **only with >= 2 areas**: area sum (outline minus holes) covers the room (a single rectangle covering the room stays valid as today) |
| `CEILING_BAND_INVALID`, `CEILING_BAND_LINES_CROSS`, `CEILING_OVERLAP_CROSSING`, `CEILING_HOLES_UNSUPPORTED`, `AREA_GROUP_INVALID` | as above |

`RAISED_POLYGON_UNSUPPORTED` is no longer emitted (keep the union member and i18n key for old API answers).

**Keeping validation fast:** counts and vertex sum first (O(n)); per area one derive, memoised per area object
(`WeakMap`, like `triangulationCache`); raised overlap: AABB prefilter (a 32- or 64-area pair loop is trivial), then triangle-pair tests only
for pairs whose boxes overlap, early exit per pair, triangulation cached per outline; ceiling pairs only where a
transition is involved (§4; a face-pair clip is **new code**, `clipFacesToFootprint` clips only against a footprint). The real cost is the 64 x 32 ceiling-vs-raised headroom loop (`ceilingAreas.ts` ~l.452-463), which gets the same AABB prefilter; `validate*` results memoised per room object. A rooms with 0 or 1 area takes today's
code path (no pair loop).

## 6. Engine changes by file (step 1)

- `raisedAreas.ts`: `raisedPolygon()` hazard removed (a polygon is used with or without `split`); new `raisedHoles(area)`;
  `floorElevationAt` = **maximum** over areas containing the point and not in a hole; `footprintTouchesBothLevels` loops every
  area and hole boundary (exact polygon test, no sampling); validator per §3/§5.
- `bandSplit.ts` (new): `deriveBandRegion`, `chordsCross`. `areaSteps.ts` (new): `startLevel`, `addStep`, `removeArea`.
  `areaLimits.ts` (new): the caps as exported constants, used by API and web. `ceilingOverlap.ts` (new): §4.
- `floorProfile.ts`: `raisedRiserSegments` and `stepEdges` emit **one** riser per shared edge from the neighbour's elevation
  to this one, facing the lower side, and hole edges facing inward, **only when the room has >= 2 areas or any hole**;
  `yLow` follows. 0/1 plain-area rooms keep the current branch.
- `extrude.ts`: top faces with holes by a bridge cut before ear clipping (triangulation only, never stored), tested with
  rings of 1 and 8 holes; floor risers from the new segments; ceiling code untouched except `ceilingAreaOutline` for bands.
- `ceilingAreas.ts`: the ceiling validator (~l.405-425) never compares a stored `polygon` to the derived region (raised does via `sameRegion`): add the same parity for ceiling `split` and `bandSplit` (`CEILING_POLYGON_INVALID`).
- `ceilingAreas.ts`: `outlineOverlapsRectangle` uses `raisedOutline`/holes (concave-safe `polygonsOverlap`), so a ring or
  L-shaped platform no longer raises a false `CEILING_FLOOR_HEADROOM_CONFLICT`; headroom is checked per raised area over its
  true outline, the frame included (LV-4 §5.2). `ceilingHoles.ts:171-172` builds an area plane from `raisedAreaCorners(area)`
  (ignores a polygon: existing bug) -> `areaOutline`.

## 7. Decision 4: groups and presets (display-only)

- Fields on both area kinds: `groupId?: string`, `preset?: {kind: string, params: Record<string, number | string | Vec2>}` (zod permissive; the
  validator enforces 1-40 `[A-Za-z0-9_-]`, kind `/^[A-Z][A-Z0-9_]{0,23}$/`, size). `preset` sits on **one** member per group (the first in array order); the others
  carry `groupId` only. Geometry never depends on either (like `role`).
- Validator `AREA_GROUP_INVALID`: `preset` without `groupId`, two presets in one group, size caps of §5. Nothing else is
  checked: members are ordinary areas, so every reader works with no knowledge of groups.
- **List:** one row per `groupId`, shown at the position of its first member ("Kaset tavan 6x8 - 48 alan", label from
  `editor.areaPreset.<KIND>`, fallback "Grup - N alan"). An unknown `kind` from a newer client is a generic group row with
  height edit and delete only.
- **Regeneration (rules for 8d; 8a ships none):** the row's parameters regenerate **all** members in one client-side
  PATCH; member ids are reused by index, extra ids are minted or dropped. The server never regenerates.
- **Detach:** the row action "Ayır" removes `groupId`/`preset` from every member (`groupId: null`, `preset: null` are
  accepted and stripped like `transition: null`) and expands them to rows. A member's geometry cannot be edited while grouped.
  Server side (unmarked clients only, §9): the keys are restored by id only when the member's geometry is unchanged at
  centimetre precision (LV-3s §4.4 comparison); otherwise the area is silently detached.
- `params.anchor` is the only point a preset may hold; it moves with the re-anchor (§10). Other params are lengths/counts.

## 8. Decision 3 and 5: shapes in 8a, and the list editors

**Shapes.** Rows are of four kinds: *Rectangle* (fields as today), *Yükseltilmiş taraf / Çapraz basamak* (split: the existing
picker), *Basamak* (band, produced by "Basamak ekle", lines editable with the picker), and *Taramadan gelen şekil* (any stored
free polygon, ring or imported area): shown with its true outline, **height and delete only**, text "Taramadan gelen şekil.
Değiştirmek için silip dikdörtgen ya da basamak ekleyin." Nothing in 8a converts one kind into another except rect <-> split.

**Web (`DimensionsTab`, hunks kept small; new code in new files `AreaListSection.tsx`, `areaListDraft.ts`, `AreaRow.tsx`,
`areaHighlight.store.ts`):**
- Draft = ordered list of rows (`{id, draft, stored?}`), each draft the existing `RaisedDraft` (`rect|side`) or a new `band` /
  `stored` mode; unchanged rows send the stored object back untouched (as `parseRect` does), so unknown keys survive.
- Floors: add buttons **Dikdörtgen**, **Yükseltilmiş taraf**, **Basamak ekle**. Ceilings: **Özel alan**, **Çapraz basamak**,
  **Basamak ekle**, **Çerçeve**. The frame is a row at the top of the ceiling list (one only); mode exclusivity of today's
  `CeilingDropDraft` is removed.
- Row: name by kind ("Alan 1 - 30 cm", "Basamak 2 - +15 cm - seviye 30 cm", "Çerçeve - 15 cm"), height stepper (1 cm), delete,
  expand for the picker, error badge from the issues carrying that `areaId` (also `otherAreaId` for pairs). The list scrolls
  (`max-h`, `overflow-y-auto`, `touch-action: pan-y`), rows are >= 44 pt, add buttons sit in a footer row.
- **Highlight:** tapping a row writes its id to `areaHighlight.store.ts` (new, so `editor.store.ts`, a RoomPlan file, is not
  touched); `FloorPlanView` and the phone plan read it (thicker stroke, row label). Rings are drawn as one `<path
  fill-rule="evenodd">`.
- **Undo:** the editor's undo does not cover room PATCHes **(unverified: no undo in `DimensionsTab.tsx`, grep)**, so the list has
  a **draft** stack (20 snapshots) with "Geri al" above it; Save commits one PATCH, cancel discards. Deleting says "Bu alan
  kalkınca yeri zemin (tavan) olur; diğer alanlar değişmez."
- Validation in the draft runs `validate*` debounced (150 ms) on the draft room; row-local parsing is immediate. The two-level
  `JSON.stringify` memo of `draftRoomOf` (l.368) is replaced by an id+revision key.
- The picker gets the `i18nPrefix` prop planned in LV-4m §4 (`editor.ceilingStep | editor.raisedSide`); `StepGoneAlert` shows per
  row when a line no longer fits after a wall edit (`RAISED_BAND_INVALID` / `CEILING_BAND_INVALID`).

**Phone (WebView sheet, same React tree):** same component; the sheet snaps to full height with more than 3 rows
(`sheetSnap.ts` has three user-driven snaps; no auto-snap exists); tap targets 44 pt; add buttons sticky at the bottom; no extra native code. The native
review (`HomeRoomOpenings`, §9) shows ceiling areas as a list.

**i18n (`apps/web/src/i18n/locales/{tr,en}.json`; mobile locale file path unverified):** new `editor.areaList.*`:
`raisedTitle, ceilingTitle, empty, rowArea, rowStep, rowBand, rowFrame, rowGroup, rowScanned, level, rise, riserNote, hiddenUnder,
add, addRect, addSide, addStep, addFrame, remove, removeNote, undo, scannedHint, groupDetach, groupDetachConfirm, limit, limitVertices,
stepHost.{base,split,band}`, and `editor.areaPreset.<KIND>`. Error maps `editor.raisedArea.errors` and `editor.ceilingArea.errors`
(tr.json ~l.3666-3716) gain every code of §5 plus `AREA_STEP_SHAPE`; the existing `TOO_MANY_CEILING_AREAS` text ("En fazla bir
alçak tavan alanı") is rewritten. Mobile: `capture.home.review.ceilingArea.*` gains a per-row variant and a count line.

## 9. Decision 6: one stale-client marker, and the phone readers

**Marker:** `UpdateRoomDto.shapes?: number` (`@IsOptional @IsInt @Min(2) @Max(9)`; OpenAPI description in the three hand-written
DTO places and a regenerated `api-client`, from a temporary swc build, never `pnpm openapi:export` in a shared worktree).
Meaning: "this client knows `polygon, holes, split, bandSplit, groupId, preset, transition` and sends full lists". One marker for
`raisedAreas` and `ceilingAreas`; create and capture routes do not take it (no stored list). The rename-only fast path in
`update()` must list `shapes` among its allowed keys, or `{name, shapes}` takes the full parse path.

| Payload | Server rule |
|---|---|
| **marked** (`shapes >= 2`) | the list is the full list; no membership guard, no key-restore guard; `split: null` removes `split` (and `polygon` only per the B2 rule below); `groupId/preset: null` stripped; `transition` guard as today |
| unmarked, stored list <= 1 | today's behaviour (the payload is the list) |
| unmarked, raised, stored > 1 | payload of <= 1 item replaces `stored[0]` (old clients hold `raisedAreas[0]`); the rest are kept in order |
| unmarked, ceiling, stored > 1, `ceilingFrame` key **absent** (old phone) | payload of <= 1 item replaces `stored[0]`; `ceilingAreas: []` deletes only the first |
| unmarked, ceiling, `ceilingFrame` is an object (old web, frame mode: it sends `ceilingAreas: []`) | stored areas **kept entirely**; the frame is updated |
| unmarked, ceiling, `ceilingFrame: null`, stored frame present (old web removed the frame) | stored areas kept entirely |
| unmarked, ceiling, `ceilingFrame: null`, no stored frame (old web, area mode) | payload of <= 1 item replaces `stored[0]` |
| unmarked, > 1 items | the payload is the full list (log it: a list-aware client forgot the marker) |
| unmarked item with a stored id, no `polygon/holes/bandSplit`, rectangle equal to the stored bounding rectangle at cm precision (`nearStored`), and `split` undefined, **or `null` while the stored area has no `split`** | restore `polygon, holes, split, bandSplit, groupId, preset` from the stored area (ring re-sent as its bounding rectangle; old web's `split: null` on a raised free polygon, l.673); elevation of the payload wins |
| unmarked **unchanged ring/band/free polygon** from old web: `parseRect` returns the stored object (`raisedSideDraft.ts:77`) and `DimensionsTab.tsx:673` adds `split: null`, so it arrives as `{...stored, polygon, holes, split: null}`; today `keepStoredAreaSteps` skips it (`split !== undefined`, ~l.1417) and `stripNullSplit` (~l.1438) deletes `polygon` but keeps `holes` = a bounding rectangle with holes | **`split: null` removes `polygon` only when the stored same-id area has a `split` or there is no stored match; `holes`, `bandSplit`, `groupId`, `preset`, `origin` are never stripped by it** (applies to every payload, marked or not) |
| unmarked item with `polygon` equal to the stored one at cm precision but without `holes/bandSplit/groupId/preset` | restore those keys |
| unmarked item whose geometry differs | a user edit: nothing restored; `groupId/preset` dropped (detach) |

**LV-3s `origin` handling (strip on create/PATCH, keep by id) runs on every path, marked and unmarked.** A marked full-list PATCH requires `baseUpdatedAt` (the 409 `ROOM_CHANGED`, ~l.315, is the only protection against replacing a list another client changed): the web and phone send it; the server answers 400 `BASE_REQUIRED` to `shapes` without it.

Both frames of `storedRaisedFrames` / `storedCeilingFrames` (as stored and shifted by an incoming polygon's minimum corner) are
tried exactly as today. Stored order is stable (no sorting) so "replaces `stored[0]`" is well defined. Deployment: API + web
together (`forbidNonWhitelisted` rejects `shapes` on an older API); the phone build only after the API is live.

**Phone native readers (fix in step 4, before any room holds more than one area):** `HomeRoomOpenings.tsx`: `ceilingArea =
loaded.ceilingAreas[0]` (l.406), `ceilingRemoved` boolean (l.191), `ceilingDirty` (l.265), `checkRoom.ceilingAreas` (l.295),
the PATCH `{ceilingAreas: []}` (l.561) and l.599 become **per area**: every ceiling area that `linkedBulkheadObject` links to a
hidden bulkhead gets its own "Bu bir dolap" row (`removed: Set<areaId>`); other areas show as read-only rows plus a count line
("Tavan: 3 alçak alan"); save sends `ceilingAreas: loaded.ceilingAreas.filter(not removed)` **and `shapes: 2`** (full list,
never `[]` unless the list really is empty); `RoomInteriorBody` (`homeCapture.api.ts:81`) gains `shapes`. This is UX and
forward safety, not data safety: the old build's `[]` is already handled by row 4 of the table. `FloorPlanCanvas.tsx` (l.551
raised, l.619 ceiling) draws holes (evenodd) and the highlight; `scan-summary.tsx:55` counts areas (no change needed);
`capture/levels.ts`, `structures.ts:147` validate with one-element lists (they build a new room: no change, listed in §11).

**Display-only keys must not look like geometry:** `ceilingShapeChanged` (`rooms.service.ts` ~l.92-95) stringifies whole areas, so a `groupId`/`preset` edit would load all designs, run `assertDesignsFit` and raise `ROOM_DESIGNS_CHANGED`; strip `groupId`, `preset` (and `origin`) there, and check `roomCaptureFingerprint` (~l.448) the same way **(unverified: its implementation not read)**. Read side: `sharing.views.ts:33-34` passes raw areas, so `preset/groupId` leak: omit them (as `origin`); `SharePage.tsx` zod-parses the room, which strips `holes` until its schema is current (a shared ring would render filled): covered by the schema step and a share test.

## 10. Decision 7: re-anchoring and LV-3s `origin`

`shiftArea` (`rooms.service.ts:1356`) moves `x, z, polygon, split.a/b`; it is extended to **`holes` (every vertex),
`bandSplit.first/second.a/b`, and `preset.params.anchor`**, with the same rounding rule (`rounded` true on the write path, false
in `shiftIntoNewFrame`). `rederiveSplitArea` also derives bands (`deriveBandRegion`) and overwrites the client polygon;
a free polygon/ring is only shifted. A band or split whose lines no longer cut after a wall edit keeps its lines and fails
validation (`*_BAND_INVALID`/`*_SPLIT_INVALID`); the editor offers move or remove (never a silent drop). The paths: create
(`buildDocument`), `POST /rooms/polygon` at a non-zero origin, PATCH with only `floorPolygon` (`shiftIntoNewFrame` on stored
lists), templates and capture (all through `buildDocument`). Web-side line coordinates are room coordinates and are not shifted
by the editor. **LV-3s `origin`** holds no coordinates, so a shift never changes it; its geometry-compared list (LV-3s §4.4)
gains `bandSplit` points and `holes` vertices (a one-line edit to LV-3s, this window's spec; LV-3s is not in code, so nothing
to verify). A test per carrier: polygon, holes, split, band first and second, preset anchor, on raised and ceiling areas.

## 11. Decision 8: readers to walk, one test each

Test file names are new; all assert N >= 3 areas (raised 3, ceiling 3 with one overlap).

| Layer | Reader (verified path:line) | Needed change | Test |
|---|---|---|---|
| engine | `raisedAreas.ts` `floorElevationAt`, `footprintTouchesBothLevels` (l.224 `[0]`), `overlapsRaisedArea`, `raisedPolygon` | all areas, holes, free polygon | `raisedAreas.many.test.ts` |
| engine | `floorProfile.ts` `raisedRiserSegments`, `stepEdges` (`yLow: 0`), profile `floorOutlines` | shared-edge riser, spans per area | `floorProfile.many.test.ts` (stepEdges == risers) |
| engine | `extrude.ts:754-760` tops/risers, ceilings l.763+ | holes path; hashes unchanged for 0/1 area | `extrudeLegacyRegression`, `raisedSideRegression` + `extrude.rings.test.ts` |
| engine | `ceilingAreas.ts` `validateCeilingAreas`, `outlineOverlapsRectangle`, `ceilingElevationAt` | 64 areas, pairs, true outlines | `ceilingAreas.many.test.ts` |
| engine | `ceilingSurface.ts` faces/min | none (verified), cache key unchanged | `ceilingSurface.many.test.ts` |
| engine | `ceilingHoles.ts:171-172`, `recessCeiling.ts:76` (plane key `area:<index>` is runtime-only, web `RoomShell.tsx:1274` builds it live: verified not persisted) | `areaOutline`; pick lowest plane with overlap | `recess.many.test.ts` |
| engine | `defaultSpots.ts:183`, `curtainRails.ts:98` (rectangle corners; existing bug) | `areaOutline` (Katalog sign-off) | `defaultSpots.polygon.test.ts` |
| engine | `structures.ts:150` `maxFloorElevationUnder` (loops all), `:309` | check with concave/ring | `structures.many.test.ts` |
| engine | `compositions.ts:1082`, `validation.ts`, `elevation.ts`, `captureChecks.ts:138-143`, `ceilingFit.ts`, `ceilingCheck.ts`, `mountRules.ts`, `wallReproject.ts`, `openingBindings.ts`, `openingsBelowRaisedFloor.ts`, `stairFromScan.ts:252`, `layout/candidates.ts`, `runs/layout.ts`, `runs/parts.ts` | read through `floorElevationAt`/`ceilingElevationAt`/`minCeilingOverFootprint`/`raisedOutline`; no edit expected | one `areasReaders.test.ts` table, one assertion per file |
| engine (RoomPlan) | `stairwell.ts:449-505` (index loop + `raisedRiserSegments`), `roomStairwell.ts:57,77,169`, `homePlan.ts:35`, `homeDollhouse.ts:198,374` | `CutFloorInput.raisedAreas` gains `polygon?/holes?`; shared-edge risers change cut-outs | their existing suites + a 2-area case |
| API | `rooms.service.ts` `update` guards, `buildDocument` precheck/shift/rederive/`stripNullSplit`, `room.dto.ts` item schemas (3 places), `homes.service.ts:172,194,228` (`.catch([])`), `home.response.ts:50` and web `homes.api.ts:34` (typed `RaisedArea[]`: widen), `sharing.views.ts:33-34` | §5, §9, §10 | `rooms.many.e2e.ts` (below) |
| web | `DimensionsTab.tsx` (l.239, 363-365, 452-458, 673, 696, 725, 827, 955 `replacesRect`), `raisedSideDraft.ts:195` (`isSaved`, `[0]`) and `liftOpeningsToRaisedFloor` (l.148) + the doorsBelow note (they move into `AreaListSection` as a per-row action for the row's area), `raisedSideDraft.ts`, `FloorPlanView.tsx:122-190`, `PlacedItemMesh.tsx:1720` (`raisedAreas[0]` drag plane: all areas via `floorElevationAt`), `RoomShell.tsx` hole planes, `lowestCeilingOverItem.ts`, `ceilingHoleSelectors.ts`, `rooms.api.ts:195-198` (wire types: `holes, bandSplit, groupId, preset, shapes`), `editor.store.ts` (no direct area reads; only `floorElevationAt`/`ceilingElevationAt`, ~l.1632: verified by review) | §8 | web tests of §12 |
| phone | `HomeRoomOpenings.tsx` (§9), `homeCapture.api.ts:81`, `FloorPlanCanvas.tsx:551,619`, `scan-summary.tsx:55`, `capture-review.tsx:96-108`, `capture/levels.ts`, `structures.ts:147`, `interiorWallEdits.ts:157` (`maxDropCm` reduces over all areas), `interiorWalls.ts` (`raisedAreas: []`, known), `placementLayout.ts:201` | §9 | mobile tests of §12 |

## 12. Decision 9 and 10: performance and tests

**Budgets** (Node, laptop; the test multiplies by 3 when `CI` is set, like `layout/performance.test.ts`; numbers are **targets, not
measured**: the implementer records the measured values in the commit and sets the bound to several times them):
`validateRaisedAreas` at 32 raised areas (16 rectangles, 8 splits, 8 bands) + 2 rings of 8 holes = 34 areas (test cap 40) <= 30 ms; `validateCeilingAreas` at
64 areas (an 8 x 8 coffer grid inside a border, 4 chamfered) <= 80 ms; `extrudeRoom` with 32 + 64 <= 200 ms; `ceilingFaces` memo hit
<= 1 ms; API `PATCH` with 32 + 64 areas end to end <= 400 ms on `keyif_roomplan_e2e`. Test `areas.performance.test.ts`; plus an
asymptotic guard: doubling the area count must not multiply validation time by more than 6 (catches an accidental O(n³)). Pointer
moves never run these (editing in the list is by keystroke, debounced 150 ms; drag is 8b).

**Per layer:**
- scene-schema: old documents parse unchanged; `holes, bandSplit, groupId, preset` round-trip; `null` rejected by the schema (API strips).
- scene-engine: §3 F1-F4 and the `addStep` table (each row); `deriveBandRegion` (convex, L-shaped room, midpoint outside, crossing,
  touching at a wall point, parallel, coincident lines); codes of §5 one test each; ceiling cases C1 two nested steps, C2 step back up
  with a band, C3 two chamfers side by side, C4 slope under flat allowed, C5 crossing slopes `CEILING_OVERLAP_CROSSING` naming both ids,
  C6 coplanar flat overlap allowed, C7 `FULL` on a band refused, `CHAMFER` on a band allowed, C8 a room with one area + frame and a
  crossing FULL still validates as today; fuzz: random lines, band region + rest = room area, top height equals `floorElevationAt`.
- API e2e (`keyif_roomplan_e2e`, Redis 13): every row of the §9 table; caps rejected before derive (timing assert); origin shift
  of every carrier (`POST /rooms/polygon` non-zero origin, PATCH with only `floorPolygon`); `{name, shapes}` is a rename.
- Web: add/step/remove/undo/highlight; unchanged rows sent byte-identical; scanned shape read-only; 32 + 64 rows render scrolling
  (`DimensionsTab.many.test.tsx`); phone-width layout test; error badge with `otherAreaId`; WebView smoke.
- Mobile: per-area "Bu bir dolap", full list + `shapes: 2` in the body, never `[]` with other areas present; plan draws a ring.

**Regression (hard requirement):** before step 1 record, from `main`, the stored documents (JSON) and mesh SHA-256 of fixtures:
empty room; one rectangle; one `split`; one ceiling rectangle; ceiling split; ceiling `CHAMFER`; frame; area + frame. After every step the
existing `extrudeLegacyRegression.test.ts` and `raisedSideRegression.test.ts` hashes must be unchanged (editing one is a stop),
the API returns the same JSON for the same PATCH, the editor saves the same payload keys (plus `shapes`). 0/1-area code paths are not
refactored, only branched around.

## 13. Sign-offs, plan, unverified

**Sign-offs (before the commit of the named file, not before coding the rest):**
- **RoomPlan:** `stairwell.ts`, `roomStairwell.ts`, `homePlan.ts`, `homeDollhouse.ts` hunks (`CutFloorInput`, shared-edge risers);
  `PlacedItemMesh.tsx:1720`; `editor.store.ts` (not edited; reads); `FloorPlanView.tsx`, `RoomShell.tsx`; the new `areaHighlight.store.ts`.
  `homeDollhouse.ts`/overview branch status **(unverified: whether `fix/p3-owner-walls-e31` is on main)**.
- **Katalog v2:** `floorProfile.ts` + skirting (spans per area), `ceilingSurface.ts` (8a adds no face field; pair rule is a new file,
  merge order with CV2-23 C6a agreed first), CV2-23 `ceilingMembers` cap (proposal: 64, independent of the 64 areas; agree one number),
  `defaultSpots.ts`, `curtainRails.ts`, `ceilingHoles.ts`, `recessCeiling.ts`.
- **M9:** `layout/candidates.ts`, `runs/layout.ts`, `runs/parts.ts`, `compositions.ts`, `stairFromScan.ts` (readers only), and the
  AI layout and `resolveFloorPlacement` (8h) call the generalised helpers.
- **Owner (confirmation needed):** ceiling `holes` deferred to 8b/8d: **departs from LV-5b §3, which the owner decided**.
  Architects: band instead of ordered clipping (LV-8 §3 allowed either), platform-on-step refused until 8b, no rise cascade.
  `LV-4-multi-polygon-floors.md` §3b (`bandSplit {first, second}`) and §4 (shared marker `shapes`) are edited to match.
  Hole winding: either accepted, normalised on the server in `buildDocument` (part of 8a).

**Order (each step reviewable, committed locally; no push before the owner's go):**
1. **Engine + schema** (1a schema, validators, heights, bands, `addStep`; 1b geometry, riser/hole path, ceiling pair rule, reader fixes).
   Caps stay `RAISED_MAX = CEILING_MAX = 1` in `areaLimits.ts` (tests inject 32/64). Checks: scene-engine and scene-schema suites,
   regression hashes, performance test, fuzz. Ships nothing user-visible.
2. **API:** flips both caps to 32/64 in the same commit as the guards; caps precheck, shift/derive of new carriers, marker + §9 table, DTO (3 places), `api-client` regeneration, e2e. Checks: API
   e2e on `keyif_roomplan_e2e`/Redis 13, regression JSON.
3. **Web:** list editors, plan highlight and rings, i18n tr/en, draft undo. Checks: web tests, phone-width and WebView smoke, manual list
   with 32 + 64 rows on the test phone. Deploys with step 2; the add buttons are gated (hidden unless the API reports the marker as supported, e.g. a capability flag) until step 2 is live.
4. **Phone readers:** `HomeRoomOpenings`, `homeCapture.api.ts`, `FloorPlanCanvas`. Checks: mobile tests; ships after the API is live.
Steps 2-3 are **not revertible** once a room holds such data: an older API zod-strips `bandSplit`/`holes`, emits `RAISED_POLYGON_UNSUPPORTED`, and its `length > 1` check answers 400 to every PATCH of that room. Web (step 3) ships before the phone (step 4) and old TestFlight builds exist, so the server rules of §9 are the real protection.
LV-3/LV-5b-d captures may propose more than one area only after step 3 is live.

**Unverified or open (do not treat as decided facts):**
1. Read side: old engines treat a polygon without `split` as its bounding rectangle (`raisedPolygon`); the web does not zod-parse fetched rooms (only `SharePage`, verified by review).
2. Rise cascade (stairs where the owner raises one step and expects those above to follow): decided no for 8a; owner to confirm.
3. Platform on a step in 8a: decided refused; if the owner wants it, derive holes from contained areas (breaks when the platform
   touches the boundary), which would move into 8a.
4. `sheetSnap.ts` has three user-driven snaps (review): the "full height with more than 3 rows" idea is a design, not existing behaviour; mobile locale file location; budget numbers of §12 (targets only).
5. Editor undo across room PATCHes (assumed absent); `roomCaptureFingerprint` internals.
6. Line numbers in `mobile/src/capture/{flow,levels,structures}.ts` moved upstream; recheck at implementation.
