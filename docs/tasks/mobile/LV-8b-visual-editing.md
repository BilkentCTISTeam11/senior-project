# LV-8b — Visual in-room editing of zones, steps and bands (spec)

Status: rev 1, 2026-11-14. Implementation spec for part 8b of `LV-8-surface-design-plan.md` (rev 2, §4b, §4c, §5). Builds on
`LV-8a-many-zones-editors.md` (rev 2) as **coded on `feature/lv-8a-engine` HEAD `c746159d`** (engine, API, web lists). Reads
`LV-4m-raised-side.md` (split picker), `LV-5c-diagonal-ceiling-step.md` (`deriveSplitRegion`), `LV-8c-closed-faces.md`. Spec only;
nothing is approved for coding. Claims I did not verify in code are marked **(unverified)** and collected in §13.

## 0. What the owner said, and what this part answers
Typing coordinates is unusable -> drag handles in plan and 3D (§1). Which wall a diagonal starts from / is measured from -> named
distances at the chord ends, "Pencere duvarından 120 cm" (§2). Several steps, as many points as he likes -> `addStep` by drawing,
free polygons up to 64 vertices (§1.4, §4). Edit zones, bands' lines -> handles (§1.3). Ceiling holes -> §5. Rect <-> split and per-area door lift -> §6.

Verified baseline (8a code, read-only): `areaSteps.ts` (`addStep`, `startLevel`, `areaChords`, `removeArea`), `bandSplit.ts`
(`deriveBandRegion`, `chordsCross`, `CHORD_END_MARGIN` 1 cm), `areaRegion.ts` (`AreaRegion`, `regionTriangles` with holes,
`pointInRegion`), `areaLimits.ts` (32 / 64, 1024 / 2048 vertices, 8 holes), web `sheets/areaListDraft.ts` (pure draft, 20-snapshot
`History` with **`past` only**, no redo), `useAreaListDraft.ts` (draft in `useState`), `areaHighlight.store.ts` (ids only),
`AreaListSection.tsx` / `AreaRow.tsx` (`liftDoors` is **one boolean for the whole section**, doors counted per row),
`FloorPlanView.tsx` (489 lines, renders `room` from the editor store, `touch-none` SVG, viewBox in metres scaled by `planZoom`,
"dragging disabled"). `CeilingAreaSchema` already parses `holes` (shared `AreaBaseSchema`, `index.ts:240`), but
`validateCeilingAreas` refuses them (`CEILING_HOLES_UNSUPPORTED`, `ceilingAreas.ts:~613`).

## 1. Decision 1: the interaction model

### 1.1 Where editing happens
- **Default: the 2D plan.** "Düzenle" is a toolbar chip at the top of `FloorPlanView` (camera mode `FLOOR_PLAN`) and is **on by
  default while the "Ölçüler > Zeminler / Tavan" list is open** (opening a row selects its zone). Outside edit mode the plan is
  read-only exactly as today, so a stray touch never moves a zone.
- **3D: an explicit "Düzenle" button** in the 3D view's top bar (modes `ORBIT`, `TOP_3D`, `DOLLHOUSE`; not `ELEVATION`,
  `WALKTHROUGH`, `TOP_DOWN` (the flat ortho view has no value over the plan)). Entering flies the camera to `TOP_3D` (existing
  `cameraTransition`) because handles are dragged on a horizontal plane and a steep look-down keeps the drag well-conditioned
  (at a polar angle > 75 deg from vertical the handle plane is not editable: handles dim and a hint says "Yukarıdan bak").
- **Orbit vs drag conflict rule (decided):** a press that starts **on a handle's 44 pt hit target** edits; a press **anywhere else**
  orbits/pans as today; a **second finger** always cancels the edit in progress (it reverts to its start, no history entry) and hands
  both fingers to the camera. Mechanism (verified): `isMultiTouchGesture` / `onSecondFinger` / `isTouchDown` live in
  `three/touchGesture.ts` (window capture listener, `watchTouchGesture`); `three/SecondFingerCancel.tsx` cancels only the **store's**
  `dragging` (`cancelTouchDrag`), so 8b adds a sibling listener built on the same `onSecondFinger` primitive that cancels
  `areaEdit.store` drags, for plan and 3D alike, and `handOverToCamera` is extended to re-enable controls after it.
- **Plan touch rule.** `FloorPlanView` has **no pointer handlers** today (only `onClick`; its header says "dragging disabled"; the
  SVG has `touch-none`, which blocks native scroll/zoom of the SVG). The edit layer adds pointer handlers with pointer capture on the
  handles only; the SVG background keeps today's behaviour. The bottom sheet is dragged **only by its grabber** (`Sheet.tsx`
  `onPointerDown`, `sheetSnap.ts` untouched), so a finger on the plan never drags the sheet.
- **Do not reuse `setDragging`.** Verified: `setDragging(false)` runs `validateEditorScene` on the whole scene and manages
  `dragStartScene`/undo for scene items (`editor.store.ts:4339-4390`). Area handles use their own flag in the new
  `areaEdit.store.ts` (§1.7); `three/CameraRig.tsx:743` changes from `enabled={!dragging && !transitioning}` to
  `enabled={!dragging && !transitioning && !areaEditDragging}` (RoomPlan sign-off, one line). The 3D pointer pattern is
  `DraggableOpening.tsx` (`setPointerCapture`, ray to a plane, `trackPointer` from `handleDrag.ts` so a DOM element that appears
  mid-press does not steal the pointer); area handles copy it, they do not invent a new one.
- **Phone:** the same React tree runs in the WebView; no native code. Native `FloorPlanCanvas.tsx` stays **read-only** (it only
  draws rings and the highlight, 8a §9). Pointer events in the WebView are the same as in the browser **(unverified: not tested
  in the WKWebView; the plan SVG already has `touch-none` and the 3D canvas uses pointer events, so I expect it to work; the retest
  list §11 covers it)**.

### 1.2 Handles
Hit targets are **44 x 44 CSS px** (`r` in metres = 22 px x metres-per-px, recomputed from `svg.getScreenCTM()` in the plan and
from the camera distance in 3D), drawn as 14 px dots (an invisible disc carries the 44). Handles of the **selected zone only**
(one zone at a time); other zones show only their outline. If two handles' hit discs overlap (< 44 px apart) the one **nearer the
press** wins, and the zone is not draggable until zoomed further (hint "Yaklaş"); this only happens in tiny zones. Colours: corner
and end handles blue, edge-mid "+" handles grey, the dragged one highlighted.

### 1.3 Gestures (exact)
| Gesture | Effect |
|---|---|
| Tap on a zone fill (or its row in the list) | Select it. Tapping empty floor deselects. Overlapping zones (ceiling): the **smallest-area** zone under the finger is picked; a second tap on the same spot cycles to the next. The selection is shared with the list through `areaHighlight.store.ts` (gains `selectedId`) |
| Drag a **corner handle** | Rect: moves two edges (rect stays axis-aligned). Free polygon/ring: moves that vertex |
| Drag an **edge handle** (mid-edge, rect) | Moves that edge only (resize); on a free polygon an edge's "+" handle is an **add-vertex** gesture (below) |
| Drag a **step-line end** (see §1.3a) | Moves that chord end along the room's walls; the other end stays. The preview draws the whole wall-to-wall chord and the side shading follows live |
| Drag a **step line** (a 44 px wide invisible stroke along the chord, not its ends) | Translates the line (a and b by the same delta); the chord is re-derived. For a `band`, only the touched line moves |
| Drag the **zone body** | Moves the whole zone: rect/free/ring translate all points; a `split`/`band` is **not** body-draggable (its region is derived: use the line drag); the body of a step zone selects only |
| **Add a step** | Toolbar "Basamak ekle": the user presses once on the plan, drags, and releases: that is `a` and `b`. **The step is wall-to-wall**: the stored line is infinite and the room is cut along the whole chord, so the preview shows the drawn segment solid and the **full derived chord dashed to both walls** with the end labels (§2.2), before release. A step that stops inside the room is not a line; it is a free polygon (§1.4). Release opens the side choice: the two sides are shaded and tapped ("Hangisi yükselsin / alçalsın"), then the rise defaults to 15 cm (floor) / 10 cm (ceiling) and is edited in the row. The result is `addStep(room, kind, {a, b, side, rise})` (8a, pure); a refusal shows the code text and keeps the rubber line editable. Keyboard/list path is unchanged |
| **Add a vertex** | On a free polygon or ring: drag from an edge's "+" handle; the vertex is inserted at the press point and follows the finger. Tap on a "+" (no drag) inserts it at the edge midpoint. Cap 64 outer / 32 per hole vertices (named refusal) |
| **Delete a vertex** | Select a vertex (tap) then the toolbar "Köşeyi sil" (a long-press is not used: it conflicts with the system gesture on iOS **(unverified)**). Refused below 3 vertices (outer) / 3 (hole): the button disables with the reason |
| **Add a hole** (ring) | Toolbar "Orta açıklık ekle" on a free polygon, ring or rect: a square hole of 30 % of the shorter bbox side, centred on the label point, then editable like a polygon. Raised and ceiling areas; <= 8 per area |
| **Delete zone** | Toolbar "Alanı sil" (same text as the list's delete note) |
| Undo / redo | Toolbar arrows and `Ctrl/Cmd+Z`, `Shift+Z` on desktop; one gesture = one history entry (§1.6) |
| Cancel an edit in progress | Second finger, `Esc`, or dragging the handle back to its start does nothing special; release outside the SVG still commits (pointer capture) |

### 1.3a What a step handle is (verified in `ceilingSplit.ts` / `bandSplit.ts`)
`deriveSplitRegion` intersects the **infinite** line through `a`, `b` with the room and keeps the maximal interior run through the
midpoint of a-b; only that midpoint must lie strictly inside the room. The chord ends `P`, `Q` are **derived** on the walls (or at a
touching reflex vertex), not stored. Therefore: **handles are drawn at `P` and `Q`**, not at the stored `a`/`b`. On press of a
handle the line is normalised in the draft to `a := P`, `b := Q` (same line, same region; no history entry unless the finger moves).
Dragging `P` then sets `a` to the pointer **projected onto the nearest room wall segment** (a chord end is on a wall by
definition; this is the only wall projection in the editor, §3) while `b` (the other end, `Q`) stays; `P`/`Q` are re-derived and
redrawn each frame (a reflex vertex can change an end). Labels belong to `P` and `Q` (the on-wall rule of §2.2). A `bandSplit` has four
ends: `first` is derived on the room (`r1.cut`, returned by `deriveBandRegion` as `cuts[0]`); the **second** line's effective ends come
from `deriveSplitRegion(r1.polygon, second).cut`, which `deriveBandRegion` does not return today (an additive `ends` field, engine
step 1), and may lie on the first line. Arrow-key nudge of an end (§8) moves it 1 cm **along its wall**.

### 1.4 Free shapes, "as many points as he likes"
A step zone is a line (2 points per line); a **band** is two lines; any number of steps are separate rows (8a: up to 32 / 64).
Zones needing "more points" (an L-shaped podium, a coffer) are **free polygons** (<= 64 vertices): a rect gets a free shape with
the explicit "Serbest şekil" action (§4). No state silently changes shape because of a drag.

### 1.5 Snapping
Precedence, each applied only within **12 screen px** (converted to metres per frame; **never** the `WALL_SNAP` metre constant of
`CeilingStepPicker.tsx`, which does not scale with zoom): **1** room corner (a room-polygon vertex) > **2** wall (nearest point on a
room wall segment) > **3** another zone's vertex > **4** another zone's edge (same kind: floor with floor, ceiling with ceiling)
> **5** angle snap (step lines only, below) > **6** a 5 cm grid. Without a hit, a point is rounded to **1 cm** (the stored precision,
8a). The "Yapış" toggle in the toolbar turns **1-4 and 6 off together** (a free drag, still rounded to 1 cm) and angle snap off; its
state is kept per viewer in `localStorage` in try/catch (default on). A snapped target is shown as a small ring and the label
says "Köşeye yapıştı"/"Duvara yapıştı" in the HUD.
**Angle snap:** when dragging a line end with the other end fixed, the line direction snaps to **0, 45 or 90 deg** relative to
(a) the world axes and (b) the wall the fixed end sits on (or the nearest wall), within **3 deg**; a thin guide and the angle
("45 deg") appear. Corner/wall snaps win over angle snap. A chord-end handle (§1.3a) is always on a wall: the snap candidates for it are room corners first, else the wall projection. Rounding to 1 cm is applied **after** all snaps, with the in-room rule of §4.

### 1.6 Undo/redo and save
The 8a list draft stays the single source of truth: **handle edits write the same `ListDraft`** the rows use, so list, plan and 3D
always agree. The history shape today is `{draft, past, lastKey}` (`areaListDraft.ts:399-411`, `commit` / `undo` / `resetHistory`,
limit 20): 8b adds `future: ListDraft[]` and `redo`; **`commit` clears `future`** (as every editor); `undo` pushes the present onto
`future`. A drag commits **once, on release**, with a **unique per-gesture key** (`drag:<areaId>:<gestureCounter>`) so two drags of
the same zone are two undo steps (the `coalesce` key only merges *equal* keys). **After save, close or a 409 conflict reload, the
history is reset (`resetHistory`): no undo across it**, and undo/redo buttons disable. Edits are a draft: nothing is saved until the
existing "Kaydet" (one marked PATCH, 8a §9). The design-level dirty/flush path in `DimensionsTab.tsx` (~l.743, `editor.dirty` /
`flushDesignSave`) is for the design; a room draft has no leave-guard name I verified, so 8b adds none beyond the sheet's existing close
behaviour (open question 7).

### 1.7 Structure (the core of this part)
8a keeps the draft in `useState` inside `useAreaListDraft` (verified), and `FloorPlanView` renders the **stored** `room`. 8b lifts
the draft into a store so the plan and 3D can edit it:
- **`apps/web/src/editor/areaEdit.store.ts`** (new, zustand like `areaHighlight.store.ts`): `{ history: History, selected: {kind, id}|null,
  vertex: number|null, snapOn, dragging: boolean, drag: DragPreview|null }`. `useAreaListDraft` becomes a thin hook over it
  (same API, so `AreaListSection`/`DimensionsTab` hunks stay small). The store is created when the Ölçüler tab opens and cleared
  when it closes or after save, like `areaHighlight`. `editor.store.ts` (RoomPlan) is **not edited**.
- While a draft exists, plan and 3D render the **draft room**. Verified: `draftRoomOf` is a **local function of `DimensionsTab.tsx:319`**, not shared, and returns a new object per call, so 8b moves it into the store (`draftRoom`, rebuilt only on commit/release) and keys memoisation by `areaEdit` **revision counter + area id** (stable object identity of unchanged areas is kept by `parseRow` returning `base`, 8a, **(unverified)** end to end):
  `FloorPlanView` reads `useAreaEdit(s => s.draftRoom) ?? room`. 3D: `RoomShell.tsx` takes the draft room for areas **only after a
  release** (§3), so the 3D scene needs a one-line source switch (RoomPlan sign-off; **(unverified)** how `RoomShell` selects its
  room prop: the cited hole-plane code is at `RoomShell.tsx:~1274`).
- New files: `apps/web/src/editor/areaEdit/{AreaEditLayer.tsx (plan SVG layer), AreaEditHandles3D.tsx, AreaDragPreview.tsx,
  areaEditToolbar.tsx, wallNames.ts, useAreaEditPerf.ts}`; engine: `packages/scene-engine/src/areaEdit.ts` (+ `.test.ts`).
  `FloorPlanView` gains **one** `<AreaEditLayer/>` child and a `memo` around the existing per-area drawing (§3).

## 2. Decision 2: distance labels that name the wall

### 2.1 Wall names (pure, `wallNames.ts`, derived live, never stored)
`RoomWallSchema` is `{ id }` only (CV3-01a): ids give stable identity, no names; openings key by `wallIndex`
(`RoomOpeningSchema`, verified). Names are **derived** from the room document each time:
1. For wall `i` (`floorPolygon[i] -> [i+1]`, `walls?.[i]?.id` is only the memo key; absent on old rooms) collect
   `room.openings.filter(o => o.wallIndex === i)`, category by `effectiveOpeningKind(o)`: `DOOR`, `SLIDING_DOOR` -> **door**;
   `WINDOW`, `FIXED_GLAZING`, `FOLDING_GLAZING` -> **window**; `PASSAGE` (and type `OPENING`) -> **passage**.
2. Name = door if any door, else window if any window, else passage if any, else none. Door wins a mixed wall (a balcony door wall
   with a window reads "Kapı duvarı").
3. **No "balcony" name:** the kind enum (`OpeningKindSchema`: DOOR, SLIDING_DOOR, WINDOW, FIXED_GLAZING, FOLDING_GLAZING, PASSAGE)
   has no balcony value and no balcony string exists in schema/openings code (grep, verified). A balcony door is a "Kapı duvarı"
   or "Pencere duvarı"; a balcony kind would be a model change owned by Katalog/RoomPlan, listed in §13.
4. **Names follow the index.** `walls[i]` / `wallIndex` are positional; the server's `reconcileWallIds` (`rooms.service.ts:~468`) can re-index walls on a polygon edit, so a name is only ever computed from the **current** room document, never cached across a `floorPolygon` change (memo key = the document's `floorPolygon` + `walls` + `openings` identities). Above **12 walls** the labels fall back to **number-only** ("3. duvardan 120 cm", no door/window names) to keep the plan readable and the cost bounded.
5. **Disambiguation:** if the same name is derived for more than one wall, the label appends the wall number used by the Ölçüler tab
   ("Duvar N", `editor.dimensions.wallN`, same index + 1): "Pencere duvarından (Duvar 3) 120 cm". Unique names stay clean.
6. **Fallback:** no openings -> "3. duvardan 120 cm" (`wallNumber` "{{n}}. duvar" + ablative). In edit mode every room wall also shows
   a small numbered badge on its middle so "Duvar 3" can be found; badges hide when the plan is zoomed out below 0.6.
7. Only **room outline walls** are named. Interior walls and columns (`structures`) are not measured against in 8b (open question 3).

### 2.2 Which walls, at each handle
For a handle at point `p` (a corner, a vertex, a step end, a hole vertex):
- **Interior point** (farther than 1 cm from every wall): distance = perpendicular distance from `p` to the **segment** of each
  wall (closest point on the segment). Show **two** labels: the nearest wall `W1`, then the nearest wall `W2` whose direction is
  **non-parallel to `W1`** (|sin of the angle| > 0.26, i.e. more than 15 deg), ties by lower index. In a rectangle that is the
  two adjacent walls; in an L-room it is whatever is truly nearest. Each label has a thin dimension line from `p` to the closest
  point on that wall (3D: `three/DimensionLine.tsx`, **(unverified: its props)**), text at the midpoint, white halo.
- **Point on a wall** (within 1 cm of `W1`): "two nearest walls" would print 0 cm, so the host wall is named and the distance is
  **along it**: "Pencere duvarında, kapı duvarından 120 cm", measured to the **nearer end** of `W1` (the adjacent wall at that end
  is the named one; if that adjacent wall is parallel/collinear the next non-parallel wall along the outline is used). A point on a
  corner reads "Pencere ve kapı duvarlarının köşesi".
- Units are **whole cm**. Live while dragging (computed from the preview point per animation frame, §3, against a **nearest-wall and non-parallel-partner index built once on pointer down**: per wall its direction and, for each wall, the list of non-parallel walls, so a frame costs O(walls), not O(walls^2)); in the **static** state the
  selected zone's handles each carry their two labels (at most 6 handles labelled at once: a free polygon with more vertices
  labels only the selected or dragged vertex), so the owner always sees "what it is measured from" without touching anything.
- For a step line: both end labels, plus the **angle to the host wall** and the chord length ("45 deg, 3,40 m") at the line midpoint.
  The side that rises/drops is shaded and tagged "Yüksek"/"Alçak" (floor) / "Alçak" (ceiling).
- The list row (8a) and `CeilingStepPicker` keyboard path switch from "köşeden" to the same names: the picker gets the
  `wallLabels` prop, replacing the `${prefix}.fromCorner` text (`CeilingStepPicker.tsx:406`, verified); the typed-cm field stays as an **alternative**, no longer the
  main way (typing a cm value moves the point along its host wall or along the chosen wall's perpendicular).

## 3. Decision 3: lightweight drag preview and the budget

- **Nothing heavy per pointer move.** `extrudeRoom`, `ceilingFaces`, `validateRaisedAreas`/`validateCeilingAreas`, stairwell cuts,
  and the `draftRoomOf` rebuild **never** run inside a move handler. A move (coalesced to one per animation frame with
  `requestAnimationFrame`, using `getCoalescedEvents()` only for the last point) computes: the snapped point (precedence of §1.5
  over **a precomputed snap index**, built on pointer down: room corners, wall segments, vertices/edges of the other zones of the
  kind, AABB-pruned), the candidate outline (the dragged zone only; `deriveSplitRegion`/`deriveBandRegion` for steps, one call,
  memo-free), the **cheap live checks** (inside-room by vertex test and edge intersection, simple polygon, min edge 2 cm, step line
  >= 10 cm, chord crossing against the other chords by `chordsCross`), and the labels (§2). Result goes to `areaEdit.store.drag`.
- **Separate render path.** `AreaDragPreview.tsx` subscribes **only** to `drag` and draws the outline, handles, guides and labels;
  the existing per-area SVG drawing in `FloorPlanView` is extracted into a `memo` component keyed by the area object (unchanged areas
  never re-render) and the dragged zone's committed shape is dimmed by a CSS class set once on press (not per move). In 3D the
  preview is a **line loop** (`BufferGeometry` mutated in place from a ref; no React render per move) at the zone's top height,
  plus the existing `DimensionLine`s; the extruded mesh is not touched during the drag.
- **When the full rebuild runs:** plan: **on release only** (the plan draws polygons, no extrude). 3D: **on release only in v1** (`extrudeRoom` runs on the main thread and a 32 + 64 room would stall the finger). A settle tick (`clamp(4 x lastRebuildMs, 100, 1000) ms`, never above 10 Hz) is a post-measurement option for a later revision, off in v1.
- **Release pipeline** (one pass, in this order): (1) round committed points to 1 cm with the in-room rule (§4); (2) build the new
  `ListDraft` snapshot (history entry); (3) `validateRaisedAreas`/`validateCeilingAreas` on the draft room (8a memoised per area
  object; 8a targets 30 ms / 80 ms); (4) publish the draft room to 3D (one `extrudeRoom`).
- **One rule, stated once (supersedes any wording elsewhere):** during a drag **nothing is projected, clamped or reverted**: a vertex or point outside the room, a self-crossing outline or a too-short edge is drawn **red and dashed** and stays under the finger. The only constrained handles are chord ends (§1.3a), which are on walls by definition. **On release**, an unbuildable result reverts the zone to its pre-drag shape with a named toast; a buildable one with validation issues is kept red. Two classes. **Unbuildable** (self-intersecting, outside the room, < 3 vertices, edge
  < 2 cm, line < 10 cm, crossing band lines, `BAND_INVALID`): the zone **reverts to its pre-drag shape**, a toast names the reason
  in the engine's text (`editor.raisedArea.errors.<code>` / `editor.ceilingArea.errors.<code>`, 8a §8) and the history gets no entry.
  **Validation issues** (overlap `RAISED_AREAS_OVERLAP`, `RAISED_NEIGHBOUR_SAME_HEIGHT`, headroom, `CEILING_OVERLAP_CROSSING`,
  `RAISED_NO_BASE`): the edit **is kept** (undoable), the zone outline turns red, the other area of a pair (`otherAreaId`) pulses,
  the code text shows under the toolbar, and "Kaydet" stays blocked (the 8a error badge). While dragging, only the live checks
  colour the preview (red = unbuildable now, blue = fine).
- **Budget (target, not measured):** a drag in a room with **32 raised + 64 ceiling areas** holds **>= 30 fps on the test phone**:
  frame delta p95 <= 33 ms and p50 <= 20 ms over 120 moves, no frame > 100 ms; release -> settled (rounding, validation, rebuild,
  paint) <= 300 ms; Node-side, `applyDrag` + live checks <= 0.5 ms per move at 64 areas (x3 on `CI`, like `layout/performance.test.ts`).
  The test phone is the owner's **iPhone 17 Pro** (named by the coordinator; iOS version to record). **A measured result on it is a ship gate for step 3** (and 4): no merge of the plan editor without the JSON of §3 on that phone.
- **Measurement plan.** (a) Node test `areaEdit.performance.test.ts` with an `areaPerfRoom(32, 64)` fixture built in
  `areaTestKit.ts` (8a, exists), asserting the per-move bound and an asymptotic guard (doubling zones <= x3 move cost).
  (b) Browser instrumentation behind `?areaPerf=1` (dev/staging build flag; not in production builds): `useAreaEditPerf.ts` records
  per move `performance.now()` at pointermove, at the store write and at the next rAF (paint proxy), `PerformanceObserver` `longtask`
  entries, React `<Profiler>` commit counts for `FloorPlanView` (must be **0** commits of unchanged areas per move), and the release
  pipeline stages. A panel button "Ölç" runs a **scripted drag** (3 x 120 synthetic `PointerEvent` moves at 60 Hz along a fixed
  path: corner, step-line end, polygon vertex) on the loaded room and prints one JSON (p50/p95/max frame, long-task count, release
  ms). The owner or an agent runs it on the phone (Safari Web Inspector or a screenshot of the panel) **(unverified:** remote
  inspection of the WKWebView from this setup; the on-screen panel is the fallback), in plan and in 3D. The same scripted drag runs in
  headless Chromium (CPU throttle x4) as the regression gate. Numbers are recorded in `LV-8b-validation.md`, and the bounds set to
  a few times the measured values, as in 8a §12.
- **Perf ladder if the target is missed** (applied in order, each re-measured): skip labels of non-dragged handles; preview in 3D as outline only without `DimensionLine`s; cap live inside-room checks to the dragged
  polygon's own edges. Dropping below 30 fps in the plan with 96 zones is a stop for the owner's decision, not a quiet fallback.

## 4. Decision 4: how an edited zone is stored

One owner rule: **exactly one of** rectangle fields, `split`, `bandSplit`, `polygon` (+ optional `holes`) is stored (8a §3), and a
drag never changes the kind; only the explicit actions below do.

| Stored shape | Handles | Result of an edit (client) | Stored on save |
|---|---|---|---|
| **rect** | 4 corners, 4 edges, body | new `x,z,width,depth` rounded to 1 cm, width/depth >= 5 cm | rectangle fields only |
| **split** | chord ends `P`,`Q` (§1.3a), line | new `a`,`b` = the chord end points on walls (rounded to 1 cm, in-room rule below); `side` unchanged | `split {a,b,side}` + the **derived** `polygon` and bbox (`deriveSplitRegion`, shown live and sent as today; the server re-derives and overwrites) |
| **band** | 4 chord ends, 2 lines | new `first`/`second` points (ends of §1.3a); `deriveBandRegion` (crossing >= 1 cm from chord ends) | `bandSplit` + derived `polygon`/bbox (server re-derives) |
| **free polygon** | vertices, edge "+" , body | vertices rounded to 1 cm, CCW (`ensureCounterClockwise`), bbox exact (min/max, within the server's 1 mm rule) | `polygon` + bbox; **no derive on the server**, only validation |
| **ring** | outer + every hole vertex, "+" , body | as free polygon; hole winding free (server normalises, 8a) | `polygon` + `holes` + bbox |

- **Never send a hand-edited `polygon` for a split or band** (it is derived; a mismatch is `RAISED_POLYGON_INVALID`
  / `CEILING_POLYGON_INVALID` via `polygonMatchesRegion`). The client always sends the engine-derived region, so the 8a parity of
  client, `rederiveSplitArea` and `polygonMatchesRegionCm` holds; the F3 tests (1 mm and 1 cm re-check) must also run on
  **dragged** lines (property test, below).
- **1 cm rounding never pushes a point outside the room.** After snaps, a point is rounded to 1 cm; if the rounded point is outside
  the room polygon (a slanted wall), the nearest of the 4 surrounding cm lattice points that is inside (inclusive, tolerance
  `ON_LINE_TOLERANCE` 1e-5 from `wallCoincidence.ts`) is used; if none is inside the unrounded point rounded to 1 mm is used (the
  server's `rederiveSplitArea` already snaps to 1e-6 "unless that pushes outside"). Property: every committed vertex passes the
  validator's inside test **(unverified: the exact inside predicate of `validate*`; the tests assert it)**.
- **A free polygon stays inside the room and non-overlapping.** Live: vertex-in-room and no edge crossing the room boundary or itself.
  Release: the validators (`*_POLYGON_INVALID`, `RAISED_AREAS_OVERLAP`, ...) per §3. **There is no wall projection or clamping of a
  polygon vertex during or after a drag** (§3's rule): a vertex outside the room is red/dashed under the finger and the zone reverts
  on release; to put a vertex exactly on a wall the user uses the snap (corner/wall, §1.5), which is a snap, not a clamp. Raised areas
  may not overlap (red on release); ceiling areas may overlap (lowest wins, 8a §4) except crossing slopes.
- **Explicit conversions** (toolbar, each one undo step, never on drag; the zone keeps its id, level, `groupId` is **dropped** with a
  note "Gruptan ayrıldı" since a grouped member's geometry is not editable in 8a, `preset` removed with the group):
  - **rect -> free ("Serbest şekil")**: `polygon` = the 4 corners, then vertices become editable.
  - **split / band -> free ("Çizgiden ayır")**: `polygon` = the derived region, the line keys are **omitted** (a marked payload is the
    full list, 8a §9, so omission removes them; `split: null` is avoided because its server rule strips `polygon`). A step area
    converted this way no longer takes part in `addStep` (8a `AREA_STEP_SHAPE`), which the row says.
  - free -> rect ("Dikdörtgen yap"): only when the polygon is an axis-aligned rectangle (4 vertices, right angles within 1 cm); else disabled with the reason.
  - rect <-> split: §6.
- **Re-anchoring** (8a §10) is unchanged: all points the editor writes are room coordinates; no new carrier is added except
  ceiling `holes` (shifted like raised `holes`, test per carrier).

## 5. Decision 5: ceiling holes (ring-shaped ceiling areas)

**Departure record.** LV-5b §3 (owner decision 2026-11-13) says ceiling areas take holes "as on raised areas" (<= 8 per area, 2048
vertices per room). 8a deferred holes to 8b (§1 of 8a, owner-confirmed in `LV-8` §4c; overlap already covers "panel inside border").
**Decided here: 8b restores LV-5b §3 as written** (<= 8 holes, 3-32 vertices each, 2048 vertex budget); the overlapping
border-and-panel route stays valid. Name in UI: **"halkalı tavan alanı"**, action "Orta açıklık ekle" (not "delik", which the
recess/spot cut-outs of `ceilingHoles.ts` already use; that file is about recesses and is unrelated).

**Meaning.** A ceiling area with `holes` is dropped (by its `elevation`) everywhere inside its outline **except** inside a hole,
where the surface is the underlying ceiling (the main height, or whatever lower area covers it). A hole is the "tray centre": the
owner's frame-and-panel ceiling is one ring area.

**Schema:** none (`AreaBaseSchema.holes` exists). A new validator code `CEILING_HOLE_INVALID` (same rules as `RAISED_HOLE_INVALID`:
hole inside the outer by >= 2 cm, holes not touching or crossing, simple, 3-32 vertices); `CEILING_HOLES_UNSUPPORTED` is **no longer
emitted** (union member and i18n key kept for old API answers, like `RAISED_POLYGON_UNSUPPORTED`). `holes` with `split`/`bandSplit`
-> `CEILING_SHAPE_CONFLICT` (8a has `RAISED_SHAPE_CONFLICT`; a ceiling twin is added). Holes need a free polygon or rect outline; a ring
on a rect becomes `polygon` = corners + `holes` (the rect fields stay as bbox).

**Engine changes (each with a test):**
- `ceilingAreas.ts`: remove the refusal at `~613`; validate holes via the shared hole checks of `raisedAreas.ts`; count hole
  vertices in `CEILING_VERTEX_BUDGET`; `ceilingElevationAt` and the legacy loop use `pointInRegion` (holes excluded);
  `outlineOverlapsRectangle` already uses true outlines in 8a (holes excluded, verified in the 8a comment at `~85`).
- `ceilingSurface.ts`: faces of an area with holes come from `regionTriangles(region)` (earcut with holes, 8a `areaRegion.ts`);
  **`clipFacesToFootprint` currently triangulates outlines only (8a spec §2)**: it takes the region triangles for holed areas.
  Lowest-wins (min over faces) is unchanged. A memo key per area object, unchanged.
- `extrude.ts`: dropped-area soffit with the hole path 8a built for raised tops (bridge cut before ear clipping, tested with 1 and 8
  holes). **Winding/normals (decided):** outer ring CCW, hole rings CW after `normalizeHoleWinding`; the soffit faces **down** (normal -Y, triangles wound so that from below they are CCW, the same as today's dropped-area underside); **new ceiling risers along each hole edge** run from the soffit up to the surrounding ceiling height with their normal pointing **into the hole** (toward the hole centroid, i.e. visible from inside the opening); the existing outer risers stay. A **golden test** (`extrude.ceilingRing.golden`, 1 hole and 8 holes: vertex/index counts, normals, soffit area = outline - holes, riser count = hole edges) and a **byte-identity gate**: every room **without** ceiling holes hashes exactly as before (the legacy and 8a regression hashes); rooms with no ceiling holes keep every hash (0/1-area and area + frame regression
  hashes are a hard gate, 8a §12).
- **Rule:** `ceilingAreaOutline(area)` (`ceilingAreas.ts:77`, verified) returns `polygon ?? rectangle` and **ignores `holes`**. Every
  caller that uses it for a **footprint or containment test** switches to `pointInRegion` / a region-aware footprint test; callers
  that draw an outline keep it. Verified callers to change: `structures.ts:314` (`footprintInsidePolygon(corners,
  ceilingAreaOutline(area))`, a column "covered by a ceiling area"; `structures.ts:365` reads `ceilingElevationAt`, fine once that is
  hole-aware), `captureChecks.ts:158` (`room.ceilingAreas.map(ceilingAreaOutline)` for cut lines), `roomStairwell.ts:165`
  (`ceilingFaces(room)` outlines vs the stairwell cut: faces of a ring carry the hole triangles, so the overlap test must use face
  regions). Readers through `ceilingElevationAt` / `ceilingFaces` (fixed centrally, each still gets a holed test): `ceilingAreaPairs.ts`
  (`ceilingFaces` pairs), `PlacedItemMesh.tsx:575` and `editor.store.ts:1779` (`ceilingElevationAt`), `runs/parts.ts` (`minCeilingOverFootprint`,
  l.~262), `openingBindings.ts` (`BindingRoom` carries `ceilingAreas`, l.21; call site **unverified**), `wallReproject.ts:68` (only a
  cache key, `JSON.stringify` of the areas: a holed test asserts a hole edit changes the key). Also:
- Readers that evaluate the ceiling over a point (8a §11 table, each gets one holed case): `recessCeiling.ts`, `ceilingHoles.ts`
  (recess cut-outs: plane pick must use `pointInRegion`), `defaultSpots.ts`, `curtainRails.ts`, `lowestCeilingOverItem.ts`
  (web), `mountRules.ts`, `ceilingFit.ts`, `ceilingCheck.ts`, `validation.ts` (headroom over the item footprint: min over faces,
  holes excluded), web `RoomShell.tsx` hole planes. **Katalog v2 sign-off** (ceilingSurface/recess/lighting readers; CV2-23
  coffered/grid may build on rings; merge order with CV2-23 C6a agreed first, as 8a §13).
- Plan and phone rendering: rings are already one `<path fill-rule="evenodd">` for raised areas (8a); ceiling areas use the same
  component. Native `FloorPlanCanvas.tsx` draws ceiling holes the same way.
**API:** the ceiling `holes` pass through `buildDocument` (shift: all vertices, 8a §10), `normalizeHoleWinding`, the vertex-budget
precheck before derive, and `ceilingShapeChanged` (geometry; holes **are** geometry, not display keys). Marker below (§7).

## 6. Decision 6: rect <-> split, and per-area door lift in the list rows

**rect <-> split** (8a says rect<->split is the one conversion 8a has, but `areaListDraft.ts` / `AreaRow.tsx` export **no converter**,
verified by grep, so 8b owns it; the list row and the plan toolbar both call it). A split's region is the whole room on one side of a
chord, not a rectangle, so the conversion exists only where the two are **equal**:
- **rect -> split ("Çizgiyle tanımla")**: for each of the 4 rect edges that is **not** on a room wall, build a candidate
  `split` through that edge (a, b = the edge ends, `side` toward the rect), `deriveSplitRegion`; offered when the derived region's area
  differs from the rect by <= 1 cm^2 x edge count (rect touches the walls on the other three sides). Exactly one valid edge is
  offered directly; two or more: the user taps the edge in the plan. Otherwise the action is disabled with "Bu dikdörtgen duvardan
  duvara değil; çizgiyle tanımlanamaz". The result keeps id, level and `transition`.
- **split -> rect ("Dikdörtgene çevir")**: when the derived region is an axis-aligned rectangle (4 vertices, right angles within
  1 cm); `x,z,width,depth` from the bbox, the line keys omitted. Bands the same. Otherwise disabled with the reason.
- Both are pure (`areaEdit.ts`: `rectToSplit`, `splitToRect`), property-tested round-trip: rect -> split -> rect is identity at 1 cm.

**Per-area door lift** (`liftOpeningsToRaisedFloor`, `raisedSideDraft.ts:148`; the note and button are in `AreaRow.tsx:212`): 8a
counts doors per row via `openingsBelowRaisedFloor({... raisedAreas: [a]})` but `liftDoors` is **one boolean for the section**, so
"lift" would lift every area's doors. 8b: `liftDoors: Set<areaId>`; the row button toggles its own id; at save, for each id in the set
the openings of **that area only** (`openingsBelowRaisedFloor` with `raisedAreas: [thatArea]`) get `sillHeight` = that floor
height and `height = min(height, ceilingHeight - floor)` (the existing rule); an opening listed by two areas takes the **higher**
sill. The plan also shows the affected openings of the selected raised zone in amber with the row's note, so the owner sees which
door "will be lifted". The openings go in the same marked save (`openings` in the same PATCH, as 8a does). Test: two raised areas,
doors under each, lift one only; an opening **straddling two raised areas where only one is lifted** (its sill becomes that area's floor height; if both are lifted the higher wins); unlift (toggle) before save changes nothing.

## 7. Decision 7: stale clients and markers (8a §9) for the new fields

- **New wire fields:** only ceiling `holes` (existing key, new acceptance). No new keys otherwise: handles write the existing
  `polygon, holes, split, bandSplit`.
- **Marker `shapes: 3`** ("this client knows ceiling `holes`"; `UpdateRoomDto.shapes` is already `@Min(2) @Max(9)`, verified at
  `room.dto.ts:385`). The 8b web sends `shapes: 3` **only when the draft room has a ceiling area with `holes`**, else `2`.
- **8a client against a ring (verified in code, accepted and documented):** an 8a web that loads a room holding a ceiling ring keeps
  `holes` in its draft rows, but its own `validateCeilingAreas` refuses them (`CEILING_HOLES_UNSUPPORTED`, `ceilingAreas.ts:~613-615`),
  so it **cannot save ceiling areas of that room until it is updated** (a refresh to the 8b bundle). The raised list and every other
  field still save. The server rule for `shapes == 2` with stored holes: the payload is the full list; an area whose geometry is
  unchanged at 1 cm keeps its stored `holes` (restored by id); a changed outline **drops** them (a user edit).
- **Migration table:**

| Client / server | Behaviour |
|---|---|
| **Old web** (before 8a, unmarked) | As 8a §9: unmarked rules; a stored ring is restored by id when the rectangle matches; it never sees rings (draws the bbox) |
| **8a web + old API** (before 8b, 8a API) | Ring cannot exist (the API refuses holes on ceilings); the 8b add-hole action is hidden by the gate; nothing changes |
| **8a web + 8b API** | Rings can exist (made by an 8b web elsewhere); the 8a web cannot save ceilings of such a room until refreshed (above); can still save floors; a new ring from it is refused 400 `CEILING_HOLES_UNSUPPORTED` (it cannot make one) |
| **8b web + 8b API** | Rings made and saved with `shapes: 3` |
| **8b web + 8a API** | Gate hides "Orta açıklık ekle"; a `shapes: 3` payload is never sent |
| **Phone native** (`HomeRoomOpenings`, `FloorPlanCanvas`) | Read-only: draws rings (evenodd), shows a ring-count line, sends the full list + `shapes: 2` as in 8a step 4; a ring in the list is round-tripped unchanged (restored by id) |

- **Gate:** the "Orta açıklık ekle" action (ceilings) is hidden unless the API reports the marker as supported (the 8a gate,
  `areaListGate.ts`, gains `ceilingHoles`), so the web never creates rings against an API without §5; deploy API + web together
  (`forbidNonWhitelisted`), the phone native review after (it only renders).
- **Stored rings on a not-yet-updated reader** (old API zod keeps `holes` in `AreaBaseSchema`, but old engines treat the ring
  as filled, like raised in 8a **(unverified for a rolled-back API)**): accepted, forward-only, recorded as in 8a.
- Native phone reader (`HomeRoomOpenings.tsx`) shows a ring-count line; no change to saves (8a step 4 sends the full list).

## 8. Decision 8: accessibility and strings

**Accessibility (basics, decided):**
- Handles are real focusable elements (`role="button"`, `tabindex=0`, `aria-label` e.g. "Köşe 2, Pencere duvarından 120 cm,
  Kapı duvarından 80 cm"); arrow keys nudge the focused handle **1 cm** (`Shift` 10 cm, `Alt` 5 cm grid); a chord-end handle moves along its wall (§1.3a), `Delete` removes a
  selected vertex, `Esc` deselects. In 3D the handles are not focusable; the list rows and the existing typed fields stay the
  keyboard route (so every edit stays possible without pointer drag, which is also the non-motor-friendly path).
- The live label text is also written to an `aria-live="polite"` region (throttled to 4 Hz) and to the HUD readout.
- Contrast: handles 3:1 against the plan background, red/blue states also use **shape** (dashed outline for refused) not colour only.
- Targets 44 px (§1.2), toolbar buttons >= 44 px; `prefers-reduced-motion` skips the camera flight into Düzenle.

**Strings** (`apps/web/src/i18n/locales/{tr,en}.json`, new `editor.areaEdit.*` and `editor.wallName.*`; TR first, EN for every key):
`edit` Düzenle, `done` Bitti, `snap` Yapış, `undo`/`redo` Geri al/Yinele, `selectHint`, `lookDown` Yukarıdan bak, `zoomIn` Yaklaş, `addStep` Basamak ekle,
`drawStepHint` "Basamağın iki ucunu çiz.", `pickSide` "Hangi taraf yükselsin?" (ceiling: alçalsın), `high`/`low`, `addVertex`, `deleteVertex`,
`minVertices`, `maxVertices`, `addHole` Orta açıklık ekle, `deleteArea`, `toFree` Serbest şekil, `fromLine` Çizgiden ayır, `toRect` Dikdörtgene çevir,
`rectToSplit` Çizgiyle tanımla, `notWallToWall`, `detachedFromGroup`, `reverted` "Şekil geçersiz olduğu için eski haline döndü: {{reason}}",
`snappedCorner`/`snappedWall`, `angle`, `length`, `wallBadge` "Duvar {{n}}", `liftDoorsRow`. `wallName`: `fromDoor|fromWindow|fromPassage`
"Kapı duvarından {{cm}} cm" (and the others), the numbered twins `fromDoorN` "Kapı duvarından (Duvar {{n}}) {{cm}} cm", `fromNumbered`
"{{n}}. duvardan {{cm}} cm", `onDoor|onWindow|onPassage` "... duvarında", `onNumbered`, `corner`, `door|window|passage`. Errors:
`editor.ceilingArea.errors.CEILING_HOLE_INVALID`, `CEILING_SHAPE_CONFLICT`; the old `CEILING_HOLES_UNSUPPORTED` text (tr.json ~l.3759) stays.
Mobile locale path **(unverified)**; no new mobile string (native stays read-only).

## 9. Decision 9: tests per layer

**scene-engine (`areaEdit.test.ts`, `areaEdit.property.test.ts`, `areaEdit.performance.test.ts`, `ceilingHoles` twins):**
- Pure model `applyDrag(room, kind, area, handle, point, {snap})`, `snapPoint`, `liveCheck`, `labelsFor`, `rectToSplit`, `splitToRect`,
  `toFree`: unit tests per row of §1.3 and §4 (each shape x each handle), snap precedence (corner beats wall beats vertex ...),
  angle snap at 3 deg boundaries, `Yapış` off, per-frame px-to-metre conversion given a fixed `metresPerPx`.
- **Property tests** (seeded, fast-check or the repo's fuzz style as in `areaSteps.fuzz.test.ts` **(unverified: library)**):
  (P1) any drag sequence of any handle on any room (rect, L, T, 40-vertex) yields either `unbuildable` or an area for which
  `validate*` raises no `*_POLYGON_INVALID` / `*_SPLIT_INVALID` / `*_OUTSIDE`; (P2) committed points are on the 1 cm lattice and
  inside the room (§4 rounding rule); (P3) split/band: derived region equal to a re-derive from 1 mm and from 1 cm rounded points
  (verdict identical, as 8a F3); (P4) rect -> split -> rect identity; (P5) `ring` area sum = outer - holes; (P6) labels: distances
  equal an independent brute force; interior labels name two non-parallel walls; on-wall points name the host; (P7) wall names stable
  under adding an unrelated opening, change correctly when a door is added; duplicates get numbers; (P8) 0/1-area rooms: the
  stored document after a no-op edit is byte-identical to the input.
- Ceiling holes (§5): validator codes one test each; `ceilingElevationAt` in and out of a hole; `ceilingFaces` min with a hole;
  extrude hole path (1 and 8 holes) soffit area = outline - holes, hole risers count, **all legacy hashes unchanged**; each reader
  of §5 one holed case in `areasReaders.test.ts`; perf: `validateCeilingAreas` at 64 areas with 8 rings of 8 holes <= 8a's 80 ms.
**API e2e (`keyif_roomplan_e2e`, Redis 13):** ceiling ring round-trip, origin shift of `holes` (`POST /rooms/polygon` non-zero origin,
PATCH `floorPolygon` only), `shapes: 3` table of §7 (accept, 8a-client restore, 8a-client new ring refused, unmarked), vertex budget
before derive, `ceilingShapeChanged` on a hole edit loads designs, `groupId` edit does not.
**Web (jsdom + pointer events):** `AreaEditLayer.test.tsx` (select/cycle, rect corner = one history entry, chord-end drag with live labels,
`addStep` by two-point draw, vertex add/delete, min-vertex refusal, snap toggle persistence in try/catch, unbuildable revert + toast, red kept,
second finger cancels), `wallNames.test.ts` (door/window/passage/none, duplicates, >12 walls, re-index), per-area lift set, redo in
`areaListDraft.test.ts` (commit clears `future`, reset after save), `memo` (unchanged areas 0 renders per move, `Profiler`), 44 px targets,
keyboard nudge, `aria-label`s, phone-width layout, 32 + 64 areas render.
**3D:** `AreaEditHandles3D.test.tsx` with the R3F test kit used by `CapturedDrag.ui.test.tsx` **(unverified: its harness)**: handle press
disables orbit via `areaEditDragging` only (the scene `dragging` stays false), second pointer cancels, polar limit disables handles.
**Perf harness:** §3 (Node bound, scripted-drag in headless Chromium x4 throttle as a gate, phone measurement by the owner).

## 10. Decision 10: ordered implementation plan and sign-offs

Four reviewable steps, each committed locally after code, web and API reviewers; no push before the owner's go (8a/8c ship as one
PR chain; 8b follows on top, never in the same PR as 8a). **Step 2 (ceiling holes) is independent of step 1** and of steps 3-4 (it can
land first or alone); steps 3-4 need only 8a's list (step 3 of 8a) and step 1.
1. **Pure model (engine only, ships nothing visible):** `areaEdit.ts` (`applyDrag`, snap, live checks, labels, conversions,
   rounding rule, chord-end handles, the additive `ends` of `deriveBandRegion`), `wallNames`, tests P1-P8, `areaEdit.performance.test.ts`.
   Checks: scene-engine suite, 8a regression hashes unchanged.
2. **Ceiling holes (engine + API + web readers):** §5 and §7: validator, ceiling risers + golden, readers, `shapes: 3` rules,
   `areaListGate` flag, `api-client` regeneration (temporary swc build, never `pnpm openapi:export`), e2e. Caps and rules flip only in
   the API commit (the 8a pattern). **Forward-only; needs the owner's explicit go before any deploy** (and Katalog sign-off before the commit).
3. **Plan editing (web):** `areaEdit.store.ts`, `useAreaListDraft` over it, redo, `AreaEditLayer`, `AreaDragPreview`, toolbar,
   named labels, picker `wallLabels`, row conversions and per-area door lift, i18n tr/en, `?areaPerf=1`. **Behind a feature flag
   (`editor.areaEdit`, default off in production)**: flag off = today's plan, so a revert point exists without a deploy rollback.
   Checks: web tests, headless numbers, then the **iPhone 17 Pro measurement and retest** (ship gate, §3, §11).
4. **3D "Düzenle":** `AreaEditHandles3D`, `CameraRig` flag, `RoomShell` draft source, perf ladder; **same flag** (a separate
   `editor.areaEdit3d` sub-flag, default off). Checks: R3F tests, phone retest in 3D, numbers into `LV-8b-validation.md`.
Steps 3-4 are web only and revertible (a draft is never stored). Step 2 is **not revertible** once a room holds a ring.

**Sign-offs (before the commit of the named file, not before coding the rest):**
- **RoomPlan:** `CameraRig.tsx:743` (one condition), `FloorPlanView.tsx` (one child, one `memo` extraction), `RoomShell.tsx` (draft
  source), the new `areaEdit.store.ts` / `areaHighlight.store.ts` `selectedId`; `editor.store.ts` is not edited (confirm).
- **Katalog v2:** ceiling holes in `ceilingSurface`, `recessCeiling`, `ceilingHoles`, `defaultSpots`, `curtainRails`, ceiling risers in `extrude`
  (the lighting and recess readers), CV2-23 merge order.
- **M9:** none for the editor; `layout/*` read through the engine helpers already (8a); ring ceilings reach them via `ceilingElevationAt`
  (a heads-up message, not a sign-off).
- **Owner:** the "Düzenle" button placement and the unbuildable-revert vs keep-red split (§3); balcony naming (§13).

## 11. What only a human can test on the phone (retest list)

On the iPhone 17 Pro, WebView editor, with a one-area room and a 32 + 64 area room: (1) select by tap, overlap cycling, deselect;
(2) drag rect corner/edge/body, labels name the right walls live; (3) draw a diagonal step by two touches, see the dashed wall-to-wall
chord, pick the side, drag each chord end along the walls, 45 deg guide, snap on/off; (4) second and third step (parallel, diagonal), a
band, drag its lines; (5) free polygon: add/drag/delete vertices, drag outside the room (red, reverts on release), overlap (red kept);
(6) ring ceiling: add "Orta açıklık", drag a hole vertex, look in 3D; (7) 3D Düzenle: orbit away from handles, drag a handle, second
finger cancels, pinch zooms; (8) thumb hits 44 pt targets, no accidental edits while scrolling the sheet by its grabber; (9) undo/redo
over five edits, save, reopen; (10) per-area door lift; (11) "Ölç" in plan and 3D with 32 + 64 areas, screenshot the JSON.

## 12. Compatibility, risks, rollback
No schema version bump; `shapes: 3` is additive; rooms with 0/1 area stay byte-identical (P8). Risks: iOS WebView pointers (retest), heavy
release rebuild (ladder), shallow polar angle (blocked with a hint), overlapping hit targets (zoom hint), draft-store lifetime (tested).
Rollback: flags for steps 3-4; step 2 forward-only (§10).

## 13. Unverified, open questions for the owner and architects

**Unverified in code:** WKWebView pointer behaviour for plan and 3D drags; `DimensionLine` props; `RoomShell` room-source selection; the validators' exact in-room predicate (1e-5 tolerance
assumed from `wallCoincidence.ts`); the property-test library; the R3F test kit; remote Web Inspector on the phone; an old API's
read of ring ceilings; mobile locale file path; `getCoalescedEvents` on iOS 16.

**Open questions (a default is set in the text; confirm or overrule):**
1. The test phone is the owner's iPhone 17 Pro (iOS version to record); budget numbers are targets until measured there (ship gate).
   **In plain words for the owner:** "as many points as you like" means a free shape of **up to 64 corners** (a hole up to 32), and as many separate steps as 32 floor / 64 ceiling zones allow; a step line itself is always wall to wall.
2. Balcony: should "Balkon kapısı duvarı" exist? It needs a balcony `OpeningKind` (model change, RoomPlan/Katalog). Default: no.
3. Should step lines and ring holes also measure from **interior walls and columns** (`structures`)? Default: room outline walls only.
4. Unbuildable edits revert and issues stay red (§3): confirm with the owner after the first phone test.
5. `Yapış` default **on**; 5 cm grid and 12 px tolerance are my numbers (not from the owner).
6. Rise cascade and platform-on-step (8a open 2 and 3) stay out of 8b; a free polygon with a hole **can** now express a platform on a step by
   hand (a ring around a step, a platform inside), which 8a refused: owner to confirm that this by-hand route is enough.
7. A room-draft leave-guard (unsaved changes on closing the sheet) is not verified to exist; default: none added.

## 14. Step 3 as built (web plan editor): amendments to the text above
- **No global undo shortcut.** `editorShortcuts` already binds Ctrl/Cmd+Z to the scene's undo; the plan editor uses the toolbar buttons (Geri al / İleri al) only, so one key never undoes two things.
- **No dimming of the dragged zone** (§3); the preview outline is drawn over it. No `memo` extraction of the plan's per-area drawing: `FloorPlanView` does not re-render per pointer move at all.
- **`?areaPerf=1`** works only in a dev build or with `VITE_AREA_PERF=1`; never in production builds.
- **"Orta açıklık ekle"** is raised-only until step 2 lands; since step 2 it is offered for ceiling areas behind `ceilingHolesEnabled` (see §15).
- **Overlapping handle discs** (< 44 px apart): the handle nearer the press wins; there is no "Yaklaş" hint and the zone stays draggable.
- **Tap cycling:** a tap inside the selected zone also cycles to the next zone under the finger (smallest first); a lone zone stays selected. A press-drag-release on empty floor is not a tap.
- **Keyboard nudge** follows §8: 1 cm, Alt 5 cm, Shift 10 cm; the first nudge rounds the handle to the cm lattice. The new handle name is announced in the live region.
- A second finger never starts a drag; a missed mouse button-up, blur, pointercancel and lost capture cancel or finish the gesture. While a list row does not parse, the plan editor is frozen. Deleting a grouped zone deletes its group (as the list does), undoable.
- Flag: `VITE_AREA_EDIT=1` (`areaEditEnabled`), default off.

## 15. Step 2 as built (ceiling holes): amendments and rollout
- **Faces:** a ring is emitted by `ceilingFaces` as its earcut region triangles (flat faces; one additive branch in `ceilingSurface.ts`, helpers in `ceilingRings.ts`); `extrudeRoom` draws ONE soffit mesh with hole indices, outer risers unchanged, one riser per hole edge facing into the hole.
- **The hole's edge belongs to the ring** (`pointInRegion`): a wardrobe exactly the hole's size is lowered at its edge; one wholly inside the hole sees the main ceiling.
- **Holes need a free polygon** (a rectangle ring is its corners as `polygon`); a ring cannot carry `split`, `bandSplit` or `transition` (`CEILING_SHAPE_CONFLICT`, `CEILING_TRANSITION_INVALID`). Holes must be 2 cm apart (raised and ceiling), net area >= 0.05 m2, and the triangulation must cover the region (self-check).
- **Marker:** below `shapes: 3` the API restores an unchanged ring by id, drops the holes of a changed outline and refuses new or changed holes (400 `CEILING_HOLES_UNSUPPORTED`). The web sends `3` whenever the ring gate is on, the stored room holds a ring or the draft does.
- **Gate / rollout:** the API sends NO `shapesSupported` yet. The web gate is `VITE_CEILING_HOLES=1` or an existing ring in the room. Rollout: (1) deploy API (ring rules), (2) regenerate api-client, (3) deploy web with `VITE_CEILING_HOLES=1`, (4) phone native review after. Not revertible once a room holds a ring; needs the owner's go.
