# LV-8h — Raised edge as placement boundary: `resolveFloorPlacement` (spec)

Status: spec rev 1, 2026-11-14. Not approved for coding. Needs the architect review of this window, then **sign-off from
RoomPlan (editor store owner) and M9 (P1c caller)** on §3, §7 and §9 before the call-site switch (work step 2). Step 1 (engine only, no behaviour change) needs no sign-off. 8h lands after 8a is merged (it reads 8a's areas model). Builds on LV-8-plan §7 / §4b-6 and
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
  from?: Vec2;                               // the item's position before this move (editor: `item.position`); decides which side of an edge it came from
  previous?: { levelId: string | null };     // level the item stood on before this call (area id, null = room floor; never an index)
  observedBaseY?: number;                    // metres above the room floor where the scan saw it (M9 hint)
  attract?: boolean;                         // edge attraction within MAGNET_RANGE (drop / explicit); default false. The edge HOLD (clamp) is always on
  slideBudget?: number;                      // metres a straddling input may be moved to fit; default: previous||from ? Infinity : 0 (§3.3)
  ignoreStructures?: boolean;                // rugs: only the room outline blocks (same exemption as STRUCTURE_COLLISION)
}
export type FloorPlacementReason =
  | 'FLAT' | 'ON_LEVEL' | 'SNAPPED_TO_EDGE' | 'STEPPED_UP' | 'STEPPED_DOWN'   // STEPPED_DOWN is new (M9 to confirm)
  | 'BLOCKED_STRADDLE' | 'BLOCKED_WALL' | 'BLOCKED_COLUMN';
export interface FloorPlacement {
  y: number; position: Vec2;                 // position = the centre [cx, cz] (equals the input unless moved)
  levelId: string | null;
  reason: FloorPlacementReason;
  edge?: { areaId: string; ring: number; index: number };  // the area-ring edge held / magneted to (UI highlight, §10); ring 0 = outline, 1+ = holes
}
export function resolveFloorPlacement(input: FloorPlacementInput): FloorPlacement;
export function levelOfFootprint(room: ..., footprint: Footprint): { levelId: string | null; y: number }; // helper: fully fits -> that level, else the centre's level
```

`levelId` is the raised area's `id` or `null`. `y` = that level's elevation (the area's `elevation`; 0 for null). Two disjoint areas at one
height are two levels.

### 3.1 Constants (all in one exported `FLOOR_PLACEMENT` object, each with a test)
`EDGE_TOL = 0.002` (the existing straddle tolerance, exported from `raisedAreas.ts`), `MAGNET_RANGE = 0.03` (3 cm, decided: a riser is not
a wall, 12 cm would make the edge sticky and rob the owner of the "pushed further" feel), `FLUSH_INSET = 0.0005` (= `SNAP_INSET`),
`HINT_BAND = 0.05` (M9). No iteration constant: §3.3 has no loops.

### 3.2 Exact "fits fully" tests: the validator's own predicate, by construction
`straddlesArea(corners, area)` (`raisedAreas.ts:547`) is split, with no change of meaning, into two exported helpers:
`notWhollyOn(corners, area)` (its first half: a corner outside beyond 2 mm, or a ring vertex inside the footprint beyond 2 mm; for
rectangles the 2 mm `wholly` test) and `reachesInto(corners, area)` (its second half: the footprint reaches deeper than 2 mm into the
region; for rectangles the 2 mm **core** intersection, for polygons/rings the `intersectionVertices` + strip-area tests), so that
`straddlesArea = notWhollyOn && reachesInto` (the polygon/hole paths already have this shape; the rectangle path is refactored
mechanically). Then:
- `fullyOn(P, A) = !notWhollyOn(P, A)`; `fullyOff(P, A) = !reachesInto(P, A)`.
- Fits level `A`: `fullyOn(P, A)`. Fits the room floor (`null`): `fullyOff(P, A)` for **every** area. A footprint inside a ring's hole fits the floor.
- Straddle = fits no level. Hence `footprintTouchesBothLevels` stays the single source: `footprintTouchesBothLevels(room, fp)` is true iff some area has
  `notWhollyOn && reachesInto`; the new function agrees with it by construction (a golden/property test P8 asserts it on the same inputs;
  there is no "validator is the reference" clause, because there is nothing to disagree). A fit is unique (areas never overlap, 2 mm tolerance),
  except that a footprint on the 2 mm seam of two touching areas fits neither (flagged by the validator) and is a straddle here too.
- Test counter-example kept: a 0.5 x 2 m footprint overlapping a podium by 5 mm along its 2 m side (area-strip tolerance would call it
  off; the validator's 2 mm core test calls it a straddle; so does this spec).

### 3.3 Algorithm (pure; steps in order, first match returns)
0. Index (§5). No areas: `{y:0, position, levelId:null, reason:'FLAT'}`.
1. `X` = fitting level at the input position, if any.
2. **X exists.** If `previous` is given and `X !== previous.levelId`: reason `STEPPED_UP` (`y_X > y_prev`) or `STEPPED_DOWN`. Else `ON_LEVEL`.
   (The footprint reached a fully free position on the other side: B2 rule, no tunnelling check needed.) If `attract` and some step edge of
   level `X` (edge whose low/high side carries `X`, from `stepEdges`) has a clear gap `0 < g ≤ MAGNET_RANGE` to the footprint (projection of
   `wallProjection`'s kind: along-overlap required, gap along the edge normal pointing into `X`), translate by `g − FLUSH_INSET`
   along the normal, nearest edge first, re-check after each (as `snapFootprintToWalls`), result `SNAPPED_TO_EDGE` with `edge`.
3. **No level fits (straddle).** `H` = hold level: `previous.levelId` when it still exists in the index (a missing id: treat as absent), else
   the level at `from` (`levelAtPoint`, the same rule as `floorElevationAt`), else at the centre of the input. `observedBaseY` given and a
   level `S` with `|y_S − observedBaseY| ≤ HINT_BAND` fully fitting at the input: that is step 2 already (§9); it never moves anything.
   - **One candidate per crossed edge, no loop** (precedent: `clampFootprintClear`'s single sweep with `from`, `structureClamp.ts:~74-90`, "no
     tunnelling, no jump to its far face"). For every ring edge of every area that the footprint crosses and that borders `H` (edges come from the
     area rings, not from `stepEdges`: see §5; this also covers touching areas of equal height, whose seam has no riser but is flagged by
     the validator) compute ONE translation = edge normal pointing into `H` x (penetration depth + `FLUSH_INSET`). Keep the candidates for which
     `fullyOn/Off` holds for `H` at the translated position **and** step 4 passes; take the smallest `|t|`; ties by the edge's `(areaId, ring, index)`.
     None -> `BLOCKED_STRADDLE`. The side of the edge comes from `from` (the item stays on the side it came from), so a podium strip narrower than
     the footprint (two opposing normals) cannot oscillate or teleport: both candidates are tried and only the passing one is valid.
   - **Budget** (`slideBudget`): default `Infinity` when `previous` or `from` is given (an interactive drag: the edge acts as a wall that holds the
     item while the pointer pushes through), else `0` (server, AI, loads: level choice only, no move). A candidate longer than the budget is
     dropped. Callers that want the small automatic slide pass `slideBudget: MAGNET_RANGE` explicitly (new items, row 6/9).
   - Reason after a successful slide: `SNAPPED_TO_EDGE` with `edge`.
   - The magnet of step 2 attracts from the **lower and the upper side alike** (toward the drop on the item's own level; both sides of a riser are "the
     item's level" for the item standing there). It is skipped when the item is already flush (gap <= `FLUSH_INSET + EDGE_TOL`) to a wall or structure
     face that opposes the shift (the corner stays a corner, retest 4): the magnet never beats a wall.
4. **Safety check on every position the function changed** (steps 2 magnet, 3 slide): the moved footprint must be inside `floorPolygon`
   (`footprintInsidePolygon`) and, unless `ignoreStructures`, overlap no `structureCorners` outline (`convexPolygonsOverlap`). Otherwise
   discard the move: `BLOCKED_WALL` (room outline) or `BLOCKED_COLUMN` (a structure; hanging walls (`isHangingWall`) are not floor obstacles,
   as `structureFaces` excludes them).
5. **BLOCKED_\*** returns the **input position unchanged**, `levelId` and `y` of the hold level `H` (the lower of the straddled levels
   when none is preferred: lowest elevation, ties by lexical area id), so nothing is lifted or buried; the editor then shows today's red
   STEP_STRADDLE state (§10).

Rules that hold for every branch: **an unchanged result returns the input values verbatim** (step 0 and every branch that does not move the item: no rounding, no copy of the numbers); only moved coordinates are rounded to 1e-6. A position the function does **not** change is never judged for walls or columns (legacy overlap B5:
an older design that already overlaps a column must stay put; the validator owns that report). The function never returns a **changed**
position outside the room or inside a column or interior wall. With `raisedAreas: []` the result is bit-identical to today's code path (test P0).

## 4. Interaction with existing snapping (order inside the editor and engine callers)

Wall/column rules first, level rule last, because a level move is the only one that can be refused:
1. `staysOnLegacyOverlap` early return (unchanged, `editor.store.ts:1637`).
2. `snapFootprintToWalls` when `snap` (12 cm, walls and `structureFaces`). Its opening-collision context reads `position.y` (`editor.store.ts:1641-1647`, a stale input y): pass the y of the level at the target (`levelOfFootprint(...).y`) instead of the pre-resolution y, otherwise a door/opening height test on a podium uses the wrong level.
3. `clampClearOfStructures` / `clampFootprintClear` (unchanged: room, columns, interior walls, collide-and-slide from `from`).
4. **`resolveFloorPlacement`** (new) with `attract: snap`, `previous` from the drag (§7 `dragLevel`), `from: item.position` (`moveItem` passes `item.position` as `from`, `editor.store.ts:~4945`), `ignoreStructures: rug`.
   On `BLOCKED_WALL/COLUMN/STRADDLE` the store keeps the position from step 3 and uses `y` of the result.
A magnet shift of step 4 can re-open a gap to a wall (< 3 cm); that is allowed (never an overlap, step 4 of §3.3 checks it). Corner at
a step edge meeting a wall: both flush, nothing overlaps, test C1.
Wall-covered riser stretches are not magnet edges (already removed by `stepEdges`); the wall itself holds the item there.

## 5. Level index, caching, budget

`levelIndex(room)`: built once per room revision and memoised in a `WeakMap` keyed on the **`raisedAreas` array identity only** (`room.structures` may be undefined: callers such as `buildPlacedItem.ts:~84` use `?? []`; walls and structure outlines are cheap and read per call from the passed room, or cached in a second `WeakMap` keyed on `floorPolygon`/`structures` when defined), like `validateMemo` (verified `raisedAreas.ts:~215`) and `cachedTriangles` (`areaRegion.ts:91`). Content per area:
`{id, elevation, region (outline CCW, holes CW), bbox (regionBox), edges (every ring edge `{ring, index, a, b, normal}`; **not `stepEdges`**: it has no index, no id of the lower area, and omits equal-height seams: `floorProfile.ts:124-126` "equal levels get none"), triangles}`, areas sorted by list
order; structure outlines (`structureCorners`) and walls (`wallsOf`) precomputed. (unverified: that the store keeps `room.raisedAreas`
referentially stable between pointer moves; if not, key on `JSON` revision of the room like the 8a draft memo, l.368 of `DimensionsTab`.)
Per call: bbox prefilter of the footprint grown by `MAGNET_RANGE + max(width, depth)` (only the areas it can touch), then the exact tests.
**Budget:** <= 0.3 ms typical, <= 2 ms worst case (32 areas, 8 holes each, concave) in Node on a 2023 laptop, and called at most once per
pointer move (the store already rAF-throttles drags: unverified); measured by a benchmark test (`floorPlacement.bench.test.ts`, soft
threshold 5 ms in CI), plus the phone budget of LV-8 §5 (30 fps with 32 + 64 areas).
Room without areas: constant time. No allocation of the index per call. `createLevelIndex(room)` is exported and accepted as `input.index?` for batch callers (the M9 worker resolves many items against one room revision without hitting the WeakMap).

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
| 10 | `PlacedItemMesh.tsx:1744-1750` drag plane | `room.raisedAreas[0]?.elevation` + `floorElevationAt(...) === elevation` | **bug fix, independent, FIRST step (§13)**: plane height = the committed `y` of the dragged item (+ grab height), no raised-hit test. Feedback loop guard: the plane changes only **after** a level change is committed to the store; at that commit `d.offset` is recomputed so the grabbed point stays under the cursor (ray hit at the new plane minus the item's centre); a mesh/store test asserts no flip-flop (§11) |
| 11 | `PlacedItemMesh.tsx:575`, `editor.store.ts:1779`, `captureChecks.ts:184/286/345`, `curtainRails.ts`, `mountRules.ts`, `structures.ts:365`, `ceilingSurface.ts` | ceiling reads | unchanged |
| 12 | `WalkthroughRig.tsx:65,260`, `elevation.ts:130`, `validation.ts:632,1336`, `ceilingFit.ts:68/200` | passive height reads (eye height, validation) | unchanged |
| 12b | writers of `y` by the centre: `ceilingFit.ts:128-129` (`relevelForRoom` ceiling step), `ceilingCheck.ts:85` (`settleFloorItems`), `compositions.ts:1437,1452` (`applyCompositionLayout`, `rederiveCompositionY`), `runs/layout.ts:70` | `floorElevationAt` at the centre | **x/z never move here** (load/room edit must not move an item: `clampComposition` doc, `compositions.ts:1303`). Rule, stated and tested (P9): a straddling item (no level fits) keeps the **lower** straddled level's y; any other item gets `y == floorElevationAt(centre)` = its fitting level's y. Implementation: these call `levelOfFootprint`, not the full function (no position change). Run members (`runs/layout.ts:70`) keep the centre rule and their STEP_STRADDLE report |
| 12c | `compositions.ts:1084` `COMPOSITION_UNEVEN_FLOOR` | levels set / `footprintTouchesBothLevels` | unchanged (the validator's warning) |
| 13 | `layout/candidates.ts:627, 651, 687` (wall candidates, post-snap y, free-floor samples) | `floorElevationAt` | `resolveFloorPlacement` with budget 0 (level only; no `previous`, no `from`, no attract): a straddler stays a straddler and the solver still drops it (`STEP_STRADDLE` in `SPACE_CODES`, `solve.ts:104`), so candidate goldens do not change. l.564 (`inFront` read) unchanged |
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
`{room, footprint, observedBaseY, index}` (`createLevelIndex` once per room revision) and **no** `previous`/`from`, `attract: false`, budget 0; (2) it writes `position` and `y` from the result, never its own y;
(3) `BLOCKED_*` -> the item is not auto-applied (stays a suggestion with reason code, never moved or lifted); no slide happens at budget 0 (a straddling proposal is blocked, not moved); (4) `applyAiProposal` needs **no change** in 8h: its `STEP_STRADDLE` gate stays the
safety net for a stale or buggy proposal; the client re-checks `levelOfFootprint` equals the proposed level (optional, M9's call). The
function is exported from `@keyif/scene-engine`, same code on server and client; the room passed is the room revision of the proposal
(M9 owns the revision check). `observedBaseY` follows plan §4b-6: it only **prefers** a level when the footprint fits fully on it and `|observedBaseY − levelY| ≤ 5 cm`; it never moves the item (no 5 cm slide; a slide would be M9's call and a separate spec). (unverified: M9's matcher wiring and run record; M9 confirms `STEPPED_DOWN` and the budgets.)

## 10. UX feedback (step 3)

Store: `placementHint: {kind:'magnet'|'stepped'|'blocked', edge?: {sourceId, index}, seq} | null`, set from the result during a drag
(`SNAPPED_TO_EDGE` -> `magnet`, `STEPPED_*` -> `stepped`, `BLOCKED_STRADDLE` -> `blocked`), cleared on release. Render: the edge segment
(`stepEdges[index]`) as a 3 px line in the accent colour while magneted (2D plan and 3D, one `<Line>` in `RoomShell` next to the riser
meshes; 44 pt hit areas are not needed), a 200 ms flash on `stepped`, and the item outline red on `blocked` plus the existing
`STEP_STRADDLE` message (`DimensionsTab.tsx:92` key `reasonStep`) and the placement notice mechanism (`placementNotice`). Light haptic on the phone
at `stepped` (optional, owner's call). All new strings in tr/en (`editor.placement.*`).

## 11. Tests (`packages/scene-engine/src/floorPlacement.test.ts`, vitest, same style as `raisedAreas.test.ts`)

Property tests (`fast-check` is **not** a dependency of any package.json in the worktree: seeded generators, 500 cases each, fixed seed), over random rectangles/L-rooms with 0-6 areas incl. rings
(1-3 holes), bands, diagonal polygons, two areas sharing an edge, and random footprints/rotations:
- P0 **identity without areas:** for random inputs with `raisedAreas: []` the new function equals the old code path (`floorElevationAt` = 0, centre unchanged) bit for bit, and every unchanged branch returns input numbers verbatim (`Object.is`).
- P1 **idempotence:** `r2 = resolve({..., footprint at r1.position, previous:{levelId:r1.levelId}})` has `r2.position == r1.position`, `r2.levelId == r1.levelId`, same `y`.
- P2 **no straddle:** for every non-BLOCKED result, no level but `r.levelId` overlaps the moved footprint beyond `EDGE_TOL`, and `footprintTouchesBothLevels` is false at `r.position`.
- P3 **never inside a wall/column:** for every result whose `position != input`, footprint inside `floorPolygon` and clear of structures (unless `ignoreStructures`).
- P4 **BLOCKED returns input:** `position` equals the input exactly, `y` equals the level's elevation.
- P5 **hysteresis stability:** a footprint swept in 1 cm steps across an edge back and forth: `levelId` changes only when the raw footprint fits fully on the other level; two sweeps give the same sequence; no flip-flop in the straddle zone.
- P6 **determinism / purity:** frozen inputs, shuffled area list order (ties by id) gives the same output; WeakMap hit == miss.
- P7 **legacy overlap:** an input already overlapping a column with no move needed returns unchanged and not `BLOCKED_COLUMN`.
- P8 **consistency with the validator:** `footprintTouchesBothLevels` equals "no level fits" (§3.2), including the 0.5 x 2 m footprint overlapping a podium by 5 mm along its 2 m side.
- P9 **relevel writers:** `settleFloorItems` / `relevelForRoom` / `applyCompositionLayout`: a straddler keeps the lower level's y, everything else `y == floorElevationAt(centre)`; x/z untouched.
- P10 **distance bound:** without `previous`/`from` (budget 0) `|result.position − input.position| = 0`; with `slideBudget: b`, `<= b`.
Fixed cases: A1 flat room (`FLAT`); A2 single step, item flush then pushed 1 cm / 10 cm / past -> held, held, `STEPPED_UP`; A3 push up refused (upper too small for the footprint) -> stays held, never `STEPPED_UP`; A4 step down; A5 ring: item in the hole fits the floor, item on the ring band fits the ring level, item over the hole edge held; A6 band step with three levels (0 / 0.15 / 0.30) up and down in sequence, shared edge uses `yLow`; A7 diagonal edge, rotated footprint; A8 `observedBaseY` 0.15 +/- 0.05 chooses the podium when it fits, a 0.5 m hint is ignored; A9 `BLOCKED_STRADDLE` without `previous` beyond 3 cm; A10 `BLOCKED_WALL` (item between a wall and a riser, 1 cm too narrow) and `BLOCKED_COLUMN`; A11 rug with `ignoreStructures`; A12 composition `parts` L-shape on a podium, one level; A13 two areas of equal height, disjoint; A14 corner of edge and wall (C1); A15 concave notch in a polygon area; A16 ring hole bigger than the footprint; A17 podium strip narrower than the footprint (two opposing normals: no oscillation, no teleport, `from` decides, or `BLOCKED_STRADDLE`); A18 touching equal-height areas (seam, no riser); A19 missing `previous.levelId` -> treated as absent; A20 magnet skipped against an opposing wall (corner stays a corner); A21 magnet from the upper side.
Store tests (`editor.store.test.ts`): drag across an edge in 1 cm moves -> one undo entry, level sequence; `addItem`, `addBundle`, replace on a podium; `dragLevel` never in the saved scene (golden JSON). Mesh/store test: a drag that climbs a step recomputes `d.offset` and the plane after the commit, with no flip-flop between two levels over 50 consecutive pointer moves. Web e2e (`placement-and-view.spec.ts` pattern): drag a sofa against a podium edge and push it up. `layout/candidates` snapshot tests re-run (positions may change by <= 3 cm: update goldens on purpose).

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

1. **Independent bug fix first:** `PlacedItemMesh.tsx:1744` drag plane (`raisedAreas[0]`) with the offset/plane guard of §7 row 10 and its test; no engine change, ships on its own.
2. **Engine:** `floorPlacement.ts` + `notWhollyOn/reachesInto` split and `EDGE_TOL` export in `raisedAreas.ts` + `createLevelIndex` + tests P0-P10, A1-A21 + benchmark. No behaviour change anywhere else; no sign-off needed. Lands after 8a merges.
3. **Call-site switch** (§7 rows 1, 5, 6, 7, 9, 12b, 13, 14; gated on RoomPlan and M9 sign-off) in small commits: engine callers (`candidates` budget 0, `clampComposition`, relevel writers) first, then the web store (`settleOnFloor`, `dragLevel`). Rotation/resize audit (§7 note). RoomPlan and M9 review the store/mesh diff. Then owner retest 1-8, 11.
4. **UX feedback** (§10): `placementHint`, edge line, red state, strings; owner retest 9.
5. **M9 P1c** wiring on their side (§9); retest 10.

## 14. Open items (decisions needed or unverified)

- Owner/RoomPlan/M9: confirm 3 cm magnet range, `STEPPED_DOWN`, "set = one level".
- Unverified: referential stability of `room.raisedAreas` between moves; rAF throttle of drag; rotate/resize routes; phone frame rate; M9 wiring; `roomCaptureFingerprint` unaffected (no stored field added).
- Not in 8h: raised areas on stairs/slopes (`FloorSpan` STAIR/SLOPE have no source yet), items on stairs; walkthrough collision against risers.

## 16. Conditions for the call-site switch (M9 sign-off as consumer, 2026-11-14)

1. Zero raised areas stays **byte-identical** at every switched call site: the P0 differential test runs for each
   switched call site in CI, not only for the function.
2. **No relevel writer moves existing placed items silently.** `ceilingFit.ts` (`relevelForRoom`), `ceilingCheck.ts`
   (`settleFloorItems`) and any load-time pass are NOT switched to write the new result: they keep today's behaviour,
   and where the new function would give a different level for a saved item they REPORT it (a note), they do not
   write (owner rule: never change existing items without approval). This replaces the "relevel rule" of §15 for
   saved designs; the rule applies to items the user moves in the editor.
3. Budget-0 paths (AI layout candidates `layout/candidates.ts`, `runs/layout.ts`, modular `compositions.ts`) must not
   newly reject placements in rooms without raised areas.
4. Owners to ask before the switch: editor store and `buildPlacedItem.ts` (editor owner), `layout/candidates.ts` and
   `runs/layout.ts` (the AI window), `compositions.ts` (the modular window). RoomPlan and M9 are consumers, not owners.

## 17. Step 3 as implemented (2026-11-14) and what stays open

Switched: `settleOnFloor` (row 1; moves keep `previous`/`from` = the item's committed pose, no `dragLevel` state; duplicates are a
level-only call, budget 0, because `from` would give an infinite slide toward the original), replace (5), `addItem` (6),
`addBundle` (7), `buildPlacedItem` (9), `layout/candidates.ts` (13, budget 0, one memoised index per room revision; a flat room
returns before any footprint or index is built). A room without raised areas takes the old code path at every switched site.
`placementHint` is store state only (cleared on release, cancel, drag start, load and the configurator open).

Decisions that refine the text above:
- (a) A captured/replaced scanned object (`buildPlacedItem`) that fits no level keeps the centre rule (`floorElevationAt`); the
  validator reports STEP_STRADDLE. The "lowest straddled level" rule applies only to new items (rows 6, 7) and to drag holds. This
  replaces any BLOCKED_STRADDLE wording for `buildPlacedItem`.
- (b) Row 7: a blocked bundle member gets the lowest level's y on add, while the centre-rule relevel writers (not switched, §16.2)
  lift it on the next relevel; red (STEP_STRADDLE) either way. `relevelDiffs(room, items, dims)` reports such items; no UI yet.
- (c) NIT: the snap's opening-height test uses the level of the PRE-snap footprint (only with raised areas), not the final level;
  the snap moves at most 12 cm, so the two differ only for an item snapped across a riser. Documented, not implemented.

Still open for the owners: `runs/layout.ts` (keeps the centre rule, §6), `compositions.ts` 1084/1437/1452 and `clampComposition`
`parts` (row 14), the composition-member drag in `editor.store.ts` (~1678, row 2), the `placementHint` render (edge line, flash, red
outline, strings), and a relevel-diff note in the UI.
