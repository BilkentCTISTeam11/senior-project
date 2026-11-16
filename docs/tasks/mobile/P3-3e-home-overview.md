# P3-3e — home overview: outside → level → room → editor

Status: spec, rev 2 (2026-11-10): §8 holds the changes from the building-architect and software-architect reviews and
overrides §2–§6 where they differ. Closes vision §9 question 7: the owner defined P3-3e on 2026-11-10 by a reference
video (a property site: the building from outside, a storey slides out as a furnished cut-away, the camera drops into
a room, a strip of the other rooms below). His words: the exterior and the whole floor's rooms shown "without
strain", then a tap on a room opens it in our design editor. Vision §9 decision 8 already says: navigation zooms in
rather than walking; the facade is shown.

The reference is made of pre-rendered images. Ours is the live geometry of the scanned home, so it is to scale, it
follows edits, and a room opens in the editor. It will not look photoreal; the quality bar is: no holes, no flicker,
smooth camera, readable rooms.

## 1. Today (verified)

- Web `homes/:id` → `HomeDetailPage.tsx`: Plan / 3D tabs, level tabs, `HomeDollhouse` (three, `frameloop="demand"`,
  drei `OrbitControls`, camera fly by a hand-written rAF loop, `FLY_MS = 400`, reduced motion → instant).
  `levelMode: 'upTo' | 'only'`, `focus`, `onSelect(spaceId)`; a selected room opens a side panel with "Open in editor"
  (`useOpenRoom`: latest design, or a name dialog that creates one; `QUOTA_EXCEEDED` → `/plans`).
- Phone `homes/[id]` is the native 2D plan; "3B" pushes `homes/[id]/3d`, a WebView of `/embed/home/:id`
  (`EmbedHomeView.tsx`), which posts `homeRoom/selected`; the phone shows an action sheet (openings, open in editor,
  rename).
- `packages/scene-engine/src/homeDollhouse.ts`: `extrudeRoom` per placed room; no ceilings, no roof, no exterior,
  no furniture. Walls hide by camera angle.

## 2. What the user gets

One view with four stages; each change of stage is one camera move (and, between 1 and 2, the levels moving apart).

1. **Outside.** The whole home closed: every level, all walls, a roof. Slow orbit by drag. A level list at the side
   ("Zemin kat", "1. kat", …), and the levels themselves can be tapped.
2. **Level.** The chosen level slides clear of the others (they fade to a ghost above/below), its ceiling is off, the
   camera looks down at about 55°. Every room of the level is visible with its name and area on the floor. Furniture
   of each room's latest design is drawn (§5).
3. **Room.** A tap on a room: the camera drops towards it, the other rooms dim, a card shows the room name, area, the
   design's name (or "Henüz tasarım yok"), a primary button **Tasarla** and a "⋯" menu (the present actions:
   openings, rename). A strip of the level's other rooms sits under the card; a tap flies to that room.
4. **Editor.** **Tasarla** (or a second tap on the focused room) opens the room in the editor through the present
   `useOpenRoom` / `openRoom` path. A room without a design asks for the design name first (it uses design quota, so
   it is never created by the first tap).

Back goes one stage up (browser back and the phone's back as well). The stage, level and room are in the URL
(`?v=out|level|room&level=…&room=…`) so a reload or a shared link lands on the same view. A home with one level
starts at stage 2; a home with one room starts at stage 3. The 2D plan stays as a tab.

## 3. Engine (part e1): the closed home

New module `packages/scene-engine/src/homeShell.ts`, pure, tested:

- `levelOutline(home, levelId)` → rings: the union of the level's placed room floor polygons, each grown by its wall
  thickness, then closed by 0.4 m (grow, union, shrink) so the gaps between neighbouring rooms (wall cores, door
  reveals, unscanned shafts under 0.8 m) are filled. Uses `polygon-clipping` (already a dependency).
- `homeShellMeshes(home)` →
  - per level a **cap**: the outline as a slab at the level's top (the highest ceiling of its rooms), 0.2 m thick; the
    cap of the top level is the roof (flat in v1); where the level above is smaller, the cap is a terrace;
  - per level a **skirt**: vertical faces along the outline from floor to cap **only where no room wall lies within
    0.35 m outside-in** (so room walls with their window and door cut-outs stay the facade and the skirt only closes
    what would be a hole);
  - a **ground plate**: the lowest outline grown by 3 m, at the lowest floor.
- Rooms keep coming from `homeDollhouseRooms`. In stage 1 all walls are shown (no hiding by camera angle) and the
  caps are on; glass in windows is a tinted pane (reuse the editor's window glass material if `extrudeRoom` exposes the
  opening rectangles, else a plain pane per opening).
- Unplaced rooms (`placed: false`) are not part of the shell.
- Budget: a 17-room, 4-level home builds in under 50 ms on a desktop and the shell adds under 5 000 triangles (test
  with a synthetic 4-level fixture; no owner geometry in the repo).

Not in v1: pitched roofs, balconies and garden from the exterior probe (P3-9), facade materials, surroundings. The
owner's tape values (P3-1-results §3h) are a later check, not an input.

## 4. View (part e2): stages and motion

- `dollhouseView.ts` gains a pure stage model: `stageFrame(stage, home, levelId, spaceId)` → camera frame, per-level
  vertical offset and opacity, caps on/off, wall mode. Level stage: levels above the chosen one move up by
  `1.2 × home height` and fade to 0 (not drawn at 0), levels below stay and dim to 35 %.
- One animation driver replaces the present `flyTo`: it interpolates camera frame, level offsets and opacities
  together over 700 ms (stage change) or 450 ms (room to room), ease in-out, interruptible (a new target starts from
  the current values). Reduced motion: instant. `frameloop="demand"` stays; the driver invalidates per frame.
- `OrbitControls` limits per stage: outside = full orbit, polar 20–85°; level = orbit ±60° around the level, polar
  25–70°; room = orbit around the room, zoom clamped to the room box × 1.5.
- Labels: room name and area as sprites or HTML overlays at room centroids in stages 2–3; they never overlap (drop the
  smaller room's label).
- Picking: stage 1 picks levels (any mesh of the level), stage 2 picks rooms (floor, as today), stage 3 picks the
  focused room (→ editor) or another room (→ fly).
- Web page: 3D becomes the first tab; the side panel is replaced by the room card and strip. Embed
  (`EmbedHomeView`): same component; `homeRoom/selected` is sent only for **Tasarla** (new field `action: 'design'`)
  and for "⋯" (`action: 'menu'`); both protocol copies and the parity test are updated; an old phone build that
  ignores `action` keeps opening its action sheet.
- Phone: `homes/[id]` opens on the 3D overview when the home has two or more placed rooms (the 2D plan is one tap
  away, and stays the first view for a one-room home or when the WebView fails to load).

## 5. Furniture in the overview (part e3)

- For the shown level only, each room's latest design is read (one batched request; no new endpoint if the existing
  design list carries item transforms and bounds, otherwise a slim `GET /homes/:id/overview-items`).
- Items are drawn as **boxes with the item's footprint, height and dominant colour** (from catalogue metadata; a
  neutral grey without it). No GLB loads in the overview: vision §4, what you see is what loads.
- Stage 3 loads the real models of the focused room only, replaces its boxes when ready, and frees them on leaving.
- A room without a design shows its captured objects as boxes if it has any, else it is empty.

## 6. Parts and order

| Part | Content | Check |
|---|---|---|
| e1 | `homeShell` engine module + tests | scene-engine unit, typecheck |
| e2 | stage model, animation driver, web page, embed, phone entry, protocol | web + mobile unit, protocol parity, device test E27 |
| e3 | furniture boxes, focused-room models | web unit, a load budget test |

e1 and e2 ship together as the first look for the owner; e3 follows.

## 7. Open points for the architect

Answered in the two reviews; see §8.

## 8. Rev 2 — decisions after the reviews (override the text above)

### 8.1 Shell geometry (e1)

- **Wall thickness** is the engine constant `WALL_THICKNESS` (0.1 m); there is no per-room thickness. The shell is
  labelled approximate massing, never a survey.
- **Outline** per level: `union(room polygons in the home frame, each grown by 0.1)` → `closed` = grow, union, shrink
  by 0.15 with a new `offsetRing` helper (both signs, both orientations, followed by a `union` of the ring to clean
  self-intersections; the 1e-7 snap-retry pattern of `stairwell.ts:168-195`) → `gaps = closed − outline`. Holes of
  `closed` under 2 m2 are dropped. If anything throws, fall back to the grow-only outline. Tests: L-shape, two wings
  0.5 m apart, a courtyard, rooms rotated a few degrees against each other.
- **Outdoor spaces** (space kind OUTDOOR and balcony/terrace room types; verify the enum values) are not part of
  outline, cap or gaps. They are drawn as their floor slab plus a parapet 1.10 m high.
- **Gaps** are prisms from the level floor to the cap bottom with side faces only on gap edges that lie on the
  boundary of `closed` (other edges are coplanar with room walls).
- **Wall top-ups:** where a room's wall top is below the cap bottom, a face closes the slit from the wall top to the
  cap bottom on outline edges.
- **Caps:** `cap(L) = outline(L) − outline(L+1)` (the upper outline shrunk by 0.05), its top at the next level's
  floor minus 0.1; the top level's cap is its whole outline at its highest absolute ceiling (`transform.y + height`),
  flat in v1 even over sloped ceilings (state in the UI text that the roof is schematic). Rooms of a level whose
  absolute top is above the next level's floor (double height, split stair halls) are subtracted from that cap along
  with stairwell rings. Caps with holes are triangulated with `earcut` and a holes array (`stairwell.ts:318`).
- **Windows and exterior doors** in stage 1: plain dark rectangles from `room.openings` on walls that lie on the
  outline (WINDOW), a darker rectangle for DOOR; no frames or glass. `homeShellMeshes` takes the `DollhouseInput`,
  because `DollhouseRoomGeometry` drops the openings.
- **Baked meshes for stage 1:** rooms are baked into the home frame (`transformMesh`, `mergeMeshData`) as one wall
  mesh and one slab mesh per level with the floor tone as vertex colours, so stage 1 is about ten draw calls. Per-room
  meshes are kept only for the shown level in stages 2–3.
- **Budget test:** assert triangle counts (shell under 5 000; baked home under 15 000 for the synthetic 17-room
  fixture) and a generous time ceiling (500 ms); the real number is measured on the phone (E27).
- **Unplaced rooms** are not in the shell; stage 1 shows the note "N oda henüz yerleştirilmedi".

### 8.2 Stages, state and motion (e2)

- **New component `HomeOverview.tsx`**; `HomeDollhouse.tsx` only exports `buildGeos` and `RoomMesh`. The stair editor
  and the embed's `editor=1` branch keep `HomeDollhouse` unchanged, and `HomeDollhouse.test.tsx` stays untouched.
  `HomeDetailPage` shows the overview as the first tab and keeps the classic 3D (level mode switch, stairs card) and
  the plan as further tabs. `EmbedHomeView` uses the overview only when `!editor`.
- **URL:** `?stage=out|level|room&level=…&room=…` on `HomeDetailPage` only (`v` is taken by the phone's cache key).
  In the embed the stage is component state: `useBlocker` turns every navigation into a host `nav`.
- **Phone back:** the embed consumes `host/back` as "one stage up" and answers with `nav` of its own embed path (an
  in-prefix path is a no-op for the host and cancels its 1.5 s close timer); at the top stage it lets the host close.
  Covered by a test on both sides.
- **Fading:** no alpha on lower levels: they dim by lerping their colours towards the background (35 % strength).
  Upper levels slide up by `1.2 × (home top − home bottom)` metres with a short alpha ramp (`depthWrite = false`,
  `renderOrder` per level) and then `visible = false`. Materials are shared per level (wall, slab, structure).
  Lower ghost levels are clipped to their own height band so a double-height room does not poke through.
- **Stairs:** drawn when either of their levels is shown; in stage 2 the connected hall of the other level is drawn
  as a ghost, and the level view carries a tappable chip "Merdiven → 1. kat" that switches level.
- **Driver:** one `{from, to, t0, dur}` ref drives camera frame, level group `position.y` and material values, with
  `invalidate()` per frame; picks are ignored while it runs; orbit limits switch at the end of a move. Stage 1 shows
  all walls; stages 2–3 keep the cut-away by camera angle.
- **Opening the editor is by the Tasarla button only** (no second-tap shortcut).
- **Labels** in stages 2–3: room name (the user's name, else the room type), net area in m2; level name (the level's
  own name) and elevation in the header; a 1 m / 5 m scale bar; the line "Yaklaşık, taramadan üretilmiştir". No north
  arrow (north is not captured), no wall dimensions, no compliance warnings, no furniture in stage 1.

### 8.3 Protocol and phone (e2)

- `homeRoom/selected` gains `action: z.enum(['design','menu']).optional()` in both copies; missing = `menu`. The
  parity test covers it (regex widened to `home(Stair|Room)`, block count 6, valid/invalid/missing samples).
- Phone: `openBySpaceId(spaceId, action = 'menu')`; `design` opens the room through `openRoom`, and when the room has
  no design it first asks for the design name in a dialog (today native `openRoom` creates a design silently with the
  room's name; that stays for other callers). The embed never navigates to the editor itself.
- Phone entry: `homes/[id]` opens the overview when `hasDollhouseRooms` is true and the home has at least two placed
  rooms; a WebView load failure falls back to the 2D plan.

### 8.4 Furniture (e3, after e1–e2)

- New `GET /homes/:id/overview-items` (customer only, home ownership as `homes.get`): per placed room the latest
  design's id, name, `updatedAt`, and per item id, `productId`, position, `rotationY`, width/depth/height from the
  catalogue lookup; at most 200 items per room; no prices, no validation run; one `DISTINCT ON (room_id)` query plus
  one product query; `Cache-Control: private` and an ETag. OpenAPI and api-client change: generated outside the
  shared worktree's running API (the merge worktree), as in the earlier merge.
- Boxes use a neutral tone per product category: no dominant-colour field exists (a computed colour would be a
  catalogue ingest task, out of scope).

### 8.5 Commits

| # | Content | Depends on |
|---|---|---|
| C1 | `offsetRing`, closing and gaps helper + tests (`offset.ts`) | — |
| C2 | `homeShell.ts`, `transformMesh`, baked level meshes, tests, barrel export | C1 |
| C3 | stage model in `dollhouseView.ts` (`stageFrame`, interpolation, orbit limits) + tests | — |
| C4 | protocol `action`, parity test, phone bridge, `useHomeRoomActions` with the name dialog, strings | — |
| C6 | `HomeOverview.tsx` (level groups, driver, shared materials, picking, labels) | C2, C3 |
| C7 | web page: tabs, room card and strip, URL params, strings | C6 |
| C8 | embed (state-only stage, back handling, `action`) and the phone entry | C4, C6 |
| C5, C9 | overview-items endpoint; furniture boxes and focused-room models | later (e3) |

## 9. Rev 3 — owner's first look (2026-11-10)

Owner feedback on E27, verbatim intent: in the outside view he cannot tell which step he is in; in the level and room
views the walls should be cut down so the rooms' contents are fully visible, but not removed (70–80 % of the height
goes); the ground floor shows a blue "ceiling" that is not needed; after choosing a level he cannot tell whether he is
on a level or in another view, and needs a clear way to go one step out (level → outside, room → level) and in.

1. **Low walls in stages level and room.** The chosen level's room walls are cut at 25 % of each room's height
   (min 0.5 m, max 0.8 m above the room floor), every wall, no cut-away by camera angle in these stages. Door and window
   cut-outs stay as far as they reach. The cut is a horizontal clipping plane on the chosen level's wall materials
   (structures and raised floors keep their own height up to the same cut); the cut edge reads as a wall top (the
   materials are double-sided; a slightly darker top band is optional). Stage 'out' keeps full walls. The transition
   animates the cut height together with the camera (full height → cut on the way in, back on the way out).
2. **No blue ghost.** The translucent ghost hall of the other level (`GHOST` #8fb0d6) is removed. A stair shows only
   its own mesh; the "Merdiven → {level}" chip stays as the way to the other level.
3. **Where am I, and up/down.** One navigation bar, the same on the web page and in the phone embed (inside
   `HomeOverview`, so the embed gets it too; the web page drops its own duplicate bar parts):
   - a breadcrumb `Ev › {level name} › {room name}`; the current crumb is bold, earlier crumbs are buttons that go
     there; the stage is also named in words before it ("Dışarıdan", "Kat", "Oda") so it reads at a glance;
   - an "out" button (`‹ Ev` / `‹ {level name}`), the same as Back;
   - a one-line hint for the next step: stage out "Bir kata dokun", level "Bir odaya dokun", room "Tasarla ile
     düzenle";
   - stage out also lists the levels as buttons; stage level shows the neighbouring levels as `▲ {upper}` /
     `▼ {lower}` buttons so levels can be switched without going out;
   - the bar sits at the top of the canvas, never covers the room card, works at phone width (wraps to two lines),
     buttons at least 44 px.
4. **Free 360° orbit in every stage** (owner 2026-11-10): no azimuth limit in out, level or room (`azimuthRange` is gone from the
   stage targets, the controls get ±Infinity); the polar and zoom limits stay.

## 10. E31 (owner, 2026-11-13): a chosen level stands on the ground; the stair shows on both of its levels
- "Kat seçildiğinde zeminde görünsün": in the level and room stages the ground plate rides up to the chosen level's own lowest floor
  (`StageTarget.groundLift`, interpolated with the stage move; 0 outside and on the lowest level; indoor floors only, as the plate itself). The level's height above the storey
  below is no longer shown. The base ground plate stays under the lowest floor.
- The raised plate has a hole at every stairwell that arrives on the level (`homeLevelGrounds`), and a far larger depth-only plane
  around it hides everything under the raised ground. So the flight of a stair that arrives on the chosen level is drawn too
  (`mainHidden` is gone): it is seen going down through the opening, standing on the base ground, and nowhere else. On its lower level
  the flight is drawn rising to the upper floor, as before.
- Not changed: the cross-section of a lower storey at the chosen floor (`contextBand`), the low walls and their caps, the stair chip.
