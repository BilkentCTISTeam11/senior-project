# LV-8h — Raised edge as placement boundary: `resolveFloorPlacement` (spec)

Status: spec rev 1, 2026-11-14. Not approved for coding. Needs the architect review of this window, then **sign-off from
RoomPlan (editor store owner) and M9 (P1c caller)** on §3, §8 and §9 before step 1. Builds on LV-8-plan §7 / §4b-6 and
LV-8a (areas model: `raisedAreas` up to 32, polygon / ring (`holes`) / `bandSplit`, areas never overlap, `floorElevationAt` =
highest area containing the point, holes excluded). Code read on `feature/lv-8a-engine` (`/Users/ulasctmac/projects/renoda-lv-specs`);
"(unverified)" marks anything not confirmed in code.

## 1. Owner requirement and what it means

A raised-floor edge acts like a wall. (a) A product dragged against it **magnets** to it. (b) Pushed further, it goes **up
onto the upper level, only when its footprint fits fully on the upper level** (decided 4b-6). Same rule downward. No
product ever rests straddling two levels. Everything else (walls, columns, openings) keeps winning over this rule.

## 2. Verified current state

- `floorElevationAt(room,x,z)` (`raisedAreas.ts:474`) reads **one point** (the item centre). It is the only height rule in
  every placement writer (§7), so an item whose centre is on the podium but whose body hangs over the edge gets the podium y.
- `footprintTouchesBothLevels` (`raisedAreas.ts:594`) = STEP_STRADDLE test: every area, exact polygon/hole tests, 2 mm edge
  tolerance (`STEP_EDGE_TOLERANCE`, l.~516), no sampling. It only **reports**: `validation.ts:699-707` BLOCK, for `anchor === 'FLOOR'` only.
- **No exception exists.** The STEP_STRADDLE check has no per-kind skip: rugs (`productKind === 'rug'`) are exempt from item overlap,
  door swing and structure collision (`validation.ts:839/856`, `structureObstacles` `editor.store.ts:1578`) but **not** from
  STEP_STRADDLE; WALL, CEILING and SURFACE items are never tested (SURFACE guests are carried with their host);
  kitchen-run modules are tested (`apps/api/test/kitchen-runs.e2e.ts:358` expects it). `layout/solve.ts:104` lists it as a "no room here"
  code, so the AI solver already drops straddling candidates.
- `stepEdges(room)` (`floorProfile.ts:228`) = the free riser edges `{a, b, yLow, yHigh, sourceId}`, **wall-covered stretches already
  removed** (`raisedRiserSegments`, via `wallCoveredIntervals`); `yLow` is the neighbour's level with 2+ areas or holes, else 0.
- Wall attraction: `snapFootprintToWalls` (`snap.ts:33`, 12 cm, overlapping-wall projection, flush at `SNAP_INSET` 0.5 mm, walls then
  `structureFaces` = columns and interior walls). Room/column avoidance: `clampFootprintClear` (`structureClamp.ts:96`):
  a target that is fully free is returned as is; otherwise collide-and-slide from `from`; "the pointer must reach a fully free
  position on the other side (B2)".
- **Existing drag bug found:** `PlacedItemMesh.tsx:1744-1749` picks the drag-plane height from `room.raisedAreas[0]?.elevation`, i.e. the
  FIRST area only; with 2+ areas (LV-8a) the plane is wrong on every other level.
- Drag: `moveItem(..., {snap:false})` mid-drag, `{snap:true}` on release (`PlacedItemMesh.tsx:1844`, "without pulling the grabbed point off
  the cursor mid-drag"); both end in `settleOnFloor` (`editor.store.ts:1622`, call sites l.2419 duplicate, l.4945 move, l.1734 stand-on-floor).

## 3. The function (engine, `packages/scene-engine/src/floorPlacement.ts`, exported from the index)

```ts
export interface FloorPlacementInput {
  room: Pick<RoomDocument, 'floorPolygon' | 'raisedAreas' | 'structures'>;   // walls = wallsOf(floorPolygon); structures = columns + interior walls
  footprint: Footprint;                      // {cx, cz, width, depth, rotationY}: the item as asked for (centre = input position)
  parts?: readonly Footprint[];              // modular set (§6): member footprints, all must share ONE level; `footprint` is then their bounding rect
  previous?: { levelId: string | null };     // level the item stood on before this call (area id, null = room floor; never an index)
  observedBaseY?: number;                    // metres above the room floor where the scan saw it (M9 hint)
  attract?: boolean;                         // edge attraction within MAGNET_RANGE (drop / explicit); default false. The edge HOLD (clamp) is always on
  ignoreStructures?: boolean;                // rugs: only the room outline blocks (same exemption as STRUCTURE_COLLISION)
}
export type FloorPlacementReason =
  | 'FLAT' | 'ON_LEVEL' | 'SNAPPED_TO_EDGE' | 'STEPPED_UP' | 'STEPPED_DOWN'   // STEPPED_DOWN is new (M9 to confirm)
  | 'BLOCKED_STRADDLE' | 'BLOCKED_WALL' | 'BLOCKED_COLUMN';
export interface FloorPlacement {
  y: number; position: Vec2;                 // position = the centre [cx, cz] (equals the input unless moved)
  levelId: string | null;
  reason: FloorPlacementReason;
  edge?: { sourceId: string; index: number };  // the step edge held / magneted to (UI highlight, §10)
}
export function resolveFloorPlacement(input: FloorPlacementInput): FloorPlacement;
export function levelOfFootprint(room: ..., footprint: Footprint): { levelId: string | null; y: number }; // helper: fully fits -> that level, else the centre's level
```

`levelId` is the raised area's `id` or `null`. `y` = that level's elevation (the area's `elevation`; 0 for null). Two disjoint areas at one
height are two levels.

### 3.1 Constants (all in one exported `FLOOR_PLACEMENT` object, each with a test)
`EDGE_TOL = 0.002` (the existing straddle tolerance, exported from `raisedAreas.ts`), `MAGNET_RANGE = 0.03` (3 cm, decided: a riser is not
a wall, 12 cm would make the edge sticky and rob the owner of the "pushed further" feel), `FLUSH_INSET = 0.0005` (= `SNAP_INSET`),
`HINT_BAND = 0.05` (M9), `HINT_NUDGE_MAX = 0.05`, `MAX_FIX_ITER = 4`.

### 3.2 Exact "fits fully" tests (no sampling, no new geometry code beyond two thin exports)
Let `P` = footprint corners (`footprintCorners`, CCW-normalised), tolerances as `straddlesArea` (`raisedAreas.ts:~552`).
- `fullyOn(P, A)`: every corner is in A's region (outline, minus holes: `strictlyInsideRing`) or within `EDGE_TOL` of a ring, **and** no
  ring vertex of A lies strictly inside P by more than `EDGE_TOL` (notch / hole inside the footprint). This is the "not outside" half of
  `footprintStraddlesRegion[WithHoles]`; rectangles keep the 2 mm rectangle path. New export `footprintFullyOnArea(corners, area)`.
- `fullyOff(P, A)`: `polygonsOverlapArea(P, outline) − Σ polygonsOverlapArea(P, hole) ≤ EDGE_TOL · perimeter(P)` (the strip rule of the hole path).
  New export `footprintFullyOffArea`.
- Fits level `A`: `fullyOn(P, A)`. Fits room floor (`null`): `fullyOff(P, A)` for **every** area. A footprint inside a ring's hole fits the
  floor (or the level that fills the hole). At most one level fits (areas never overlap, tolerance 2 mm), so the result is unambiguous.
- Straddle = fits no level. Consistency invariant (tested): `footprintTouchesBothLevels(room, fp) === (no level fits)` for every FLOOR footprint
  that is inside the room (assertion in the property test; if a counter-example exists the validator is the reference and this spec changes).

### 3.3 Algorithm (pure; steps in order, first match returns)
0. Index (§5). No areas: `{y:0, position, levelId:null, reason:'FLAT'}`.
1. `X` = fitting level at the input position, if any.
2. **X exists.** If `previous` is given and `X !== previous.levelId`: reason `STEPPED_UP` (`y_X > y_prev`) or `STEPPED_DOWN`. Else `ON_LEVEL`.
   (The footprint reached a fully free position on the other side: B2 rule, no tunnelling check needed.) If `attract` and some step edge of
   level `X` (edge whose low/high side carries `X`, from `stepEdges`) has a clear gap `0 < g ≤ MAGNET_RANGE` to the footprint (projection of
   `wallProjection`'s kind: along-overlap required, gap along the edge normal pointing into `X`), translate by `g − FLUSH_INSET`
   along the normal, nearest edge first, re-check after each (as `snapFootprintToWalls`), result `SNAPPED_TO_EDGE` with `edge`.
3. **No level fits (straddle).** `H` = hold level: `previous.levelId` when it still exists in the index, else the level at the centre
   (`levelAtPoint`, the same rule as `floorElevationAt`; on an edge the raised side).
   - `observedBaseY` given and a level `S` with `|y_S − observedBaseY| ≤ HINT_BAND` exists: `H := S` (the scan decides, never the centre).
   - Slide the footprint out of the other levels onto `H`: for each step edge it crosses, translate along that edge's normal (pointing
     into `H`) by the penetration depth + `FLUSH_INSET`; repeat up to `MAX_FIX_ITER`; stop when `fullyOn/Off` holds for `H`.
   - Slide budget: **with `previous`** (an interactive drag) unlimited, i.e. the edge acts as a wall that holds the item at the edge
     while the pointer pushes through; **without `previous`** (server, AI, new items, loads) at most `MAGNET_RANGE`, or `HINT_NUDGE_MAX`
     when `observedBaseY` chose `H`. An unreachable fit or an exceeded budget -> `BLOCKED_STRADDLE` (below).
   - Reason after a successful slide: `SNAPPED_TO_EDGE` with `edge`.
4. **Safety check on every position the function changed** (steps 2 magnet, 3 slide): the moved footprint must be inside `floorPolygon`
   (`footprintInsidePolygon`) and, unless `ignoreStructures`, overlap no `structureCorners` outline (`convexPolygonsOverlap`). Otherwise
   discard the move: `BLOCKED_WALL` (room outline) or `BLOCKED_COLUMN` (a structure; hanging walls (`isHangingWall`) are not floor obstacles,
   as `structureFaces` excludes them).
5. **BLOCKED_\*** returns the **input position unchanged**, `levelId` and `y` of the hold level `H` (the lower of the straddled levels
   when none is preferred: lowest elevation, ties by lexical area id), so nothing is lifted or buried; the editor then shows today's red
   STEP_STRADDLE state (§10).

Rules that hold for every branch: a position the function does **not** change is never judged for walls or columns (legacy overlap B5:
an older design that already overlaps a column must stay put; the validator owns that report). The function never returns a **changed**
position outside the room or inside a column or interior wall. Output numbers are rounded to 1e-6.

## 4. Interaction with existing snapping (order inside the editor and engine callers)

Wall/column rules first, level rule last, because a level move is the only one that can be refused:
1. `staysOnLegacyOverlap` early return (unchanged, `editor.store.ts:1637`).
2. `snapFootprintToWalls` when `snap` (unchanged, 12 cm, walls and `structureFaces`).
3. `clampClearOfStructures` / `clampFootprintClear` (unchanged: room, columns, interior walls, collide-and-slide from `from`).
4. **`resolveFloorPlacement`** (new) with `attract: snap`, `previous` from the drag (§7 row 3), `ignoreStructures: rug`.
   On `BLOCKED_WALL/COLUMN/STRADDLE` the store keeps the position from step 3 and uses `y` of the result.
A magnet shift of step 4 can re-open a gap to a wall (< 3 cm); that is allowed (never an overlap, step 4 of §3.3 checks it). Corner at
a step edge meeting a wall: both flush, nothing overlaps, test C1.
Wall-covered riser stretches are not magnet edges (already removed by `stepEdges`); the wall itself holds the item there.

## 5. Level index, caching, budget

`levelIndex(room)`: built once per room revision and memoised in a `WeakMap` keyed on the `raisedAreas` array identity (+ `floorPolygon`
and `structures` identity), like `validateMemo` (verified `raisedAreas.ts:~215`) and `cachedTriangles` (`areaRegion.ts:91`). Content per area:
`{id, elevation, region (outline CCW, holes CW), bbox (regionBox), edges (stepEdges slice with edge index), triangles}`, areas sorted by list
order; structure outlines (`structureCorners`) and walls (`wallsOf`) precomputed. (unverified: that the store keeps `room.raisedAreas`
referentially stable between pointer moves; if not, key on `JSON` revision of the room like the 8a draft memo, l.368 of `DimensionsTab`.)
Per call: bbox prefilter of the footprint grown by `MAGNET_RANGE + max(width, depth)` (only the areas it can touch), then the exact tests.
**Budget:** <= 0.3 ms typical, <= 2 ms worst case (32 areas, 8 holes each, concave) in Node on a 2023 laptop, and called at most once per
pointer move (the store already rAF-throttles drags: unverified); measured by a benchmark test (`floorPlacement.bench.test.ts`, soft
threshold 5 ms in CI), plus the phone budget of LV-8 §5 (30 fps with 32 + 64 areas).
Room without areas: constant time. No allocation of the index per call.

## 6. Items with their own mount type, and sets

| Case | Rule | Evidence |
|---|---|---|
| FLOOR items | this function | validator tests only FLOOR (`validation.ts:699`) |
| WALL, CEILING | not touched (`anchor !== 'FLOOR'`); their `y` stays the mount rules' | same line; `pinnedHeight`, `defaultWallMountHeight` |
| SURFACE guests | not touched; carried with their host (`carried`, `compositions.ts:1311+`) | `editor.store.ts:4915` branch |
| Rugs | same level rule as everything else (no STEP_STRADDLE exception exists); only `ignoreStructures` | `validation.ts:839`, `editor.store.ts:1578` |
| Fixed-height / pinned floor items (spots, curtains: WALL/CEILING) | n/a | `pinnedY` |
| Run modules (kitchen runs) | **not changed in 8h**: poses come from `deriveRuns` (`runs/layout.ts:70`); a run across a step keeps reporting STEP_STRADDLE (e2e expects it) | `kitchen-runs.e2e.ts:358` |
| Modular set (`compositionId`) | **the set is one unit**: `clampComposition` calls the function with `parts` = every member's footprint and `footprint` = bounding rect; all members must fit ONE level (`levelId` shared); the magnet/slide translation is rigid (the set's `dx, dz`); member `y` stays `floorElevationAt` per member (all equal on one level). An L-shaped set is tested exactly (parts), moved by the bounding rect's edge gaps (conservative). A set that cannot fit one level keeps today's `COMPOSITION_UNEVEN_FLOOR` warning (`compositions.ts:1084`) | `compositions.ts:1355` |
| Items on a ring's inner level | fit the level inside the hole | §3.2 |
| Scanned (captured) objects | not placed by this function | n/a |
| Items allowed to straddle by design | **none exist**; adding one is a separate decision (rule would need a product flag) | grep above |

## 7. Call sites: exact replacement (apps and packages, non-test, `grep` of `floorElevationAt|ceilingElevationAt|STEP_STRADDLE`)

| # | file:line | today | 8h |
|---|---|---|---|
| 1 | `editor.store.ts:1654` end of `settleOnFloor` | `floorElevationAt(room, clamped.cx, clamped.cz)` | `resolveFloorPlacement` after the clamp (§4); `previous` = the drag's `levelId` (below) or `levelOfFootprint` of the item's current pose; returns `{x,y,z}` from `position`/`y` |
| 2 | `editor.store.ts:1632` composition member | `floorElevationAt` | unchanged: group members are placed by the group (`clampComposition`) |
| 3 | `editor.store.ts:1638` legacy overlap early return | `floorElevationAt` | unchanged (position does not move) |
| 4 | `editor.store.ts:1738` `standOnFloor` arg y | `floorElevationAt` (then overwritten at 1654) | unchanged value, overwritten by row 1 |
| 5 | `editor.store.ts:3128` replace product, FLOOR y | `floorElevationAt(room,x,z)` | `resolveFloorPlacement` (new footprint, `previous` = old pose level, no attract) |
| 6 | `editor.store.ts:4573` `addItem` (new FLOOR item) | `floorElevationAt(room,cx,cz)` | `resolveFloorPlacement` (`attract: true`, no `previous`) |
| 7 | `editor.store.ts:4726` `addBundle` member | `floorElevationAt(room,mx,mz)` + `offsetY` | per member, `attract: false`, no `previous`; a blocked member keeps its place and shows the red state (bundles are not sets) |
| 8 | `editor.store.ts:4946` `moveItem`, product unknown | `floorElevationAt` | unchanged (no size known) |
| 9 | `buildPlacedItem.ts:110` | `floorElevationAt(room,cx,cz)` | `resolveFloorPlacement` after `clampFootprintClear` (`attract: true`) |
| 10 | `PlacedItemMesh.tsx:1744-1750` drag plane | `room.raisedAreas[0]?.elevation` + `floorElevationAt(...) === elevation` | **bug fix**: plane height = the dragged item's current `y` (+ grab height); no raised-hit test; the level is carried in `dragLevel` (below) |
| 11 | `PlacedItemMesh.tsx:575`, `editor.store.ts:1779`, `captureChecks.ts:184/286/345`, `curtainRails.ts`, `mountRules.ts`, `structures.ts:365`, `ceilingSurface.ts` | ceiling reads | unchanged |
| 12 | `WalkthroughRig.tsx:65,260`, `elevation.ts:130`, `validation.ts:632,1336`, `ceilingFit.ts:68/128/200`, `ceilingCheck.ts:85` (`settleFloorItems`), `compositions.ts:1437,1452` | passive height reads (load, room edit, eye height, validation) | unchanged: a load or room edit must never move an item (`clampComposition` doc, `compositions.ts:1303`); a straddling item stays and is reported |
| 13 | `layout/candidates.ts:627, 651, 687` (wall candidates, post-snap y, free-floor samples) | `floorElevationAt` | `resolveFloorPlacement` (strict, no `previous`, no attract); a `BLOCKED_STRADDLE` candidate is still dropped by the solver (`STEP_STRADDLE` in `SPACE_CODES`, `solve.ts:104`). l.564 (`inFront` read) unchanged |
| 14 | `compositions.ts:1355` `clampComposition` | wall snap + clamp | add the `parts` call after the clamp (§6) |
| 15 | `apps/mobile/src/capture/structures.ts:153`, `levels.ts:107` | scan-time reads | unchanged |
| 16 | `validation.ts:700` | STEP_STRADDLE | unchanged; stays the judge |

`dragLevel`: set in `setDragging(true)` from `levelOfFootprint` of the selected item, cleared on release, **transient store state, never
saved** (no schema change); every `moveItem` mid-drag passes it as `previous` and writes back `result.levelId`. Outside a drag (arrow nudge,
toolbar, duplicate l.2419) `previous` is derived from the item's current pose.
Rotate, resize and dimension edits that change a FLOOR footprint do not end in `settleOnFloor` today (callers of `settleOnFloor`: l.1734,
2419, 4945; unverified for rotation): step 3 of the work list audits them and routes the footprint change through the function with `previous`
(hold = slide off the edge) or leaves the validator's red state; the spec keeps the item unmoved on rotation if unsure.
Net editor-store diff: one function body (`settleOnFloor`), three expressions (rows 5-7), `setDragging` + one field; about 60 lines. Needs RoomPlan and M9 review.

## 8. Determinism and purity

No store, no clock, no `Math.random`, no module-level mutable state except the `WeakMap` (keyed on input identity, content-addressed; a
cache hit and a miss return the same value, tested). Inputs are never mutated (tests freeze them). Iteration order = array order; ties
(equal gap, equal elevation) broken by lexical `id`. Same input -> deep-equal output in browser (Hermes not involved: web editor / WebView)
and Node (the matcher worker). Only `@keyif/scene-schema` types and scene-engine helpers are imported (no DOM, no three).

## 9. M9 P1c auto-apply contract

`applyAiProposal` (`editor.store.ts:3721`) does not call a height function itself: `mergeAiProposal` (`ai/mergeProposal.ts`, no
`floorElevationAt`: verified by grep) copies the proposal's poses (l.131), then `validateEditorScene` gates (`newBlockIssues`, so a
straddle = `editor.ai.blocked`). Contract: (1) **the matcher worker calls `resolveFloorPlacement` before it proposes** a FLOOR item, with
`{room, footprint, observedBaseY}` and **no** `previous`, `attract: false`; (2) it writes `position` and `y` from the result, never its own y;
(3) `BLOCKED_*` -> the item is not auto-applied (stays a suggestion with reason code, never moved or lifted); `SNAPPED_TO_EDGE` is allowed
only within the strict budget (3 cm, 5 cm with hint); (4) `applyAiProposal` needs **no change** in 8h: its `STEP_STRADDLE` gate stays the
safety net for a stale or buggy proposal; the client re-checks `levelOfFootprint` equals the proposed level (optional, M9's call). The
function is exported from `@keyif/scene-engine`, same code on server and client; the room passed is the room revision of the proposal
(M9 owns the revision check). (unverified: M9's matcher wiring and run record; M9 confirms `STEPPED_DOWN`, the hint nudge and the budgets.)

## 10. UX feedback (step 3)

Store: `placementHint: {kind:'magnet'|'stepped'|'blocked', edge?: {sourceId, index}, seq} | null`, set from the result during a drag
(`SNAPPED_TO_EDGE` -> `magnet`, `STEPPED_*` -> `stepped`, `BLOCKED_STRADDLE` -> `blocked`), cleared on release. Render: the edge segment
(`stepEdges[index]`) as a 3 px line in the accent colour while magneted (2D plan and 3D, one `<Line>` in `RoomShell` next to the riser
meshes; 44 pt hit areas are not needed), a 200 ms flash on `stepped`, and the item outline red on `blocked` plus the existing
`STEP_STRADDLE` message (`DimensionsTab.tsx:92` key `reasonStep`) and the placement notice mechanism (`placementNotice`). Light haptic on the phone
at `stepped` (optional, owner's call). All new strings in tr/en (`editor.placement.*`).

## 11. Tests (`packages/scene-engine/src/floorPlacement.test.ts`, vitest, same style as `raisedAreas.test.ts`)

Property tests (fast-check or a seeded generator, 500 cases each, fixed seed), over random rectangles/L-rooms with 0-6 areas incl. rings
(1-3 holes), bands, diagonal polygons, two areas sharing an edge, and random footprints/rotations:
- P1 **idempotence:** `r2 = resolve({..., footprint at r1.position, previous:{levelId:r1.levelId}})` has `r2.position == r1.position`, `r2.levelId == r1.levelId`, same `y`.
- P2 **no straddle:** for every non-BLOCKED result, no level but `r.levelId` overlaps the moved footprint beyond `EDGE_TOL`, and `footprintTouchesBothLevels` is false at `r.position`.
- P3 **never inside a wall/column:** for every result whose `position != input`, footprint inside `floorPolygon` and clear of structures (unless `ignoreStructures`).
- P4 **BLOCKED returns input:** `position` equals the input exactly, `y` equals the level's elevation.
- P5 **hysteresis stability:** a footprint swept in 1 cm steps across an edge back and forth: `levelId` changes only when the raw footprint fits fully on the other level; two sweeps give the same sequence; no flip-flop in the straddle zone.
- P6 **determinism / purity:** frozen inputs, shuffled area list order (ties by id) gives the same output; WeakMap hit == miss.
- P7 **legacy overlap:** an input already overlapping a column with no move needed returns unchanged and not `BLOCKED_COLUMN`.
- P8 **consistency with the validator:** `footprintTouchesBothLevels` equals "no level fits" (§3.2).
Fixed cases: A1 flat room (`FLAT`); A2 single step, item flush then pushed 1 cm / 10 cm / past -> held, held, `STEPPED_UP`; A3 push up refused (upper too small for the footprint) -> stays held, never `STEPPED_UP`; A4 step down; A5 ring: item in the hole fits the floor, item on the ring band fits the ring level, item over the hole edge held; A6 band step with three levels (0 / 0.15 / 0.30) up and down in sequence, shared edge uses `yLow`; A7 diagonal edge, rotated footprint; A8 `observedBaseY` 0.15 +/- 0.05 chooses the podium when it fits, a 0.5 m hint is ignored; A9 `BLOCKED_STRADDLE` without `previous` beyond 3 cm; A10 `BLOCKED_WALL` (item between a wall and a riser, 1 cm too narrow) and `BLOCKED_COLUMN`; A11 rug with `ignoreStructures`; A12 composition `parts` L-shape on a podium, one level; A13 two areas of equal height, disjoint; A14 corner of edge and wall (C1).
Store tests (`editor.store.test.ts`): drag across an edge in 1 cm moves -> one undo entry, level sequence; `addItem`, `addBundle`, replace on a podium; `dragLevel` never in the saved scene (golden JSON). Web e2e (`placement-and-view.spec.ts` pattern): drag a sofa against a podium edge and push it up. `layout/candidates` snapshot tests re-run (positions may change by <= 3 cm: update goldens on purpose).

## 12. Owner retest list (after step 2; web and phone editor)

1. Room with one raised floor: drag a wardrobe toward the edge: it stops at the edge (wall-like) and lines up flush on release (3 cm). It never hangs half over the step.
2. Keep pushing: it climbs onto the raised floor only when it fits fully; with a wardrobe deeper than the raised part it never climbs.
3. Drag it back down the other way: same.
4. Move it along the edge: it slides without jitter; at the edge-to-wall corner it sits in the corner.
5. Two or three steps (0 / 15 / 30 cm), a ring with a lower middle, a diagonal step: repeat 1-3 on each; a sofa in the lower middle of a ring.
6. A rug at the edge; a modular set (L-shape) at the edge; a bundle added near the edge.
7. Add an item by tapping the catalogue (it lands where free; on a podium it stands on it).
8. Undo after a climb: one step back, position and height together.
9. Phone: drag at 32 raised areas stays smooth (>= 30 fps); the pointer does not jump when the item climbs (parallax at the new plane height).
10. AI "arrange" and a scanned room with a podium (when M9 P1c lands): a scanned sofa on the podium stays on it.
11. A design saved before 8h: opens unchanged, nothing moves (straddlers stay and show the red message).

## 13. Ordered work

1. **Engine:** `floorPlacement.ts` + two exports in `raisedAreas.ts` (`footprintFullyOnArea/OffArea`, `EDGE_TOL`) + index memo + tests P1-P8, A1-A14 + benchmark. No behaviour change anywhere else. Gate: architect review and RoomPlan/M9 sign-off of this spec first.
2. **Call-site switch** (§7 rows 1, 5, 6, 7, 9, 10, 13, 14) in small commits: engine callers (`candidates`, `clampComposition`) first, then the web store (`settleOnFloor`, `dragLevel`), then `PlacedItemMesh` (plane fix). Rotation/resize audit (§7 note). RoomPlan and M9 review the store/mesh diff. Then owner retest 1-8, 11.
3. **UX feedback** (§10): `placementHint`, edge line, red state, strings; owner retest 9.
4. **M9 P1c** wiring on their side (§9); retest 10.

## 14. Open items (decisions needed or unverified)

- Owner/RoomPlan/M9: confirm 3 cm magnet range, `STEPPED_DOWN`, the 5 cm hint nudge, "set = one level".
- Unverified: referential stability of `room.raisedAreas` between moves; rAF throttle of drag; rotate/resize routes; phone frame rate; M9 wiring; `roomCaptureFingerprint` unaffected (no stored field added).
- Not in 8h: raised areas on stairs/slopes (`FloorSpan` STAIR/SLOPE have no source yet), items on stairs; walkthrough collision against risers.
