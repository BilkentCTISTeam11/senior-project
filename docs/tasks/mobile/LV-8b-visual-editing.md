# LV-8b — Visual in-room editing of zones, steps and bands (spec)

Status: rev 1, 2026-11-14. Implementation spec for part 8b of `LV-8-surface-design-plan.md` (rev 2, §4b, §4c, §5). Builds on
`LV-8a-many-zones-editors.md` (rev 2) as **coded on `feature/lv-8a-engine` HEAD `c746159d`** (engine, API, web lists). Reads
`LV-4m-raised-side.md` (split picker), `LV-5c-diagonal-ceiling-step.md` (`deriveSplitRegion`), `LV-8c-closed-faces.md`. Spec only;
nothing is approved for coding. Claims I did not verify in code are marked **(unverified)** and collected in §13.

## 0. What the owner said, and what this part answers

| Owner (relayed) | Answer in this spec |
|---|---|
| Typing coordinates is unusable; he cannot see those positions in the room | Zones are edited by dragging handles in the plan and in 3D (§1) |
| He did not know which wall a diagonal step starts from, or what it is measured from | Every handle shows named distances, "Pencere duvarından 120 cm" (§2); the picker's "köşeden" text is replaced |
| Several steps, diagonal or straight, as many points as he likes | Draw-two-ends adds a step (8a `addStep`); free polygons take any vertex count up to 64 (§1.4, §4) |
| Edit zones directly; bands' lines editable | Select a zone, drag corner/edge/line-end/vertex handles (§1.3) |
| Ceiling holes | Ring-shaped ceiling areas (§5) |
| Rect <-> split; per-area door lift | §6 |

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
- **Orbit vs drag conflict rule (decided, one sentence):** a touch or mouse press that starts **on a handle's 44 pt hit target**
  edits; a press that starts **anywhere else** orbits/pans as today; a **second finger** always cancels an edit in progress
  (the edit reverts to its start, like `isMultiTouchGesture` in `DraggableOpening`) and the camera takes over. Pinch always zooms.
- **Do not reuse `setDragging`.** Verified: `setDragging(false)` runs `validateEditorScene` on the whole scene and manages
  `dragStartScene`/undo for scene items (`editor.store.ts:4339-4390`). Area handles use their own flag in the new
  `areaEdit.store.ts` (§1.7); `CameraRig.tsx:743` changes from `enabled={!dragging && !transitioning}` to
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
and end handles blue, edge-mid "+" handles grey, the dragged one orange (same orange as the existing height handle, **(unverified)**).

### 1.3 Gestures (exact)
| Gesture | Effect |
|---|---|
| Tap on a zone fill (or its row in the list) | Select it. Tapping empty floor deselects. Overlapping zones (ceiling): the **smallest-area** zone under the finger is picked; a second tap on the same spot cycles to the next. The selection is shared with the list through `areaHighlight.store.ts` (gains `selectedId`) |
| Drag a **corner handle** | Rect: moves two edges (rect stays axis-aligned). Free polygon/ring: moves that vertex |
| Drag an **edge handle** (mid-edge, rect) | Moves that edge only (resize); on a free polygon an edge's "+" handle is an **add-vertex** gesture (below) |
| Drag a **step-line end** (`split`: a, b; `band`: first.a/b, second.a/b) | Moves that end; the line stays a straight line through the other end. The side shading follows live |
| Drag a **step line** (a 44 px wide invisible stroke along it, not its ends) | Translates the line (both ends by the same delta). For a `band`, only the touched line moves |
| Drag the **zone body** | Moves the whole zone: rect/free/ring translate all points; a `split`/`band` is **not** body-draggable (its region is derived: use the line drag); the body of a step zone selects only |
| **Add a step** | Toolbar "Basamak ekle": the user presses once on the plan, drags, and releases: that is end `a` and end `b` (a rubber line with live labels). Release opens the side choice: the two sides are shaded and tapped ("Hangisi yükselsin / alçalsın"), then the rise defaults to 15 cm (floor) / 10 cm (ceiling) and is edited in the row. The result is `addStep(room, kind, {a, b, side, rise})` (8a, pure); a refusal shows the code text and keeps the rubber line editable. Keyboard/list path is unchanged |
| **Add a vertex** | On a free polygon or ring: drag from an edge's "+" handle; the vertex is inserted at the press point and follows the finger. Tap on a "+" (no drag) inserts it at the edge midpoint. Cap 64 outer / 32 per hole vertices (named refusal) |
| **Delete a vertex** | Select a vertex (tap) then the toolbar "Köşeyi sil" (a long-press is not used: it conflicts with the system gesture on iOS **(unverified)**). Refused below 3 vertices (outer) / 3 (hole): the button disables with the reason |
| **Add a hole** (ring) | Toolbar "Orta açıklık ekle" on a free polygon, ring or rect: a square hole of 30 % of the shorter bbox side, centred on the label point, then editable like a polygon. Raised and ceiling areas; <= 8 per area |
| **Delete zone** | Toolbar "Alanı sil" (same text as the list's delete note) |
| Undo / redo | Toolbar arrows and `Ctrl/Cmd+Z`, `Shift+Z` on desktop; one gesture = one history entry (§1.6) |
| Cancel an edit in progress | Second finger, `Esc`, or dragging the handle back to its start does nothing special; release outside the SVG still commits (pointer capture) |

A step end that is released on a wall **stays on that wall** (it snaps, §1.5); an end released inside the room is stored as is.
A step line with both ends dragged outside the room is refused live (the label turns red).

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
("45 deg") appear. Corner/wall snaps win over angle snap. Rounding to 1 cm is applied **after** all snaps, with the in-room rule of §4.

### 1.6 Undo/redo and save
The 8a list draft stays the single source of truth: **handle edits write the same `ListDraft`** the rows use, so list, plan and 3D
always agree. History gains `future` (redo) in `areaListDraft.ts` (`History {past, present?, future}`; `undo`/`redo`, limit 20
stays); a drag commits **one** snapshot on release (the `coalesce` key of `commit` is `drag:<areaId>`), so one gesture = one undo
step. Edits are a **draft**: nothing is saved until the existing "Kaydet" (one marked PATCH, 8a §9). Leaving the page with an
unsaved draft uses the existing unsaved-change guard **(unverified: its name; same as 8a rows)**.

### 1.7 Structure (the core of this part)
8a keeps the draft in `useState` inside `useAreaListDraft` (verified), and `FloorPlanView` renders the **stored** `room`. 8b lifts
the draft into a store so the plan and 3D can edit it:
- **`apps/web/src/editor/areaEdit.store.ts`** (new, zustand like `areaHighlight.store.ts`): `{ history: History, selected: {kind, id}|null,
  vertex: number|null, snapOn, dragging: boolean, drag: DragPreview|null }`. `useAreaListDraft` becomes a thin hook over it
  (same API, so `AreaListSection`/`DimensionsTab` hunks stay small). The store is created when the Ölçüler tab opens and cleared
  when it closes or after save, like `areaHighlight`. `editor.store.ts` (RoomPlan) is **not edited**.
- While a draft exists, plan and 3D render the **draft room** (`draftRoomOf`, 8a keyed by id + revision, not `JSON.stringify`):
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
4. **Disambiguation:** if the same name is derived for more than one wall, the label appends the wall number used by the Ölçüler tab
   ("Duvar N", `editor.dimensions.wallN`, same index + 1): "Pencere duvarından (Duvar 3) 120 cm". Unique names stay clean.
5. **Fallback:** no openings -> "3. duvardan 120 cm" (`wallNumber` "{{n}}. duvar" + ablative). In edit mode every room wall also shows
   a small numbered badge on its middle so "Duvar 3" can be found; badges hide when the plan is zoomed out below 0.6.
6. Only **room outline walls** are named. Interior walls and columns (`structures`) are not measured against in 8b (open question 3).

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
- Units are **whole cm**. Live while dragging (computed from the preview point per animation frame, §3); in the **static** state the
  selected zone's handles each carry their two labels (at most 6 handles labelled at once: a free polygon with more vertices
  labels only the selected or dragged vertex), so the owner always sees "what it is measured from" without touching anything.
- For a step line: both end labels, plus the **angle to the host wall** and the chord length ("45 deg, 3,40 m") at the line midpoint.
  The side that rises/drops is shaded and tagged "Yüksek"/"Alçak" (floor) / "Alçak" (ceiling).
- The list row (8a) and `CeilingStepPicker` keyboard path switch from "köşeden" to the same names: the picker gets the
  `wallLabels` prop, replacing `editor.ceilingStep.fromCorner` text; the typed-cm field stays as an **alternative**, no longer the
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
- **When the full rebuild runs:** plan: **on release only** (the plan draws polygons, no extrude). 3D: on release, plus an optional
  **settle tick** while the finger is down: the mesh follows at an interval of `clamp(4 x lastRebuildMs, 100, 1000) ms` (so >= 10 Hz
  is never exceeded and a heavy room, where a rebuild takes 100 ms, falls to 2.5 Hz or release-only). The tick calls the same
  pipeline as release.
- **Release pipeline** (one pass, in this order): (1) round committed points to 1 cm with the in-room rule (§4); (2) build the new
  `ListDraft` snapshot (history entry); (3) `validateRaisedAreas`/`validateCeilingAreas` on the draft room (8a memoised per area
  object; 8a targets 30 ms / 80 ms); (4) publish the draft room to 3D (one `extrudeRoom`).
- **Validation outcome and the red state.** Two classes. **Unbuildable** (self-intersecting, outside the room, < 3 vertices, edge
  < 2 cm, line < 10 cm, crossing band lines, `BAND_INVALID`): the zone **reverts to its pre-drag shape**, a toast names the reason
  in the engine's text (`editor.raisedArea.errors.<code>` / `editor.ceilingArea.errors.<code>`, 8a §8) and the history gets no entry.
  **Validation issues** (overlap `RAISED_AREAS_OVERLAP`, `RAISED_NEIGHBOUR_SAME_HEIGHT`, headroom, `CEILING_OVERLAP_CROSSING`,
  `RAISED_NO_BASE`): the edit **is kept** (undoable), the zone outline turns red, the other area of a pair (`otherAreaId`) pulses,
  the code text shows under the toolbar, and "Kaydet" stays blocked (the 8a error badge). While dragging, only the live checks
  colour the preview (red = unbuildable now, blue = fine).
- **Budget (target, not measured):** a drag in a room with **32 raised + 64 ceiling areas** holds **>= 30 fps on the test phone**:
  frame delta p95 <= 33 ms and p50 <= 20 ms over 120 moves, no frame > 100 ms; release -> settled (rounding, validation, rebuild,
  paint) <= 300 ms; Node-side, `applyDrag` + live checks <= 0.5 ms per move at 64 areas (x3 on `CI`, like `layout/performance.test.ts`).
  Which device is "the test phone" (model, iOS version) is not stated in any doc I read: open question 1.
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
- **Perf ladder if the target is missed** (applied in order, each re-measured): skip labels of non-dragged handles; 3D settle tick
  off (release only); preview in 3D as outline only without `DimensionLine`s; cap live inside-room checks to the dragged
  polygon's own edges. Dropping below 30 fps in the plan with 96 zones is a stop for the owner's decision, not a quiet fallback.

## 4. Decision 4: how an edited zone is stored

One owner rule: **exactly one of** rectangle fields, `split`, `bandSplit`, `polygon` (+ optional `holes`) is stored (8a §3), and a
drag never changes the kind; only the explicit actions below do.

| Stored shape | Handles | Result of an edit (client) | Stored on save |
|---|---|---|---|
| **rect** | 4 corners, 4 edges, body | new `x,z,width,depth` rounded to 1 cm, width/depth >= 5 cm | rectangle fields only |
| **split** | 2 ends, line | new `a`, `b` rounded to 1 cm (the points the user placed; **not** moved onto walls unless snapped there); `side` unchanged | `split {a,b,side}` + the **derived** `polygon` and bbox (`deriveSplitRegion`, shown live and sent as today; the server re-derives and overwrites) |
| **band** | 4 ends, 2 lines | new `first`/`second` points; `deriveBandRegion` (crossing >= 1 cm from chord ends) | `bandSplit` + derived `polygon`/bbox (server re-derives) |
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
  Release: the validators (`*_POLYGON_INVALID`, `RAISED_AREAS_OVERLAP`, ...) per §3. An edit that would move a vertex outside is
  **clamped to the wall**: the vertex is projected onto the nearest room wall segment (named "Duvara yapıştı") rather than refused
  while dragging; it is refused only on release if the clamp still fails (concave notch). Raised areas may not overlap (overlap is
  red on release); ceiling areas may overlap (lowest wins, 8a §4) except crossing slopes.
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
  holes); **new ceiling risers along each hole edge**, facing the hole centre, from the soffit up to the surrounding ceiling
  height (the existing outer risers stay); rooms with no ceiling holes keep every hash (0/1-area and area + frame regression
  hashes are a hard gate, 8a §12).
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
doors under each, lift one only; opening spanning two areas; unlift (toggle) before save changes nothing.

## 7. Decision 7: stale clients and markers (8a §9) for the new fields

- **New wire fields:** only ceiling `holes` (existing key, new acceptance). No new keys otherwise: handles write the existing
  `polygon, holes, split, bandSplit`.
- **Marker `shapes: 3`** ("this client knows ceiling `holes`"; `UpdateRoomDto.shapes` is already `@Min(2) @Max(9)`, verified at
  `room.dto.ts:385`). The 8b web sends `shapes: 3` **only when the draft room has a ceiling area with `holes`**; otherwise it keeps
  sending `2`, so a rolled-back-before-8b API is not asked for more than it knows. Server rules:

| Payload | Rule |
|---|---|
| `shapes >= 3`, ceiling with `holes` | accepted (validators of §5) |
| `shapes == 2` (the deployed 8a web), stored ceiling area has `holes` | the payload is the full list; the 8a client cannot see rings (its validator refuses them, `CEILING_HOLES_UNSUPPORTED` locally), so it would send the ring back **without** `holes` (a bbox/outline) -> **treat like 8a's unmarked-restore row**: restore `holes` by id when the geometry is unchanged at 1 cm; a changed outline is a user edit and `holes` are dropped |
| `shapes == 2`, **new** ceiling `holes` in the payload | refused 400 `CEILING_HOLES_UNSUPPORTED` (as 8a emits today); the old bundle cannot create them anyway |
| unmarked | as 8a |

- **Gate:** the "Orta açıklık ekle" action (ceilings) is hidden unless the API reports the marker as supported (the 8a gate,
  `areaListGate.ts`, gains `ceilingHoles`), so the web never creates rings against an API without §5; deploy API + web together
  (`forbidNonWhitelisted`), the phone native review after (it only renders).
- **Stored rings on a not-yet-updated reader** (old API zod keeps `holes` in `AreaBaseSchema`, but old engines treat the ring
  as filled, like raised in 8a **(unverified for a rolled-back API)**): accepted, forward-only, recorded as in 8a.
- Native phone reader (`HomeRoomOpenings.tsx`) shows a ring-count line; no change to saves (8a step 4 sends the full list).

## 8. Decision 8: accessibility and strings

**Accessibility (basics, decided):**
- Handles are real focusable elements (`role="button"`, `tabindex=0`, `aria-label` e.g. "Köşe 2, Pencere duvarından 120 cm,
  Kapı duvarından 80 cm"); arrow keys nudge the focused handle **1 cm** (`Shift` 10 cm, `Alt` 5 cm grid), `Delete` removes a
  selected vertex, `Esc` deselects. In 3D the handles are not focusable; the list rows and the existing typed fields stay the
  keyboard route (so every edit stays possible without pointer drag, which is also the non-motor-friendly path).
- The live label text is also written to an `aria-live="polite"` region (throttled to 4 Hz) and to the HUD readout.
- Contrast: handles 3:1 against the plan background, red/blue states also use **shape** (dashed outline for refused) not colour only.
- Targets 44 px (§1.2), toolbar buttons >= 44 px; `prefers-reduced-motion` skips the camera flight into Düzenle.

**Strings** (`apps/web/src/i18n/locales/{tr,en}.json`, new `editor.areaEdit.*`; TR first):
`edit` "Düzenle", `done` "Bitti", `snap` "Yapış", `undo` "Geri al", `redo` "Yinele", `selectHint` "Düzenlemek için bir alana dokun.",
`lookDown` "Yukarıdan bak", `zoomIn` "Yaklaş", `addStep` "Basamak ekle", `drawStepHint` "Basamağın iki ucunu çiz.",
`pickSide` "Hangi taraf yükselsin?" (ceiling: "Hangi taraf alçalsın?"), `high` "Yüksek", `low` "Alçak", `addVertex` "Köşe ekle",
`deleteVertex` "Köşeyi sil", `minVertices` "En az 3 köşe gerekir.", `maxVertices` "En fazla {{n}} köşe.", `addHole` "Orta açıklık ekle",
`deleteArea` "Alanı sil", `toFree` "Serbest şekil", `fromLine` "Çizgiden ayır", `toRect` "Dikdörtgene çevir", `rectToSplit` "Çizgiyle tanımla",
`notWallToWall` "Bu dikdörtgen duvardan duvara değil; çizgiyle tanımlanamaz.", `detachedFromGroup` "Gruptan ayrıldı.",
`reverted` "Şekil geçersiz olduğu için eski haline döndü: {{reason}}", `snappedCorner` "Köşeye yapıştı", `snappedWall` "Duvara yapıştı",
`angle` "{{deg}} derece", `length` "{{cm}} cm", `wallBadge` "Duvar {{n}}", `liftDoorsRow` "Bu alanın kapılarını yükselt".
`editor.wallName.*`: `fromDoor` "Kapı duvarından {{cm}} cm", `fromWindow` "Pencere duvarından {{cm}} cm", `fromPassage` "Geçit duvarından {{cm}} cm",
`fromNumbered` "{{n}}. duvardan {{cm}} cm", `fromDoorN` "Kapı duvarından (Duvar {{n}}) {{cm}} cm" (and `Window`, `Passage`),
`onDoor` "Kapı duvarında", `onWindow` "Pencere duvarında", `onPassage` "Geçit duvarında", `onNumbered` "{{n}}. duvarda", `corner` "{{a}} ve {{b}} duvarlarının köşesi",
`door` "Kapı", `window` "Pencere", `passage` "Geçit". Errors: `editor.ceilingArea.errors.CEILING_HOLE_INVALID`
"Orta açıklık alanın içinde kalmalı ve diğer açıklıklara değmemeli.", `CEILING_SHAPE_CONFLICT` "Çizgiyle tanımlı alanda orta açıklık olmaz.";
the existing `CEILING_HOLES_UNSUPPORTED` text (tr.json l.3759) stays for old API answers. English equivalents for all keys
(`From the door wall 120 cm`, `From the window wall 120 cm`, `From wall 3 120 cm`). The mobile locale file path is **(unverified)**;
no new mobile string is needed (native stays read-only).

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
**Web (component, jsdom + user-event pointer events):** `AreaEditLayer.test.tsx`: select by tap (overlap cycling), drag a rect corner
(one history entry), step end (labels update), add step by two-point draw + side tap -> `addStep` called, add/delete vertex,
min-vertex refusal, snap toggle persistence (try/catch storage), unbuildable revert + toast, red-state keep, second finger cancels,
`wallNames.test.ts` (door/window/passage/none, duplicates, balcony-door window wall), row actions of §6 (per-area lift set), redo
in `areaListDraft.test.ts`, FloorPlanView `memo`: unchanged areas render 0 times per move (`Profiler`), 44 px targets (CSS
`min-width/height` assertions), keyboard nudging, `aria-label`s, phone-width layout (the 8a test), 32 + 64 areas render.
**3D:** `AreaEditHandles3D.test.tsx` with the R3F test kit used by `CapturedDrag.ui.test.tsx` **(unverified: its harness)**: handle press
disables orbit via `areaEditDragging` only (the scene `dragging` stays false), second pointer cancels, polar limit disables handles.
**Perf harness:** §3 (Node bound, scripted-drag in headless Chromium x4 throttle as a gate, phone measurement by the owner).

## 10. Decision 10: ordered implementation plan and sign-offs

Four reviewable steps, each committed locally after code, web and API reviewers; no push before the owner's go (8a/8c ship as one
PR chain; 8b follows on top, never in the same PR as 8a).
1. **Pure model (engine only, ships nothing visible):** `areaEdit.ts` (`applyDrag`, snap, live checks, labels, conversions,
   rounding rule), `wallNames` (pure part in the engine or `wallNames.ts`), tests P1-P8, `areaEdit.performance.test.ts`. Checks:
   scene-engine suite, 8a regression hashes unchanged.
2. **Ceiling holes (engine + API + web readers):** §5 and §7: validator, ceiling risers, readers, `shapes: 3` server rules,
   `areaListGate` flag, `api-client` regeneration (temporary swc build, never `pnpm openapi:export`), e2e. Caps and rules flip only in
   the API commit (the 8a pattern). Checks: engine + API e2e + legacy hashes.
3. **Plan editing (web):** `areaEdit.store.ts`, `useAreaListDraft` over it, redo, `AreaEditLayer`, `AreaDragPreview`, toolbar,
   named labels, picker `wallLabels`, row conversions and per-area door lift, i18n tr/en, `?areaPerf=1` instrumentation. Checks: web tests,
   headless scripted-drag numbers, phone-width and WebView smoke, then the **phone retest** (§11) for the plan.
4. **3D "Düzenle":** `AreaEditHandles3D`, `CameraRig` flag, `RoomShell` draft source switch, settle tick, perf ladder. Checks: R3F
   tests, then the phone retest in 3D and the measured numbers into `LV-8b-validation.md`.
Steps 3-4 depend on 8a step 3 being live (the list draft). Step 2 is **not revertible** once a room holds a ring (an older API
zod-keeps it but fills it, §7).

**Sign-offs (before the commit of the named file, not before coding the rest):**
- **RoomPlan:** `CameraRig.tsx:743` (one condition), `FloorPlanView.tsx` (one child, one `memo` extraction), `RoomShell.tsx` (draft
  source), the new `areaEdit.store.ts` / `areaHighlight.store.ts` `selectedId`; `editor.store.ts` is not edited (confirm).
- **Katalog v2:** ceiling holes in `ceilingSurface`, `recessCeiling`, `ceilingHoles`, `defaultSpots`, `curtainRails`, ceiling risers in `extrude`
  (the lighting and recess readers), CV2-23 merge order.
- **M9:** none for the editor; `layout/*` read through the engine helpers already (8a); ring ceilings reach them via `ceilingElevationAt`
  (a heads-up message, not a sign-off).
- **Owner:** the "Düzenle" button placement and the unbuildable-revert vs keep-red split (§3); balcony naming (§13).

## 11. What only a human can test on the phone (retest list)

On the test phone, in the WebView editor, with one raised area and one 32 + 64 area room (fixture room provided):
1. Select a zone by tap; select an overlapped ceiling zone twice (cycling); deselect on empty floor.
2. Drag a rect corner, an edge, the whole rect; labels read the right walls ("Pencere duvarından ..."), in cm, live.
3. Draw a diagonal step by two touches on the plan; pick the side; drag each end; confirm the labels say which wall it starts from;
   the angle guide at 45 deg; snap on/off.
4. Add a second and third step (parallel, then diagonal), a band; drag the lines.
5. Free polygon: add, drag and delete vertices; try to drag outside the room (clamps to the wall) and to overlap another raised zone
   (red on release).
6. Ring ceiling: add "Orta açıklık"; drag a hole vertex; look at it in 3D (risers around the hole).
7. 3D Düzenle: orbit with one finger away from handles; drag a handle; two fingers during a drag cancels it; pinch zoom still works.
8. Fingers: 44 pt targets are hit reliably with a thumb, no accidental edits while scrolling the sheet.
9. Undo/redo through five edits; save, reopen, same shapes; rename the room (shapes survive).
10. Per-area door lift: two raised zones with doors, lift one.
11. Run "Ölç" (`?areaPerf=1`) in plan and 3D with 32 + 64 areas and screenshot the JSON.

## 12. Compatibility, risks, rollback
- No schema version bump; no new top-level field; `shapes: 3` is additive. Rooms with 0/1 area stay byte-identical (tested P8).
- Risks: (a) iOS WebView pointer behaviour (retest list); (b) a heavy `RoomShell` rebuild on release (ladder); (c) Düzenle in 3D on a
  shallow polar angle (blocked with a hint); (d) overlapping hit targets in tiny zones (zoom hint); (e) the draft store lifetime
  vs the sheet (cleared on close/save, tested).
- Rollback: steps 3-4 are web only (revertible, a draft is never stored); step 2 is forward-only (§10).

## 13. Unverified, open questions for the owner and architects

**Unverified in code:** WKWebView pointer behaviour for plan and 3D drags; `DimensionLine` props; `RoomShell` room-source selection
and the exact orange of the height handle; the unsaved-change guard name; the validators' exact in-room predicate (1e-5 tolerance
assumed from `wallCoincidence.ts`); the property-test library; the R3F test kit; remote Web Inspector on the phone; an old API's
read of ring ceilings; mobile locale file path; `getCoalescedEvents` on iOS 16.

**Open questions (a default is set in the text; confirm or overrule):**
1. Which phone is "the test phone" (model, iOS)? Budget numbers are targets until measured there.
2. Balcony: should "Balkon kapısı duvarı" exist? It needs a balcony `OpeningKind` (model change, RoomPlan/Katalog). Default: no.
3. Should step lines and ring holes also measure from **interior walls and columns** (`structures`)? Default: room outline walls only.
4. Unbuildable edits revert and issues stay red (§3): confirm with the owner after the first phone test.
5. `Yapış` default **on**; 5 cm grid and 12 px tolerance are my numbers (not from the owner).
6. Rise cascade and platform-on-step (8a open 2 and 3) stay out of 8b; a free polygon with a hole **can** now express a platform on a step by
   hand (a ring around a step, a platform inside), which 8a refused: owner to confirm that this by-hand route is enough.
