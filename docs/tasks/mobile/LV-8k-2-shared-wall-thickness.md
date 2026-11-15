# LV-8k-2 — wall thickness in home views and on shared walls

Status: spec rev 1 (2026-11-15), not reviewed. Builds on `LV-8k-wall-thickness.md` (8k-1 implemented on this branch; §9 rev 2,
§10 RoomPlan's answer) and `LV-8ijk-future-parts-plan.md`. Rules fixed, not reopened: polygon = inner face, body grows outward;
typed value 0.10–0.60 per wall; a typed value applies only where a wall has NO neighbour, a shared wall shows its DERIVED body
thickness read-only; `homes.outer_wall_thickness` is the export estimate and a typed value wins over it; nothing changes for rooms
or homes without a typed value (byte-identical, pinned tests). File:line refs are on `feature/lv-next` unless marked `@8c1`
(`feature/p3-8c-1`, NOT on this branch or main yet) .

## 1. What exists today (verified)

- **Shared walls.** `sharedWalls(input)` (`sharedWalls.ts:256`) works in the home frame on the COUNTER-CLOCKWISE ring (`frameOf`,
  `:153-157`), so wall index and `u` are CCW-frame values, not stored-edge values. Pair = anti-parallel within 3 deg, overlap
  >= min(0.60 m, half the shorter wall) (`:29-31,197`), inner-face distance d within one band and varying <= 0.08 m. d in
  [0.05, 0.30] merges into a `SharedWallBody` (`:205-215`); d < 0.05 = `CROSSING` note, 0.30 < d <= 0.50 = `THICK_HINT` note, both
  NOT merged (`:205-214`); `body.thickness` = mean d (`:329`), `placementFlag` for d < 0.10 (`:318`). Per room, `byRoom.intervals`
  carries `{wallIndex,u0,u1,y0,y1,bodyId}` (`:126-131,348-349`); the y range is only the height both rooms share (>= 0.30 m,
  `:188-190`). A wall can therefore be shared in a u x y rectangle, not along its whole height.
- **Who consumes it.** `homeDollhouseRooms` extrudes each room with `skipWallIntervals` only (`homeDollhouse.ts:191-202`, scalar
  0.10, never `walls`); bounds pad by `WALL_THICKNESS` (`:234,244`). `homeShell` does NOT read shared walls: each room is grown by
  the constant (`homeShell.ts:90,128,139,142`), unioned (`outlineOf` `:147-169`, called `:411`), and window/door marks sit on grown
  edge `i` = wall `i` (`addOpenings` `:599-623`, loop `:503-521`); parapets use the constant (`:636-674`). `homePlan` draws inner
  faces only; `PlanWall.thickness` is the interior-wall structure (`homePlan.ts:98-101,285`). Phone plan draws inner faces plus
  `sharedBodySpans` quads (`HomeFloorPlan.tsx:508`). Stair solids offset by the constant (`stairSolidObstacles.ts:85`) and cut the
  shared intervals as voids (`stairSolidCheck.ts:56`).
- **Placement.** Bands are constants of the shared-wall detector: align aims at 0.11–0.29 (`placementAlign.ts:73-76,562-567`), snap
  holds/targets 0.10–0.30 (`placementSnap.ts:21-22,349`). The phone already shows and EDITS the derived value: `layoutWalls`
  `thicknessCm` (`placementLayout.ts:250-255`) and chips 10–30 cm that move the room (`THICKNESS_CHOICES_CM` `:48`,
  `thicknessMove` `:262-274`, panel `HomePlacementPanel.tsx:128-134`, text "Ortak duvar ≈ N cm (tahmini …)" `tr.json:676`).
- **8k-1 engine.** `wallThicknessOf` (`wallThickness.ts:30`), `wallOuterPolygon` -> `{outer, joins}` (`:96-178`; `outer` has ONE
  tip per vertex), `wallShellOf` maps a clockwise ring with stored edge = `n-2-j` (`:186-199`), `ExtrudeOptions.wallThicknesses`
  (`extrude.ts:484`), editor passes it (`RoomShell.tsx:631`, `wallThicknessGate.ts:13-17`), niche cap `nicheMax`
  (`designZones.ts:235`, use `:506-508`).
- **Home read model has no walls.** `roomGeometries` reads floorPolygon/openings/structures/raisedAreas/stairObjects only
  (`homes.service.ts:165-204`), the view mirrors it (`:225-237`, `homes.api.ts:67-82`, `homePlan.ts:27-39`). No home consumer can
  see a typed thickness today. The room editor has `room.homeId` (`rooms.api.ts:23`) but loads no neighbours; the web already has
  `useHome` + cached `sharedWallsOf(home)` (`homes.api.ts:103`, `overviewHome.ts:26-37`).
- **Home estimate.** `@8c1`: `homes.outer_wall_thickness` (`schema.prisma:1887`, 0.05–1.0 `homes.rules.ts:12-13`, PATCH
  `homes.service.ts:476-481`); only consumer: plan export draws a dashed outer face on each wall REMAINDER after shared
  intervals/interior walls/doors are cut (`planDrawing.ts:371-403`), one value for all; door symbol thickness hard-coded 0.1 (`:414`).
- **Nested merge** (`feature/p3-4-6q`, P3-4d): larger room's walls kept, removed room's typed value lost by design.

## 2. Definitions

Frames: the resolver reads `sharedWalls` in the CCW frame and OUTPUTS per STORED wall (`index`, `wallId`): index `j` -> stored
`j` for a CCW ring, `n-2-j` for a clockwise one (same map as `wallShellOf` `:195`); `u` -> `length - u` when mirrored.

- **Neighbour** = a merged `SharedWallBody` interval of that wall (d 0.05–0.30). `CROSSING`/`THICK_HINT` pairs, overlaps below the
  detector minimum and rooms on other levels (no shared height) are NOT neighbours: the wall is free, the typed value stays active.
  Classification uses u only (any y range); a wall under a lower neighbour's roof reads as shared (recorded limit).
- **Shared interval** = union of the wall's body intervals; **free interval** = the rest. `freeLength` = their total.
- **Editable wall** = `freeLength >= 0.60 m` (`SHARED_MIN_OVERLAP`; also true with no intervals). Otherwise the wall is **shared**.
- **Per interval:** free -> `TYPED` (typed value in range) else `HOME_DEFAULT` (export only, below) else `DEFAULT` 0.10; shared ->
  `SHARED` = `body.thickness` (read-only, shown rounded to cm, flagged bodies d < 0.10 shown as is).
- **Per edge** (what per-edge consumers `extrudeRoom`/`wallOuterPolygon` take, they cannot step): editable -> typed ?? 0.10 along the
  WHOLE edge (the shared stretch is covered by the neighbour's union and the shared body, §4); shared -> 0.10 (typed inactive).
  Interval-true stepping needs wall splits and is out of scope (Q1).
- **Typed value after a neighbour arrives / leaves / rooms move** ("Kaymaları düzelt", manual placement): never rewritten.
  Placement writes poses only (`PlacementBody`), the resolver is recomputed from poses, so the status flips by itself. A shared wall
  keeps the stored value, shown "saklı, komşu kalkarsa geçerli". Server PATCH has no neighbour knowledge and accepts typed values on
  any wall (stale client, other tab): inactive, not refused.
- **Body into a neighbour:** a typed T on a free wall can exceed the gap to a not-merged neighbour (THICK_HINT d, short overlap).
  The resolver REPORTS `INTRUDES {otherSpaceId, gap}` and never clamps; the editor shows a notice.

## 3. The resolver (one function, pure, scene-engine)

New `packages/scene-engine/src/homeWallThickness.ts` (LV-owned, new file, depends on `sharedWalls` types only):

```
wallThicknessProfile(space: {id, room: {floorPolygon, walls?|wallThickness?}}, shared: SharedWalls|undefined, homeOuter?: number|null)
  -> { walls: ResolvedWall[]; edge: number[]; intrudes: Intrude[] }
ResolvedWall = { index, wallId?, length, typed?: number /* in range, even if inactive */,
  intervals: { u0, u1, source: 'TYPED'|'SHARED'|'HOME_DEFAULT'|'DEFAULT', thickness, bodyId?, flagged? }[],
  editable: boolean, partlyShared: boolean, inactiveTyped: boolean }
homeWallThicknessMap(home, shared) -> Map<spaceId, ...>   // convenience for the home views
```
No I/O, no cache (callers cache by `home.updatedAt`, like `sharedWallsOf`); `shared` is passed in so nothing is recomputed; absent/failed
`shared` = all walls free (today's behaviour). `intervals[].thickness` is the model value (incl. `HOME_DEFAULT` = home estimate,
export only); `edge` is the geometry value and NEVER uses the home estimate (it would change shells of homes that only carry the
estimate, break byte identity, and its 0.05–1.0 range exceeds the geometry's 0.10–0.60).

**Getting neighbours to the room editor** (recommend (b)):
- (a) Server field on the room response (computed with `sharedWalls`): needs a home load on every room GET, stale cache, contract growth.
- (b) **Client**: `useHome(room.homeId)` + `sharedWallsOf` + `wallThicknessProfile` for `room.spaceId`; only when the flag is on and the
  room has a home. Zero API contract, same function as every other consumer (no drift), one extra request on editor open (the
  query is shared with the home pages). Cost: the home copy of the room may lag the editor's unsaved polygon; the profile uses the
  SAVED geometry and the panel refreshes after each PATCH (invalidate `['homes', id]`).
- (c) Dedicated endpoint: same cost as (a) for one screen; only worth it if the server must decide (niche gate, §5), which (b)+lazy load covers.

## 4. Consumers (smallest first)

| # | Consumer | Change in 8k-2 | If left alone | Owner |
|---|----------|----------------|---------------|-------|
| 1 | Plan export outer face (`@8c1` `planDrawing.ts:371-403`, door `:414`) | per remainder interval: typed ?? `homeOuter`; door symbol = wall's typed | one value for all walls | RoomPlan; waits for P3-8c-1 on main |
| 2 | Room editor wall panel | read-only derived field / note (§5); typed still drawn in the editor shell | field editable on a wall the home treats as shared | LV |
| 3 | `homeDollhouseRooms` | pass `wallThicknesses: edge` to `extrudeRoom` when any `edge` != 0.10; `skipWallIntervals` unchanged; bounds pad by `max(edge)` | room bodies stay 0.10 while shell skin is at T (hollow wall in sections) | RoomPlan |
| 4 | `homeShell` grown outline | `wallOuterPolygon(poly, edge)`; grown edge `i` = `joins[i].nextStart -> joins[i+1].prevEnd` (NOT `outer`, one tip per vertex, chord corners slant) so `addOpenings` marks land; union ring = prevEnd/tip/nextStart; failure -> uniform | outer skin stays at 0.10 | RoomPlan |
| 5 | Parapets/outdoor (`:636-674`) | none | uniform 0.10 | RoomPlan |
| 6 | Placement bands (`placementAlign.ts:73-76`, `placementSnap.ts:21-22`) | **none, on purpose.** Typed values never apply on shared walls, so bands stay constants. `tA + tB` is wrong: a body replaces both shells and d IS the width | a typed 40 cm wall with a neighbour at d 0.40 stays `THICK_HINT`, unmerged (Q3) | RoomPlan |
| 7 | `stairSolidObstacles` (`:85`) | none now; free walls face outdoors, impact low (a stair may clip a thick outer wall by T - 0.10 m) | uniform | RoomPlan, later |
| 8 | Phone plan / `HomePlacementPanel` / `layoutWalls` | none; the derived value is already shown and settable there; editor links to it ("Yerleşimde değiştir") | - | RoomPlan |
| 9 | `homePlan` / web plan SVG | none (inner faces) | - | - |

Visible consequence until 3+4 ship: editor shows thick walls, home views stay thin (the §9 recorded limit). Flag sequence in §7.

## 5. Room editor and niches

- **Wall panel** (`WallThicknessField.tsx`): free/editable wall as today. Partly shared: editable plus note "Bu duvarın {{from}}–{{to}} m'lik
  kısmı komşu odayla ortak (≈ {{cm}} cm); girdiğiniz kalınlık yalnızca ortak olmayan kısma uygulanır." Shared wall: input disabled, shows
  "Ortak duvar ≈ {{cm}} cm" + "Kalınlık iki odanın aralığından hesaplanır; Yerleşimde değiştirilir." If a value is stored: "Girdiğiniz {{cm}} cm
  saklı; komşu oda kalkarsa yeniden geçerli olur." `INTRUDES`: "Bu kalınlık komşu odanın içine giriyor ({{cm}} cm boşluk)." Profile
  loading/failed or no home: field exactly as 8k-1. "Varsayılan" still clears the stored value. Undo unchanged.
- **Niche cap** `nicheMax(room, wallIndex, span?, context?)`: no `context` = today's result (byte-identical). With the profile: over a
  free interval the typed cap (`T - 0.02`); over a SHARED interval the legacy 0.08 (typed ignored), `min(0.08, d - 0.02)` when d < 0.10;
  a niche spanning both takes the minimum. Never raised above the room's own cap, so no niche gets deeper than today on a shared
  wall. Rejected: "derived minus the neighbour's niche" (a room has many designs, no single neighbour niche exists) and `d/2` (changes
  legacy conflicts). Known limit kept: at d < 0.20 two opposite 8 cm niches can still meet; deeper niches in shared walls need the
  derived body drawn in the editor (follow-up, not now).
- **Where enforced:** client always (`resolveDesign` gets the cap function; stored deeper niche stays a WARNING, `designZones.ts:508`).
  Server (new/changed niche = BLOCK, ADR-1 §6.1): only when the room stores a typed thickness AND a niche exceeds 0.08 AND the room is in
  a home -> load the home slices once and run the same pure function (`roomGeometries` + `sharedWalls`, as the stair checks do). Legacy
  rooms never pay. The room PATCH is still never refused for zones or neighbours.

## 6. API, DTO, flags, stale clients

- One additive field: `HomeSpaceRoomView.wallThickness?: (number | null)[]`, one entry per stored edge, taken from
  `document->'walls'->i->'thickness'` (new JSON slice in `roomGeometries`, lenient like `structures`, range-checked by
  `wallThicknessOf` on read). The key is OMITTED when no wall stores a value, so every existing home response is byte-identical.
  `HomePlanRoom.wallThickness?` optional (the `_planInputCheck`/`_dollhouseInputCheck` casts, `homes.api.ts:79-83`, stay green).
  Swagger + api-client regenerated; no migration; no PATCH or error-code change; `GET /rooms/:id` unchanged.
- Flags: reuse `WALL_THICKNESS_ENABLED` (server gate for NEW/CHANGED typed values, `env.schema.ts:87-91`) and `VITE_WALL_THICKNESS` (field).
  No new flag: home views render stored data like the editor (`RoomShell.tsx:628`), and the only way to create data is the flagged field.
- Stale clients: an old web ignores the new key (home views stay uniform, as today); a new web on an old API gets no key (same).
  An old API parse of `walls` already strips `thickness` (8k-1 §5).
- `home.outer_wall_thickness` is never read by geometry. `HOME_DEFAULT` exists only in `intervals[]` for the export (Q2).

## 7. Parts, order, owners

Order matters: each part is inert until the next; flags `WALL_THICKNESS_ENABLED` / `VITE_WALL_THICKNESS` go on only after 2d.

| Part | Content | Files (owner) | Agree with RoomPlan first |
|------|---------|---------------|---------------------------|
| 8k-2a | resolver + `nicheMax` context + tests, no consumer | `homeWallThickness.ts`, `wallThickness.ts`, `designZones.ts`, `index.ts` (LV) | neighbour = merged bodies only; u-only classification; editable >= 0.60 m; CW/`u` mapping |
| 8k-2b | home read model slice | `homes.service.ts`, `homes.api.ts`, `homePlan.ts` types, DTO/response, api-client (RoomPlan) | field name/omission rule; they review, LV may write |
| 8k-2c | editor panel + niche cap (client + lazy server) | `WallThicknessField.tsx`, a `useWallProfile` hook, `designZones.ts`, designs service (LV); imports `sharedWallsOf` (RoomPlan, no edit) | none beyond 2a |
| 8k-2d | dollhouse + shell per edge, bounds, overview wiring | `homeDollhouse.ts`, `homeShell.ts`, `overviewHome.ts` (RoomPlan files) | the `joins` face rule; fallback to uniform; they own the merge |
| 8k-2e | plan export per wall + door thickness | `planDrawing.ts`, `planExport.ts` (RoomPlan) | after P3-8c-1 is on main; typed wins over estimate |
| later | stair obstacles per edge; "tüm dış duvarlara uygula"; derived niche depth | RoomPlan / LV | - |

## 8. Tests (legacy first)

1. Byte identity, no typed value anywhere: `homeDollhouseRooms`, `homeShellMeshes`, `stairOuterWallObstacles`, `planDrawing`, the home
   response JSON (no `wallThickness` key), `extrudeLegacyRegression` hashes, `nicheMax` without `context`.
2. Resolver: free wall; fully shared (derived = mean d); partly shared (intervals, `editable` on the 0.60 m edge); two bodies on one wall;
   flagged d 0.07; THICK_HINT/CROSSING/short overlap = free + `INTRUDES`; other level (no neighbour); typed in range vs garbage;
   **clockwise ring** (index and `u` mirrored); stored `walls` of another length; failed/absent `shared`.
3. `homeShell`: one thick wall, windows/doors still on the outer face (grown edge from `joins`), chord corner, union with a neighbour;
   thick wall with shared stretch; `wallOuterPolygon` failure -> uniform; dollhouse sections keep body = skin.
4. Niche cap: free, shared, spanning, d < 0.10; server lazy load only for typed+deep niche; legacy room never loads the home.
5. API: slice present/omitted, malformed `walls`, Swagger snapshot, old PATCH untouched.
6. Web: field states (free, partly, shared, stored-inactive, loading, no home, flag off), refresh after PATCH, undo.
7. Export (2e): per-wall dashed face, typed over estimate, estimate on untyped free walls, door symbol.

## 9. Retest (Türkçe, owner)

1. Komşusuz bir dış duvara 30 cm yaz: odada kalın görünür; ev görünümünde (maket/genel bakış) de aynı kalınlıkta, pencere/kapı işaretleri duvar yüzünde.
2. Aynı odanın yanına başka bir oda yerleştir (aralık ~20 cm): o duvarda alan kapanır, "Ortak duvar ≈ 20 cm" görünür; yazdığın 30 cm "saklı" denir.
3. Komşuyu uzaklaştır: alan açılır, 30 cm yeniden geçerli.
4. Duvarın yarısı komşuyla ortak: alan açık, "… m'lik kısmı ortak" notu var; ortak kısım ev görünümünde tek duvar.
5. "Kaymaları düzelt" bas: yazılmış kalınlıklar değişmez; ortak/serbest durum yeni konuma göre yenilenir.
6. Ortak duvarda niş 8 cm'den derin yazılamaz; serbest 30 cm'lik duvarda 28 cm'ye kadar olur.
7. Hiçbir kalınlık girmediğin ev/oda: önceki gibi, hiçbir fark yok (ev görünümü, plan dışa aktarma, merdiven).
8. Plan dışa aktarma: yazılan duvarda kendi kalınlığı, yazılmayan serbest duvarda evin "dış duvar kalınlığı" tahmini.
9. Telefonda yerleşim: ortak duvar satırı ve 10–30 cm düğmeleri eskisi gibi çalışır.

## 10. Open questions for the owner (recommendation first)

- **Q1 Partly shared wall.** (A) strict: any neighbour makes the whole wall read-only; (B) **recommended**: typed applies when >= 0.60 m is
  free, drawn along the whole edge, shared stretch noted; (C) interval-true steps (needs wall splits). B keeps per-edge geometry and loses
  no exterior wall, but deviates from the literal "no neighbour" wording: RoomPlan must confirm.
- **Q2 Home "dış duvar kalınlığı".** (1) **recommended**: plan export only; (2) also the default of free walls in 3D (changes every home that
  has the estimate, needs 0.10–0.60 clamp); (3) a one-click "tüm dış duvarlara uygula" writing typed values (explicit, undoable; later part).
- **Q3 Thick outer wall with a neighbour at the same gap (d 0.30–0.50).** (1) **recommended**: stays `THICK_HINT`, typed stays active,
  notice only; (2) raise `SHARED_D_MAX` to 0.60 (RoomPlan's detector, snap and align bands all move); (3) typed value ends at 0.30.

## Rev 2 — architect review (2026-11-15); overrides the sections above where it differs

**Partly shared walls: strict rule (was Q1; decided by the standing rule, not an owner question).** Any neighbour
interval on a wall makes the WHOLE wall read-only with the derived value; the typed value stays stored and inactive.
No 0.60 m threshold, no per-interval steps, no virtual splitting (extrude, skip intervals and openings index by stored
wall). It can be loosened later without hiding anything. This removes interval-level `INTRUDES` and niche-span cases.

**Defaults taken (recorded, reversible):** a stored typed value becomes active again when the neighbour leaves, and
the field says so while inactive ("Komşu oda varken kullanılmıyor"). Typed values do not propagate to rooms stacked
above or below; a ledge between levels is drawn as is (documented, tested). `outer_wall_thickness` stays the plan
export's estimate only (was Q2). A neighbour between 0.30 and 0.50 m stays an unmerged hint: the typed value is active
at 0.31 m and inactive at 0.30 m, stated plainly (was Q3; raising `SHARED_D_MAX` is rejected: it would change homes
without typed values).

**Missed consumers (B1).** `apps/web/src/rooms/wallCap.ts` (`wallCapShape`, cut-wall caps of the overview and room
stages; scalar thickness, gap rects `thickness*2`): band from `wallOuterPolygon` per wall, gap rects per wall; default
case hash unchanged. `stairSolidObstacles.ts:85` and `stairwell.ts:227` (uniform offset): a typed stair-hall wall
would let a stair clip the wall, so they move into the home-view part and use the same outer polygon.

**Editor data path (B3).** The room editor already loads the home (`useEditorHomeStairs`, `useHome(room.homeId, …)`),
skips the public share view and only trusts the home while its polygon equals the live `floorPolygon`
(`roomPolygonKey`). The profile hook is built on the same query and the same stale-frame rule: when the keys differ
(unsaved outline edit), on the public share, on a failed or forbidden home fetch, or for a standalone room, there is
"no profile" and the field behaves as in 8k-1.

**Frames (N1).** The resolver returns both the stored-wall index and the CCW edge index (or a helper); a clockwise
test per consumer. **`INTRUDES`** comes only from `sharedWalls` notes (THICK_HINT / CROSSING pairs passing its gates);
short overlaps produce neither body nor note and are not claimed. A T ≈ gap test covers coplanar faces.

**Corrections of "exists today".** Neighbours are decided by shared height (≥ 0.30 m), not by level: split-level rooms
can share; OUTDOOR and unplaced rooms are excluded from `sharedWalls`. Room editors do not get the neighbour's union.

**Niche cap (N7).** Under the strict rule the cap is per wall: shared wall → 0.08; free wall → the typed cap. Without
a profile (public share, server default path, stale client) the cap is the typed cap (8k-1 behaviour), documented as
a limit. A server refusal needs its own code.

**Balcony and terrace (N6).** A wall with a balcony door is free (OUTDOOR rooms are not neighbours) and may be typed;
the parapet skip tolerance and terrace slab follow the wall's thickness in the home-view part; test with T > 0.25.

**Wiring notes (N8).** `HomeOverview` calls `homeShellMeshes(home)` without shared walls (signature change);
`HomeDollhouse` memo key gains an edge-thickness signature; notched rooms fall back to a uniform `offsetRing` in the
shell (a typed wall there is ignored in the home view: recorded, tested); `DollhouseSpace.room` gets the optional field.

**Parts and order (N9).**
1. **8k-2a + 2c-1 (LV files only, no API change):** the resolver, the editor field read-only with the derived value on
   shared walls, the per-wall niche cap. Fixes the 8k-1 hazard of a deep niche reaching into a neighbour room.
2. **8k-2b:** home read model field (RoomPlan's read model; SQL with `jsonb_array_elements … WITH ORDINALITY`).
3. **8k-2d-1:** dollhouse shells, `wallCap`, stair obstacles. **8k-2d-2:** home shell. Shipped together behind the flags.
4. **8k-2e** as drafted.

**More tests.** d = 0.29 / 0.31 / 0.45 with T = 0.40; a wall shared with two neighbours; interior structure walls are
not neighbours; input order independence; a wall PATCH refreshes the profile; phone WebView; standalone room; home
fetch 403; balcony; stacked ledge.

**Recorded limits (first part, 8k-2a + 2c-1).**
- The server has no home context: an inactive typed value (on a shared wall) still counts in the PATCH `SHAPE` check (`apps/api/src/rooms/wall-thickness.ts`), and the server niche cap is the typed cap. Only the client uses the profile.
- The home copy is cached up to 60 s and the first paint has no profile yet, so a typed value can briefly show as active on a shared wall.
