# P3-7 S11 — Walking in villas

Status: build spec, rev 1 (2026-11-16), for architect review. Slice S11 of [P3-7-home-wide-design.md](P3-7-home-wide-design.md) (Rev 3, §7.3 portal rules, "Editor team answers").
Owner: 2026-11-04 "Navigation: zoom in, building -> flat -> room or villa -> floor -> room. Walking is only for villas." (vision §9 decision 8, P3-00-vision.md:228-233);
2026-11-16 "Villada yürüme olsun": a villa is walked room to room and up the stairs; flats keep zoom.
Everything below was read from code at branch `feature/p3-next`; nothing was run (§12). Line numbers are of that tree.

## 0. Verdict

Build the walk **entirely in the home views**, with **zero edits under `apps/web/src/editor/**`**. The editor's own tour ("Odada gez", `cameraMode === 'WALKTHROUGH'`) is
single-room and welded to `editor.store`, but its building blocks split cleanly into three kinds:
(a) pure engine helpers already in `@keyif/scene-engine` (reuse as-is), (b) editor files that import only `@keyif/scene-engine`/React and no store (import read-only, §4),
(c) store-bound files (not reused). The new work is a **pure multi-room walk engine** (`packages/scene-engine/src/homeWalk.ts`), a **walk scene** (`apps/web/src/rooms/HomeWalk*.tsx`),
and a small API field that tells the web whether a home is a unit of a building (§1).

## 1. What "villa" means in data

There is no "villa" concept anywhere in code (grep `villa` over apps and packages: only `VILLAGE` surroundings style and a test name; `surroundings.ts:110` is unrelated).
Definition (owner's words made computable), `isVillaHome(home, inBuilding)` in `packages/scene-engine/src/homeWalk.ts`:
1. **Not a building unit.** `Home.buildingUnit BuildingUnit?` (schema.prisma:1911; `BuildingUnit.homeId` is the primary key, :2034, so a home is a unit of at most one building;
   `kind UnitKind` :1986 defaults FLAT, other kinds SHOP/OFFICE/... also count as "is a unit": any row means not a villa).
2. **>= 2 levels with placed indoor spaces.** `HomeDetail.levels` and `spaces` (`homes.api.ts:75-94`); a space counts when `placed` and `kind !== 'OUTDOOR'`
   (`isOutdoorSpace`, `homeShell.ts:60`); levels distinct by `levelId`.
3. **Connected by a STAIR.** at least one `HomeConnection kind STAIR` (schema.prisma:2153) for which `homeStairs(...)` (`homeStairs.ts:68`) returns `layout !== null`
   (`HomeStair.layout`, :24-43: null when a space/level is missing, both spaces share a level, params invalid or the rise is invalid). A level with no walkable stair is simply not reachable (§6); the home is still a villa if some stair works.
**Gap (verified):** `HomeDetail` carries no building membership (`homes.api.ts:75-94`; the API's `HomeDetailResponse`, schema.d.ts:8217, likewise), and the building mapping lives only in
`apps/api/src/buildings/buildings.service.ts` (`unitViewOf` :223, `addUnit` :447, `buildingUnit.findUnique({where:{homeId}})` :456). Today the web cannot know. S11a adds one additive, optional
field to the home detail and summary reads: `buildingUnit: { buildingId: string; kind: string } | null` (omitted = old API, treated as "unknown": the walk button stays hidden; the capability gate
follows the repo pattern, e.g. `home-contents@1`). One `include` on the existing home read; no migration. This is an API-owner change, not an editor one.
`inBuilding` is not stored: a home removed from a building (`buildings.service.ts` unit delete) becomes a villa again automatically.

## 2. Entry, exit, start position

**Entry (web).** `HomeDetailPage.tsx` renders the overview tab (`OverviewTab`, :574; `<HomeOverview ...>` at :339-344 via lazy import :46) and the set page `HomeDesignPage.tsx:149`.
Both pass a new optional prop `onWalk?: (spaceId?: string) => void` to `HomeOverview` (props at `HomeOverview.tsx:55-91`). When `isVillaHome` and the stage is `level` or `room`, the stage bar shows
**"Gez"** (TR; EN "Walk"). Level stage starts from the level's entrance (below); room stage starts in the focused room. In the `out` stage the button is hidden (no interior to stand in).
Hidden entirely for flats, homes in a building, homes with one level, and when `buildingUnit` is unknown.
**Entry (phone).** The embed `/embed/home/:id` (router.tsx:137) renders the same `HomeOverview` with `onDesign`; the same button appears. Phone entry is slice S11e (after the perf measurement, §9).
**State in the URL**, like the stage (`mergeStageParams`/`parseStageParams` in `overviewStage.ts`, used at `HomeDetailPage.tsx:140,162`): `?walk=1` (+ optional `&at=<spaceId>`); entering pushes a history entry, so
browser back leaves the walk, as for a stage change (HomeDetailPage.tsx:149-163 rule). UNVERIFIED: that `parseStageParams` ignores an unknown `walk` param (read only the call sites).
**Exit.** "Çık" pill (always visible, 44 px target), `Q` and `Esc` (Esc while pointer-locked only pauses, §7), browser back. Exit returns to the stage the walker is in: the walker's room becomes the
focused room (`stage 'room'`, `levelId`, `spaceId` of the current room), so the camera flies back to where the person stood. Room-to-room fly uses `ROOM_TO_ROOM_MS = 450` (`overviewStage.ts:148`).
**Start position** (`homeWalkSpawn`, pure): (1) with `at=spaceId`: that room's `walkthroughSpawn(polygon, openings)` (`walkthrough.ts:95`: just inside the first DOOR, else the bounding-box centre; always valid)
transformed to the home frame; (2) level stage without `at`: the home's entrance = a `HomeConnection` with `spaceBId === null` ("to outside", schema.prisma:2157) on a ground-floor space, else the first
`isEntranceOpening` (`scene-schema` :108-111) of the lowest level's rooms, else the largest room's centre. Eye height `1.6 m` above the surface at the point (editor constant
`WALKTHROUGH_EYE_HEIGHT`, `WalkthroughRig.tsx:31`), capped `ceilingHeight - 0.3` like the editor (:64-66). Initial look = toward the room centre (`walkthrough.ts` `look`).

## 3. The walk engine (pure, `packages/scene-engine/src/homeWalk.ts`, exported from `index.ts`)

The editor's `clampMoveToPolygon(from, to, polygon, margin, obstacles)` (`walkthrough.ts:47`) takes ONE polygon, 2D only. The home walk needs a **walkable region = union of surfaces** with a height per
surface. Design (2.5D, in the HOME frame; all inputs already on `HomeDetail`, the same `DollhouseInput` the dollhouse takes, `homeDollhouse.ts:29`):
```ts
buildHomeWalk(input: DollhouseInput, opts?): HomeWalk       // pure, memoised by the caller on [home.updatedAt]
interface HomeWalk { rooms: WalkRoom[]; portals: WalkPortal[]; stairs: WalkStair[]; levels: {id; elevation}[] }
stepHomeWalk(walk, from: WalkPose, to: Vec2): WalkPose      // pose = {x, z, y, spaceId|null, stairId|null}; never throws, returns `from` when blocked
homeWalkSpawn(walk, {spaceId?}): WalkPose | null
walkVisibleSet(walk, pose, camera): { full: string[]; boxes: string[] }   // §8, the R1-R8 rules
```
- **Room surface.** Room polygon transformed room frame -> home frame with the rotation convention `x' = x cos + z sin, z' = -x sin + z cos`, then translate (`homeShell.ts:770-775` doc of `transformMesh`;
  `DollhouseRoomGeometry.transform`, `homeDollhouse.ts:52-60`). Surface height = `transform.y + floorElevationAt(room, localX, localZ)` (`raisedAreas.ts:502`, handles raised areas).
  Obstacles: `walkObstacles(room.structures)` (`walkInput.ts:116`: columns and full-height interior walls; hanging walls are passable beneath), transformed. Margin `WALK_MARGIN = 0.25` (`walkthrough.ts:10`).
  Unplaced spaces (`placed = false`) and `OUTDOOR` rooms follow §7.3 R6: unplaced never; an `OUTDOOR` space (terrace) IS a surface, with the same rules (open question Q2 for the plot beyond it).
- **Walls.** Walker position must lie inside a surface shrunk by the margin; the space between two rooms (the thick shared body, `SharedWallBody.polygon`, `sharedWalls.ts:65-71`) belongs to no
  surface, so it is solid without any extra collision geometry. Slide-along-wall behaviour is kept: `stepHomeWalk` generalises `clampMoveToPolygon`'s slide over the edge directions of the union.
- **Door portals.** A passage between two rooms is a **corridor quad** that bridges the two margin-shrunk surfaces (overlapping each by >= the margin so a continuous move never leaves the union),
  as wide as the aperture minus 0.1 m each side. Sources, in order: (1) `sharedWalls()` body openings (`sharedWalls.ts:45-52` `SharedOpening {u0,u1,y0,y1}`, absolute `y`; fn `:256`): the quad is the body's
  sub-quad between `u0` and `u1`; (2) `HomeConnection` kind DOOR/OPENING with `stale = false` (`homes.api.ts:64-74`; `openingAId` resolves to room A's `openings[]`): the aperture on A's wall, extended along the
  inward normal to B's polygon when B lies within `SHARED_D_HINT_MAX = 0.5` (`sharedWalls.ts:35`), else NO portal (reported as a diagnostic, never guessed). A DOOR/OPENING counts only when
  `type` is DOOR or OPENING, the sill is <= 0.15 m and the clear height >= 1.8 m; a WINDOW is never a portal. Doors are open voids (no leaf is drawn or animated in v1). The portals the
  doors-on-interior-walls gap (P3-2g-d not built, P3-7 doc §1 "Doors") leaves out simply do not exist yet; the home is walkable only where the scan found them (surfaced as a hint, §10).
- **Entrance (to outside).** `spaceBId = null` connection: a boundary, not a portal: the walker stops at the doorway (open question Q2).
- **Rotated frames.** Every function takes home-frame data after transformation; tests include rooms at 90, 37 and -142 degrees (§11).

## 4. What of the editor's walk is reusable (verified), and how

| Editor file | Content | Verdict |
|---|---|---|
| `scene-engine/walkthrough.ts` (`WALK_MARGIN`, `clampMoveToPolygon`, `walkthroughSpawn`, `insidePolygonWithMargin`); `floorElevationAt` | pure, exported (`index.ts:28`) | reuse as-is; `homeWalk.ts` builds on them |
| `editor/three/walkInput.ts` (118 lines) | key/joystick input resolver `resolveWalkInput` :57, `walkObstacles` :116, `lookTurn`; imports only `@keyif/scene-engine` and `@keyif/scene-schema`; **state in module singletons** (:21-24) | import read-only. Singleton is safe: the editor and the home views are different routes, never mounted together (the editor lives at `/editor/:designId`); `clearWalkInput()` runs on mount and unmount |
| `editor/three/walkLock.ts` (89) | pointer-lock state machine idle/locked/paused/dragLook, `walkExitsOnKey`, `requestWalkLock`; no imports; its selector `[data-walk-lock]` (:134) must be put on the walk Canvas wrapper | import read-only |
| `editor/chrome/WalkthroughControls.tsx` (201) | joystick, turn and run discs; imports only React, lucide, i18n and `walkInput`; keys `editor.walkthrough.*` (`tr.json:3723`) | import read-only; the same i18n keys are reused, new keys only for the button and hints |
| `editor/three/WalkthroughRig.tsx` (276) | the per-frame rig: `useFrame`, pointer-lock, drag-to-look (touch + refused-lock mouse) | **copy the logic into `HomeWalkRig.tsx`**, not importable: it takes a single `RoomDocument` and calls `useEditorStore().exitWalkthrough()` (:116). Documented as a deliberate fork; speeds (1.5 / 3 m/s), turn 100 deg/s, FOV 70, pitch limit 75 deg, damping 10 and 15 stay identical so the two tours feel the same |
| `editor/chrome/Walkthrough.tsx` (180) | pause card, exit pill, hint | **not reusable** (imports `useEditorStore`, :4); `HomeWalkOverlay.tsx` is written new, same behaviour |
| `editor.store.ts` `cameraMode`, `enterWalkthrough` (:686) | store state | not touched, not read |
The header comment of `WalkthroughRig.tsx:88` says "Desktop only - pointer lock has no touch story", but the code does have a touch path (drag-to-look `down/move` :167-196 and the on-screen joystick) and
`walkthrough.spec.ts` drives the tour. So phone controls are **proven by the editor tour**, not new.
**One thing that WOULD touch editor files (not needed for v1):** moving `walkInput.ts`, `walkLock.ts` and `WalkthroughControls.tsx` to a neutral `apps/web/src/walk/` folder (so rooms/ does not import from
`editor/`). Needs the editor team's yes; until then the import crosses the folder read-only, and nothing in `editor/**` changes. Ask E5 (§13).

## 5. Movement model per frame (`HomeWalkRig.tsx`)

Identical to the editor rig except the collision call: `stepHomeWalk(walk, pose, [x + vx*dt, z + vz*dt])` returns the next pose (x, z, surface height `y`, current `spaceId`, `stairId`).
`dt` is clamped to 0.1 s (editor :226). Camera height = `damp(camera.y, pose.y + 1.6 (capped by the room's ceiling - 0.3), 15, dt)` (editor :259-263), so raised floors and stair risers are smoothed
by the same damping; **no head bob** (there is none in the editor either; `grep motion` over `WalkthroughRig.tsx` and `Walkthrough.tsx`: 0 hits), so reduced motion needs no switch, except the room fly-in/out
(`ROOM_TO_ROOM_MS`) which becomes an instant cut under `prefers-reduced-motion`. Pitch comes only from look input and does not affect movement (editor :243).

## 6. Stairs as walkable ramps and level change

Source: `homeStairs(input)` returns one `HomeStair` per STAIR connection (`homeStairs.ts:24-43`: `lowerY`, `upperY`, `layout: StairLayout`, `stairwell: Vec2[][]` home-frame rings of the opening in the upper floor).
`StairLayout` (`stairs.ts:65-93`): `flights[]` (`StairFlight` :44: `start`, `dir`, `perp`, `profile[{u0,u1,y}]`, `treads[]`), `landings[]` (`StairLanding` :60: `polygon`, `y`, kind BOTTOM/MID/FLAT/TOP),
`winders[]` (`stairWinders.ts:20`: convex `polygon` + `y`), `topEdge`, `radial` (spiral/helical, `flights` empty, wedges in `winders`). All in the home frame already (docstring `homeStairs.ts:14-22`).
Walkable pieces per stair: **flight ramps** (rectangle `start + dir*u + perp*v`, `|v| <= params.width/2`, `u` within the flight; `y` = linear interpolation of `profile` at `u`, treating each tread's `y` at its mid-`u`),
**landings** and **winders** (flat polygon at their `y`). Linear interpolation keeps the camera smooth; the damping of §5 does the rest.
**Surface selection by continuity** (this is how level change works; no explicit "teleport"): a position may lie on several surfaces (the lower room, the stair, the upper room). `stepHomeWalk` takes the
candidate whose `y` is within `STEP_UP = 0.45 m` (> one 0.2 m riser plus tolerance; but < any storey height) of the walker's current `y` and is closest to it; none = blocked. Walking up the ramp, `y` rises
continuously; beyond the `topEdge` the upper room's floor (height `upperY`) becomes the closest candidate and `pose.spaceId`/`levelId` switch: the **level change happens by crossing, not by a button**.
The upper room's floor is excluded inside `HomeStair.stairwell` rings (the hole, `STAIRWELL_*` consts in `stairwell.ts:22-41`) so the walker cannot step into the well sideways; the only surface in the hole is the ramp itself,
which makes the stair's footprint edge a wall (the guard, `railings`, is drawn by the dollhouse stair meshes). The lower room's polygon must contain the stair's bottom landing; if the scan put the stair partly outside
the polygon, that part is not entered (diagnostic).
UNVERIFIED geometry facts that S11b must test before relying on them: whether consecutive `treads[].polygon` tile the flight without gaps (so the ramp may be built from `profile` instead of treads), and the
`StairLayout.radial` height model of spirals (ramp by angle from `startAngle`, `walkR`; the wedge `y` is per winder, so spirals step per wedge and rely on damping).
A stair with `RISE_INVALID` or `layout === null` is not a walkable stair; its upper level is reachable only through another stair.

## 7. Controls, pointer lock, accessibility

- **Phone:** left thumb = joystick (move), right-side drag = look (`pointerType 'touch'` drag-to-look, editor :167-196), turn discs and run as in `WalkthroughControls`. **No pointer lock on touch** (the lock request
  is made only on a mouse click; a refused lock falls back to drag-to-look via `walkLock` 'dragLook'). `touch-action: none` on the canvas wrapper; the page behind does not scroll while walking. The home page's
  own gestures (dollhouse orbit) are not mounted while the walk scene is.
- **Desktop:** W/A/S/D and arrows move, Shift runs, Z/C turn without a mouse, R returns to the start, Q leaves, Esc pauses the lock (cursor back; second Esc exits), mouse-look via pointer lock after one click on
  the canvas (keys table `WalkthroughRig.tsx:44-59`). The key guard ignores typing in inputs/menus and any open `role="dialog"` (:112), so the Gez overlay's own dialogs work.
- **Accessibility:** every control is a real `button` with an `aria-label` (existing keys) and a visible focus ring; the whole walk is keyboard-operable; "Çık" is the first focusable element so keyboard users can leave
  at once; announce `aria-live="polite"`: "Mutfak, zemin kat" on every room or level change (use the stage announcer pattern, `HomeDetailPage.tsx:600` `announceRoom`); reduced motion: instant cuts, no fly (§5);
  the 3D canvas itself is not screen-reader accessible (state this in the hint), but a **"Odalar" list** (existing rooms list) stays reachable to jump to a room by `at=`. No flashing content. Colour is not the only
  signal for the stair or the portal rooms (no coloured cue is drawn at all).

## 8. What is drawn, and portal culling (§7.3 of the parent spec)

A new `HomeWalkScene.tsx` (own R3F `Canvas`, **`frameloop="always"`**: `HomeOverview` and `HomeDollhouse` use `frameloop="demand"`, `HomeOverview.tsx:1362`, `HomeDollhouse.tsx:1069`, and a demand loop would not
render a moving camera) replaces the overview canvas while `walk=1`; it is lazy-imported like `HomeOverview` (`HomeDetailPage.tsx:45-46`) so the walk code is a separate chunk and flats never download it.
Geometry comes from `homeDollhouseRooms(input)` (`homeDollhouse.ts:220`) via the exported `buildGeos`/`RoomMesh` (`HomeDollhouse.tsx:57,145`), with walls at FULL height (no low cut) and a ceiling plane per drawn
room (a polygon cap at `ceilingHeight`; the dollhouse has no interior ceilings). Neutral light (hemisphere + one directional, no shadows), the dollhouse materials.
**Rules** (`walkVisibleSet`, pure; this is S7's `homePortals.ts` R1-R8 specialised to a moving camera; if S7 lands first the function delegates to it, if S11b lands first it is moved there later):
R1 the room the walker stands in (F) is drawn fully; R2/R3 rooms behind a portal are drawn when the portal's aperture rectangle intersects the camera frustum (projected-rectangle test), OPENING portals always;
R4 depth 1, plus chains of OPENING portals to depth 2; R5 the other level only when a stair's walkable ramp is in the frustum (stairs of the walker's level, and its upper/lower neighbour room at the stair end);
R6 unplaced spaces never; R7 at most 3 rooms fully drawn (F + the two nearest portal rooms by distance to the camera), other rooms in range are not drawn at all in the walk (a closed house shows nothing
through its walls; this differs from the overview, where R7 uses proxies); R8 the budget below wins. Visibility is toggled with `Object3D.visible`; geometries are built once per `[home.updatedAt]`
(`buildGeos` memo) and kept, never rebuilt per frame; disposal on unmount (the repo rule from `HomeStairsLayer`).
**Contents.** Home page: furniture **boxes** of the current level from `useOverviewContents(home.id, stage, boxesOn)` (`overviewContents.ts:13`; API `GET /homes/:id/contents?levelId=`, cap 400 boxes/level),
drawn through `buildBoxSet` (`homeBoxMeshes.ts:33`) for the visible rooms only; the adjacent level's contents are prefetched when the walker is within 3 m of a stair end. **Set page** (`HomeDesignPage.tsx:99`,
`useHomeDesignContents(setId, level, enabled)`): the same boxes, now showing the set's items (design-item boxes, S1 ETag v2). Boxes are walk-through (no furniture collision, §10). Real GLB models are NOT drawn
in v1 (open question Q3). The contents endpoint answers one level per request; a second query for the neighbouring level is the only new fetch pattern.

## 9. Performance budget and how it is measured

Budgets are **proposed and unmeasured** (parent §7; the vision §4 gate does not exist): web >= 50 fps p50, phone >= 30 fps p10 in the Low Power floor; **visible triangles <= 750k web, <= 250k phone**; draw calls
<= 150; at most 3 rooms fully drawn; walk scene first frame <= 1.5 s after the click on the isolated stack (home loaded). Per-frame engine cost: `stepHomeWalk` <= 0.3 ms for a 30-room home (a micro-benchmark
in the engine tests, informational, not a CI gate). **Measurement:** `?perf=1` mounts `PerfMeter` (`embed/PerfMeter.tsx`: 1 s buckets, p50/p10/avg, reports to the host every 5 s) plus the `rendererStats` probe
(draw calls, triangles; same dev-only block as `HomeOverview.tsx:929` and `HomeDollhouse.tsx:629`; the building page's `?perf=1` handling at `BuildingView3D.tsx:305`). The walk scene reads `?perf=1` and renders
continuously anyway (it is already `frameloop="always"`). A script path (a pose list, a fixed 20 s route through two floors) is run on a desktop Chrome and on a phone WebView; numbers go into the slice's
validation note; **a budget is binding only after S11e measured it** (until then the numbers above are targets). Idle readings are invalid: the route must move the camera.

## 10. Not in scope (v1)

Flats and homes inside a building (they keep zoom, decision 8). Walking inside the editor (`editor/**` untouched; the editor keeps its single-room "Odada gez"). Collision with furniture (boxes and set items are
walk-through, like the editor tour, `WalkthroughRig.tsx:88`). Door animation, opening or closed leaves, door locks. Walking outdoors beyond the home's own `OUTDOOR` spaces (Q2). Jumping, crouching, falling,
head bob. Sound. Multiplayer. Editing anything while walking (view only). Real GLB furniture (Q3). Interior doors the scan did not find (P3-2g-d unbuilt): those rooms are simply not connected and the room list is
the way to jump; a hint row lists "N rooms are not reachable by walking". Exterior skin and window views (P3-9) are not drawn inside.

## 11. Slices (engine first), tests per slice

| # | Slice | Needs editor team | After |
|---|---|---|---|
| S11a | `buildingUnit` additive field on the home read + capability; `isVillaHome` (pure) + web gate; "Gez" button hidden/shown | no (API owner) | S1-S4 (landed) |
| S11b | `homeWalk.ts`: `buildHomeWalk` rooms, portals (§3), `stepHomeWalk`, `homeWalkSpawn`; no stairs | no | S11a not needed |
| S11c | Stairs in the engine (§6): ramps, landings, winders, stairwell exclusion, level change by continuity | no | S11b |
| S11d | Web: `HomeWalkScene` + `HomeWalkRig` + overlay + controls reuse, `?walk=1`, exit to stage, announcer | no | S11b, S11c |
| S11e | Portal culling `walkVisibleSet`, contents boxes, perf measurement, phone embed entry | no | S11d (S7 if present) |
**Tests.** *Engine (vitest, `packages/scene-engine`, fixtures from `src/__fixtures__/homeCorpus.ts` and `roomStairTestKit.ts`; every case in frames rotated 0, 90, 37 and -142 degrees, with results asserted
equal after rotating back):* spawn is valid and in margin for every room; a move into a wall stops and a diagonal slides; the margin holds at a door jamb; a walker crosses a door portal in both directions and
cannot pass through the wall 0.1 m beside it; a WINDOW and a door with a 0.9 m sill are not portals; a stale connection makes none; B beyond 0.5 m makes none; an unplaced room is unreachable; an OPENING chain (open
plan) works; a column and a full-height interior wall block while a hanging wall does not; raised area steps the height; for stairs, `STRAIGHT`, `L`, `U`, winder and spiral fixtures: walking the walking line from
the bottom reaches `upperY` within 1 cm of the last tread's `y`, `levelId` flips exactly once, descending returns, the stairwell hole outside the ramp is blocked, a step sideways off the flight is blocked,
`layout === null` gives no level change; `isVillaHome` truth table (building unit set/unset, one level, two levels without stair, stair with RISE_INVALID, an OUTDOOR-only upper level); a 30-room home steps in
<= 0.3 ms (reported). *Web (vitest + Testing Library, mocked R3F as in `HomeOverview.test.tsx`):* the button shows only for a villa in `level`/`room` stage and is absent for a flat and for unknown `buildingUnit`;
`?walk=1` mounts the walk chunk and Esc/Q/back unmount it and restore the focused room; key events move `walkKeys`; the controls render with labels; reduced motion removes the fly. *Playwright
(isolated stack: API 3101-style ports from the repo's e2e config, DB `keyif_*_e2e`, never a dev DB; seed through `homeSeed.ts`: `straightStair` :101, capture rooms with a STAIR_HALL below, as `home-stair-editor.spec.ts`
does):* a villa (2 levels, stair, door) shows "Gez"; a flat (unit of a building, created through the buildings API) does not; enter, hold W with `keyboard.down` until the status line says the upper room name
(level change), exit with Q and see the overview focused on that room; on a touch context (`playwright.touch.config.ts`) drag the joystick and look-drag; a screenshot at each step as evidence; `?perf=1` run
prints p50/p10 for the S11e note. Pointer lock is not testable headless; the `dragLook` fallback path is asserted instead.
Mobile device steps (Turkish, after S11e): 1. Villa'da "Gez"e bas; mutfaktan başla. 2. Joystick ile salona geç; kapıdan geçince duvara çarpmadığını gör. 3. Merdivenden çık; üst katın adı duyurulsun.
4. Duvara dönük yürü, kayarak durur. 5. "Çık" ile oda sahnesine dön. 6. Daireyi aç: "Gez" yok. 7. `?perf=1` ile 20 sn yürü, kare hızını not et.

## 12. Self-critique: what I could not verify

- Nothing was run: no test, no dev server, no Playwright. Every behaviour claim is from reading code.
- I did not read `overviewStage.ts` `parseStageParams`/`mergeStageParams` bodies, so "unknown `walk` param is ignored" and the history behaviour of `?walk=1` are assumptions.
- Whether consecutive `StairFlight.treads` polygons tile without gaps, and the exact radial height model, were not checked (§6); the ramp-by-profile choice is a design bet, to be proven by the S11c fixtures.
- `homeDollhouseRooms`/`buildGeos`/`RoomMesh` reuse (§8) assumes their geometry has no dependence on the dollhouse's wall-cut state; I saw the exports (`HomeDollhouse.tsx:57,145`) and the full-height prop, not their internals. A full-height room may need a new option in `homeDollhouse.ts`.
- `SharedWallBody.openings` `u`-frame (wall A) and the sub-quad construction were read from the type docs only; rotated tests are what will confirm the transform.
- The portal fallback via `HomeConnection` aperture assumes `openingAId` resolves in room A's `openings[]` as the schema comment says (schema.prisma:2159); not read in the service.
- Perf numbers are guesses (§9). Triangle counts for walls are not known; furniture is boxes.
- The API change (§1) is described, not inspected in `homes.service.ts` (read paths and the capability list). The `inBuilding` reverse lookup may already exist under another name I did not find.
- `S7`'s `homePortals.ts` does not exist yet (`scene-engine/src` has no portal file); the S11e/S7 overlap needs an architect call.
- Editor-team stance on importing `walkInput`/`walkLock`/`WalkthroughControls` read-only is an assumption (E5).

## 13. Open questions for the owner (one-word answers; recommendation first)

- **Q1. A single-storey detached house (not in a building), garden only: walkable?** Recommend **Hayır** (your wording: "one dwelling over several levels"); alternative Evet.
- **Q2. Walk out into the plot/garden beyond the house's own terrace and garden rooms?** Recommend **Hayır** (needs the exterior surface and a bounded plot; P3-9); alternative Evet-sonra.
- **Q3. Furniture while walking: boxes only, or real models?** Recommend **Kutu** (budget; models later when the set page matters); alternative Model.
- **Q4. Phone in the first release, or web first?** Recommend **Telefon-sonra** (web S11d, phone S11e once the phone perf number exists); alternative Birlikte.
- **Q5. Doors: walk through every door as an open gap, with no leaf?** Recommend **Evet** (door animation is a later polish); alternative Kapı-çiz.
- Editor team **E5**: may `walkInput.ts`, `walkLock.ts` and `WalkthroughControls.tsx` be imported read-only from `rooms/` now, and moved to a neutral folder later? (No answer blocks S11a-c.)

## Rev 2 (2026-11-16): architect review ("ready with changes"); overrides the sections above
Code corrections: `WALK_LOCK_SELECTOR` is `walkLock.ts:16`; `<HomeOverview>` is mounted in `OverviewTab` (`HomeDetailPage.tsx:628`);
`walkthroughSpawn`'s centre fallback (`walkthrough.ts:117-120`) is an unchecked bbox centre; `homeDollhouseRooms` has no floor cuts (cuts come
from `homeDollhouseStairs`, `homeDollhouse.ts:386`) and skips shared wall parts; double-height voids exist (`homeVoids.ts:294`);
`HomeConnection.openingAId` may point into `structureOpenings[]` or be null; `sharedWalls()` skips OUTDOOR spaces (`sharedWalls.ts:261`).
Required:
1. **Portals:** a third source: a door/opening with sill <= 0.15 m on a wall whose neighbour space (OUTDOOR included) is within 0.5 m on the
   same level. Resolve `openingAId` in `openings[]` and `structureOpenings[]`; null -> no aperture + diagnostic. Corridor `y` blends the two
   floors; a difference over `STEP_UP` -> no portal + diagnostic. LIFT = a "go to level" button; RAMP = treated like a stair.
2. **Holes:** upper floors exclude `spaceVoids(input).voids[].cuts` and stairwell rings; lower floors exclude the stair footprint except its
   bottom entry edge. Stepping off the bottom two treads (under `STEP_UP` 0.45) drops to the floor: intended; the test is rewritten to say so.
3. **Rendering: option A**, a walk mode inside HomeOverview's existing Canvas (one WebGL context: iOS Safari keeps few; no rebuild on exit).
   Geometry from the same builders the overview uses (`HomeOverview.tsx:1199-1291`: `homeDollhouseStairs` cut floors, stair meshes, rails,
   `cutWalls.buildBodies` shared bodies, void guards); ceiling caps get stairwell and void rings cut out. Rendering on demand with
   `invalidate()` while there is velocity or input (battery). Wrapped in `WebglBoundary`.
4. **Eye height on a stair:** `min(y + 1.6, upperY + upperCeiling - 0.3)`.
5. **Spawn:** `homeWalkSpawn` validates like `stepHomeWalk` (obstacles, stair footprint, voids); on failure search the polygon, then the next
   room; no valid spawn anywhere -> "Gez" hidden.
6. **Stuck:** the walk overlay always carries a 44 px room list (teleport via `at=`) and "R = başa dön"; Playwright: a room with no portal is
   reached through the list.
7. **URL:** leaving the walk deletes `walk` and `at` explicitly (`mergeStageParams` keeps other params, `overviewStage.ts:386`); test that a
   stage change while walking leaves no `walk=1`.
8. **`buildingUnit`:** follows the `exterior` pattern, no capability: absent on old APIs = unknown; on the detail read only; api-client regenerated.
Also: the forked rig's key guard (`WalkthroughRig.tsx:112`) blocks walking while any `[role="dialog"]` exists; check the home page has none open.
Engine fixtures add an OPENING-only home and void homes. Villa rule (proposed): a home with >= 2 levels connected by a STAIR/RAMP/LIFT and not a
unit of a building with >= 2 units (a one-unit building made for the exterior stays a villa; an unmapped duplex flat counts as a villa).

### Owner answers (2026-11-16)
- Villa = a home with >= 2 levels connected by a stair (RAMP/LIFT too), unless it is a unit of a building with 2 or more units. A one-unit building
  (made for the exterior) stays a villa; an unmapped duplex flat counts as a villa. Single-level houses: no walk.
- Outdoor: walk onto scanned balconies and terraces through their doors; the plot/garden comes with the "Teras/bahçe" capture step later.

### S11a contract (API, 2026-11-16)
`GET /homes/:id` gains `buildingUnit: { buildingId: string; unitCount: number } | null` (detail only, owner only, no capability; the field absent on an
older API = unknown). `null` = the home is not a unit of any of the caller's buildings. `unitCount` = live units of that building (units whose home
is not deleted and has a live room), this home included, so >= 1. Buildings are hard-deleted (no soft delete): a deleted building reads `null`.
Villa predicate (mirror on the web; reference implementation `isVilla` in `apps/api/src/homes/homes.villa.ts`):
`levels.length >= 2` AND some connection with `kind` in {STAIR, RAMP, LIFT} whose `spaceAId` and (non-null) `spaceBId` are spaces on two DIFFERENT
levels AND NOT (`buildingUnit !== null && buildingUnit.unitCount >= 2`). `buildingUnit` undefined (old API): the client decides (suggest: treat
as no building).

### Follow-up after kot-plan's LV-8c (branch `feature/lv-8c-dollhouse-caps` @ 100e94e1, not merged yet)
When it is on main: the walk passes `ceilingDetail: true` to `homeDollhouseRooms` and draws `droppedCeilingTops/Risers/WallCaps`,
`ceilingFrameTops/Risers`, `slabTops` with the ceiling material and `raisedWallCaps` with the floor material; `homeShell.ts` still reads only
`raisedTops/raisedRisers` (caps not drawn by the shell; caps are in no WallGroup, so a faded wall leaves a sliver) — adopt both in the overview too.
