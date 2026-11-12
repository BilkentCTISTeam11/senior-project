# P3-3 — Home view: plan, dollhouse, placement

Status: spec rev 2, 2026-11-09 (§6 architect review applied; it overrides §3–§5). Branch `feature/p3-0-home-model`. Overview for all of P3-3, with full detail for **P3-3a** only.

**Status (2026-11-10):** P3-3a (phone home plan, `bb7eb33a`, `18d2b419`), P3-3b (web home page and plan, `207e30cc`) and P3-3c (dollhouse on web `7559a0d4` and in the phone embed `f023ec96`; no back-swipe fix `d04b98c3`) are implemented and committed; the owner's phone tests through E20 passed (E13–E20 on 8–9 Nov 2026, recorded in this window's test page). **P3-3d** (manual placement) is not built. **P3-3e** (onboarding) is not built and waits for the owner's decision on Q7. Open items: [P3-open-items.md](P3-open-items.md).

**Origin.**
- P3-00 §8: "P3-3 Home view: 2D plan and 3D dollhouse on phone and web; plan-based onboarding and My Rooms".
- P3-2e (E16 passed 2026-11-09) delivered the list half: My Rooms by home and the home screen `homes/[id].tsx`.
  The mini plan was moved here (P3-2e §2 E2).
- P3-2 §5 table: rooms the capture could not place are saved with `placed: false`. "Manual placement is P3-3."

## 1. Today (verified 2026-11-09)
- **Data is enough for a plan.** `GET /homes/:id` (`apps/api/src/homes/dto/home.response.ts:47-80`) gives:
  - each space's level, `x`, `z` and `rotationY` (room frame → home frame, metres, radians about +Y), and `elevation`;
  - the room slice: `floorPolygon`, `ceilingHeight`, `openings`, `structureOpenings`, `structures` and `invalid`;
  - connections with `spaceAId`, `spaceBId` (null = to outside), `openingAId`, `openingBId` and `stale`;
  - levels with `sortOrder` and `elevation`.
- **The transform exists on mobile.** `homeDoors.ts:50-54` has `toHome` / `toLocal` (`rotateY(local, rotationY)` then
  `+ (x, z)`). The plan must use the same convention, so the server, the capture and the plan agree.
- **There is no home plan anywhere.**
  - `FloorPlanCanvas` (`rooms/FloorPlanCanvas.tsx`, react-native-svg + reanimated) draws one room in its own frame.
  - The web has no `/homes` route or home page at all (`apps/web/src/router.tsx`).
  - The web editor has a dollhouse camera preset for one room (`editor/three/CameraRig.tsx:38`).
- **Unplaced rooms cannot be told apart.**
  - `placed: false` is stored at the home origin (x = z = rotationY = 0) on its level
    (`home-capture.service.ts:112-125`).
  - The response has no flag for it. `captureManaged` is not exposed, and a user edit clears it anyway.
  - So an unplaced room is drawn on top of the room at the origin.

## 2. Parts
| Part | Content | Where |
|---|---|---|
| **P3-3a** | 2D home plan on the phone's home screen, per level; tap a room; mini plan in the My Rooms section; shared geometry | scene-engine + mobile |
| P3-3b | Web home page `/homes/:id`: the same 2D plan, levels, room actions, link from the web rooms list | web |
| P3-3c | 3D dollhouse from saved data: three.js on web; on the phone through the existing editor WebView | web + mobile |
| P3-3d | Manual placement: move or rotate an unplaced (or misplaced) room on the plan, snapping a door to a door | mobile + API |
| P3-3e | Plan-based onboarding (P3-00 §9 Q7 is still open: introduction screens, create-a-room routes, or both) | owner decision first |

Each part is spec → architect review → implement → review → phone test. Only P3-3a is specified below.

## 3. P3-3a design
### A1 Shared geometry (`packages/scene-engine/src/homePlan.ts`, new)
- A pure `homePlan(home, levelId)` returns, in the **home frame** (metres, x right, z down on screen):
  - `rooms[]`: `spaceId`, `roomId`, `name`, `kind`, `roomType`, `polygon` (home-frame corners), `centroid`, `area`,
    `invalid`, `placement: 'placed' | 'unplaced'`;
  - `walls[]`: the interior walls (`structures` of kind WALL), as home-frame segments with thickness and `hanging`;
  - `doors[]`: the door, passage and window openings, as home-frame segments with kind (from `openings` +
    `structureOpenings`);
  - `links[]`: the non-stale connections on this level, each as a segment between the two opening centres (or a
    marker at one opening for `spaceBId = null`, the entrance);
  - `bounds` of everything placed.
- **The transform** is `rotateY(local, rotationY) + (x, z)`, the same as `homeDoors.ts:50-54`. One helper is exported
  and `homeDoors.ts` is switched to it (no behaviour change; its tests must stay green).
- **Invalid rooms** (`room.invalid`) have no polygon. They are listed with `invalid: true` and are not drawn.
- **Unplaced detection (no schema change).** A room is `unplaced` when its placement is exactly the origin
  (x = z = rotationY = 0) **and** another room on the same level is also at the origin or overlaps it by more than 30 %
  of the smaller room's area. A home's first room legitimately sits at the origin; only a clash marks it.
  The room that keeps the origin is the earliest created space (the response order), and the others are `unplaced`.
  - Unplaced rooms are drawn in a strip to the right of the bounds, each in its own frame, with a "Yerleşmedi" /
    "Not placed" tag. They are not part of `bounds`.
- **Overlap note.** Two placed rooms overlapping by more than 30 % are still drawn where they are; `homePlan` marks
  both `overlaps: true`. That is a capture error, and P3-3d is the fix.
- Vitest coverage beside the file.

### A2 Home plan on the home screen (`HomeFloorPlan.tsx`, new, in `apps/mobile/src/rooms/`)
- **Placement:** at the top of `homes/[id].tsx`, above the level list, in a card.
- **Levels:** with more than one level, a segmented control of level names (in `sortOrder`) above the plan. The
  default is the lowest level that has rooms. One level: no control.
- **Drawing** (react-native-svg, same tokens as `FloorPlanCanvas`):
  - rooms filled with a light tint by `kind`/`roomType` and outlined; the name and area at the centroid when it fits,
    otherwise the name alone, otherwise nothing (the row list below still has it);
  - interior walls as thick lines, hanging walls dashed (as in `FloorPlanCanvas`);
  - doors and passages as gaps with a short tick, windows as a thin double line;
  - connections as a small dot at the shared door; the entrance as an arrow pointing outside;
  - unplaced rooms in the side strip with their tag; overlapping rooms with an orange outline.
- **Size:** width of the card; height `min(width × 0.8, 0.4 × window height)` in portrait, the plan fitted with
  10 % padding. Pinch zoom and pan as in `FloorPlanCanvas` (reuse `canvasTransform.ts`: `pinchScale`, `panOffset`,
  `canvasMatrix`, `screenToPlan`). Double tap resets.
- **Tap a room:** hit test with `screenToPlan` against the room polygons (smallest area wins). It opens the same
  action list as tapping the room's row (`roomActions` in `homes/[id].tsx`). Invalid rooms cannot be tapped.
  A tapped room is highlighted until the sheet closes.
- **Accessibility:**
  - The plan is one accessible element: "Kat planı: {level}, {n} oda" / "Floor plan: {level}, {n} rooms", with
    `accessibilityHint` pointing to the list below. The row list stays the accessible way to act on a room.
  - The level control has `accessibilityRole="tab"` items with the selected state.
  - Reduced motion: no animated reset.
- **Selected level and the list.** Choosing a level scrolls the list to that level's header. The list keeps showing
  all levels.

### A3 Mini plan in My Rooms (`(tabs)/rooms.tsx`)
- The section header of a multi-room home gets a 64 × 48 pt thumbnail of its lowest level (outlines only, no labels,
  no gestures, `accessible={false}`).
- The thumbnail needs the home detail. To avoid one `GET /homes/:id` per section on every list load:
  - the thumbnail uses `useHome(id)` with `staleTime` 60 s, as `useHomes`, and only for sections on screen
    (`FlatList`/`SectionList` viewability or simply the first 5 sections);
  - while loading or on error it shows a plain house icon. No error text.

### A4 Out of scope
- Moving, rotating or re-levelling rooms (P3-3d). The plan is read-only apart from opening the room actions.
- 3D (P3-3c), web (P3-3b), stairs between levels (P3-6), furniture on the plan.
- Editing openings on the home plan. The room sheet ("Açıklıklar ve duvarlar") stays the place for that.

## 4. Tests
- **Vitest (`homePlan.test.ts`):**
  - transform round trip, and the same result as `homeDoors` `toHome` for a rotated, translated room;
  - a two-level home: only the chosen level's rooms and links;
  - unplaced: one room at the origin alone is placed; two at the origin give the later one `unplaced`; an origin room
    overlapping a placed room by > 30 % is unplaced;
  - overlap flag on two placed rooms;
  - invalid room listed but with no polygon, not in bounds;
  - entrance link (`spaceBId = null`) and a stale link (not drawn);
  - hanging wall flag; window vs door kinds;
  - an empty level returns empty lists and null bounds.
- **Jest (mobile):**
  - the home screen renders `home-floor-plan` with one room path per placed room (`home-plan-room-{spaceId}`);
  - the level control appears only with two or more levels and switches the drawn rooms;
  - a room tap (simulated through the exported hit test) opens the same action list as the row;
  - an invalid room has no path and cannot be tapped;
  - unplaced rooms show the tag;
  - the My Rooms thumbnail shows the icon while loading and the outlines after;
  - accessibility label and tab roles.
- `homeDoors` tests stay green after the shared transform.

## 5. Phone test (E17)
1. Odalarım: the 8–9 November home has a small plan thumbnail in its section header.
2. The home screen: the plan at the top shows the rooms where they are in the flat, with their names; the doors
   between rooms line up.
3. Pinch, pan and double-tap work. Tapping a room opens its action list; "Açıklıklar ve duvarlar" opens the room
   sheet.
4. A home with two floors: the floor switch shows each floor.

## 6. Rev 2 (architect review, Sonnet) — overrides §3–§5 where they differ
- **R1 Server `placed` flag instead of the heuristic.**
  - Why: `capturePlacement` (`home-capture.rules.ts`) adds `R_y(rotationY)·originShift`, so a placed room is almost
    never at exactly the origin. The origin heuristic misses lone unplaced rooms and can demote real ones.
  - Migration (additive, new unique timestamp): `home_spaces.placed BOOLEAN NOT NULL DEFAULT true`.
    Backfill: `placed = false` where `capture_managed AND x = 0 AND z = 0 AND rotation_y = 0 AND elevation = 0` and
    another live space of the same home exists (best effort for rows saved before the flag).
  - `writeRoom` stores `placed = false` when `dto.placed === false`.
  - Every write of x, z or rotationY sets `placed = true`: the capture-layout PUT for a placed entry, space PATCH and
    move.
  - Exposed as `placed: boolean` in `HomeSpaceView` / `HomeSpaceResponse`; api-client regenerated.
  - API e2e: a `placed:false` capture reads `placed:false`; the layout PUT that places it reads `placed:true`; a
    PATCH of x/z reads `placed:true`.
  - A1 drops its heuristic. `homePlan` takes `placed` from the input; only the overlap flag is computed.
- **R2 Transform.** `homePlan` uses `spaceToHome` / `rotateY` from `@keyif/scene-schema` (`home.ts:58-75`), which
  `homeDoors.ts` already uses. No new transform helper and no change to `homeDoors.ts`. Home (x, z) maps straight to
  SVG (x, y) with no flip. Test an L-shaped, rotated, translated room against a hand-computed vertex.
- **R3 Thumbnails (A3).**
  - `rooms.tsx` is a `ScrollView` with `sections.map`: thumbnails only for the first 5 sections.
  - Query key `[...homeKey(id), summary.updatedAt]`, so a write that bumps the home refetches it; otherwise cached.
    At most 5 `GET /homes/:id` per list load. Detail reads do not run `sweepUser` (verify; note it in the test).
  - Single-room homes have no section and no thumbnail. The thumbnail skips unplaced rooms, walls and doors.
- **R4 Geometry.**
  - `homePlan(input: HomePlanInput, levelId)` takes a structural input interface, not mobile or api-client types.
  - Reuse `polygonArea`, `signedArea`, `pointInPolygon` from `scene-engine/src/polygon.ts` (check for an existing
    centroid first). The label point is the area centroid when `pointInPolygon` holds, otherwise the interior point
    found by a coarse grid sample.
  - Overlap: grid-sample estimate (32 × 32 over the intersection of the two bounding boxes), tolerance ± 5 %.
  - Outer openings: `openings[].wallIndex` is edge i → i+1, `offset` from its start (as `homeDoors.openingFrame`).
    Interior openings: `structureOpenings[].structureId` → `structures[]` footprint (x, z, rotationY, length);
    `offset` from the footprint's local −X end (`scene-schema/src/index.ts` structure-opening section). Skip an
    out-of-range `wallIndex` or a missing host.
  - Levels by `sortOrder`. Walls with `drop` are `hanging` (dashed).
- **R5 Hit test and accessibility.**
  - Pure `planHitTest(plan, point)` in `homePlan.ts`: smallest containing placed polygon wins; unplaced rooms in the
    strip are hit-testable too (they get the tag). Invalid rooms never.
  - The mobile view reuses `canvasTransform.ts` (`pinchScale` 0.5–4, `panOffset`, `canvasMatrix`, `screenToPlan`) with
    its own projection. Taps are ignored during a pinch.
  - The plan's accessible count is placed rooms only. Level items: 44 pt targets, `accessibilityRole="tab"`,
    `accessibilityState={{ selected }}`, TR/EN labels.
  - Default level: the lowest by `sortOrder` that has a placed or unplaced room; an empty lowest level is skipped.
  - The "scroll the list to the level" behaviour is dropped.
- **R6 Tests added:** the flag e2e above; the numeric transform; out-of-range `wallIndex`; missing structure host;
  all rooms invalid (no plan, the list still shows); bounds exclude unplaced and invalid; thumbnail refetch when
  `updatedAt` changes; empty lowest level; `planHitTest` units; a simulated pan/zoom in Jest.

## 7. Implementation split (rev 2)
| Part | Owner files | Depends on |
|---|---|---|
| a1 | API: prisma schema + migration, `home-capture.service.ts`, `homes.service.ts`, DTOs, e2e, api-client | — |
| a2 | `packages/scene-engine/src/homePlan.ts` + tests, exported from `index.ts` | — (input interface carries `placed`) |
| a3 | mobile: `rooms/HomeFloorPlan.tsx`, `homes/[id].tsx`, `(tabs)/rooms.tsx` thumbnail, i18n, Jest | a1, a2 |

---

# P3-3b — Web home page (spec rev 1, 2026-11-09)

## b1. Today (verified)
- Web routes (`apps/web/src/router.tsx:125-155`): `/rooms`, `/rooms/new…`, `/editor/:designId`. No `/homes`.
- `pages/RoomsPage.tsx` (389 lines) lists `useRooms()` with a 72 × 60 `FloorPlanSvg` thumbnail per room
  (`rooms/FloorPlanSvg.tsx`, single room). Opening a room goes to its latest design, or asks for a new design name
  (`openRoom`, RoomsPage.tsx ~118-124). Rename, delete, designs list, duplicate.
- `rooms/rooms.api.ts` uses TanStack Query with `api<T>()` (`roomsKey = ['rooms']`). There is no homes API on web.
- Room responses carry `homeId` / `spaceId`. `GET /homes`, `GET /homes/:id` (now with `placed`) and the PATCH routes
  for home, level and space are ready (P3-0, P3-3a). `homePlan`, `planHitTest`, `defaultPlanLevel` are in
  `@keyif/scene-engine`.

## b2. Design
### B1 Homes API (`apps/web/src/rooms/homes.api.ts`, new)
- `useHomes()` → `GET /homes`, key `['homes','list']`, `staleTime` 60 s.
- `useHome(id)` → `GET /homes/:id`, key `['homes', id]`, `staleTime` 60 s.
- `renameHome(id, name, baseUpdatedAt)` (PATCH `/homes/:id`), `renameHomeLevel(homeId, levelId, name, baseUpdatedAt)`
  — use the exact routes and bodies the mobile `homeCapture.api.ts` uses. 409 `HOME_CHANGED` reloads the home and
  shows "Ev başka bir yerde değişti, yeniden yüklendi. Tekrar dene." / EN equivalent.
- Room rename uses the existing `useUpdateRoom`. Room mutations (`useRoomMutation`, `useDesignMutation`) also
  invalidate `['homes']` (prefix: list and details), because a room write bumps its home.

### B2 Rooms page grouped by home (`pages/RoomsPage.tsx`)
- Same rule as mobile `groupRoomsByHome` (P3-2e R3): a home with more than one space is a section (membership by
  `room.homeId`, rooms by name, most recently updated home first); everything else stays in the plain list exactly
  as today. If `GET /homes` fails or loads, the page is the flat list.
- Section header: home name, "{n} oda · {k} kat", a 96 × 72 home-plan thumbnail of the default level (outlines of
  placed valid rooms), and a link "Evi aç" to `/homes/:id`. The rooms inside keep their current cards and actions.
- To share the code, move `groupRoomsByHome`'s logic: copy is acceptable (mobile and web do not share UI packages);
  keep the same tests.

### B3 Home page (`pages/HomePage.tsx`, route `/homes/:id`, `RequireAuth feature="rooms"`)
- Header: home name with a rename button; "{n} oda · {k} kat"; back link to `/rooms`.
- Levels: tabs (`role="tablist"`, arrow-key navigation) when there are two or more; default `defaultPlanLevel`.
- **Plan (`rooms/HomePlanSvg.tsx`, new):** an SVG of `homePlan(home, levelId)`, the same drawing rules as mobile
  (`apps/mobile/src/rooms/HomeFloorPlan.tsx`): tinted rooms with name and area, interior walls, hanging dashed, doors as
  a gap and tick, windows as a white cut with two lines, link dots, entrance arrow, unplaced strip with
  "Yerleşmedi", overlap outline in the warning colour. Fit `extent` with 10 % padding, home x → SVG x, z → SVG y.
  - Zoom: mouse wheel (with ctrl/⌘ or a trackpad pinch) and +/− buttons; pan by dragging the background; "Sıfırla"
    button. Scale 0.5–4.
  - **Rooms are keyboard and screen-reader reachable** (unlike mobile): each placed or unplaced valid room is a
    `<g role="button" tabIndex={0} aria-label="{name}, {type}, {area} m²">`; Enter/Space or click opens its menu.
    Focus ring visible. Invalid rooms are not focusable and not drawn.
  - Hover highlights a room.
- **Room menu** (popover anchored at the room, or the side panel on narrow screens): "Editörde aç" (the same
  latest-design-or-new-design logic as RoomsPage `openRoom`; extract it to a shared hook in `rooms/`), "Yeniden
  adlandır". The web has no openings sheet; editing openings stays in the editor.
- Below the plan: the level's room list (name, type, area, door links), each row opening the same menu. On screens
  ≥ 1024 px the list sits beside the plan.
- Loading, error with retry, and 404 ("Ev bulunamadı") states.

### B4 Out of scope
- 3D (P3-3c), moving rooms (P3-3d), deleting a home, the editor itself.

## b3. Tests (Vitest + Testing Library, existing web patterns)
- `homes.api`: keys, 409 handling path.
- RoomsPage: a multi-space home is a section with its thumbnail and link; one-space and legacy rooms stay plain; homes
  failing → flat list.
- HomePage: renders levels as tabs only with ≥ 2 levels; switching tabs changes the drawn rooms; each valid room is a
  focusable button with its label; Enter opens the menu; "Editörde aç" navigates to the latest design or opens the
  new-design dialog; rename home and level, with a 409 reload; invalid room not rendered; unplaced tag; 404 state.
- HomePlanSvg: zoom buttons change the transform and reset restores it; room paths per placed room.
- `pnpm --filter @keyif/web typecheck`, lint and the web test suite.

## b4. Check (no phone)
Web on 5383 with the owner's account: `/rooms` shows the home section; "Evi aç" shows the same plan as the phone;
keyboard Tab reaches each room; "Editörde aç" opens the editor.

## b5. Rev 2 (architect review, Sonnet) — overrides b1–b4
- **R1** Web `RoomView` (`rooms.api.ts:10-22`) gains `homeId: string | null; spaceId: string | null`; fixtures updated
  (RoomsPage.test.tsx, DimensionsTab tests, capturedRetype.ui.test.tsx).
- **R2** The web does not use `@keyif/api-client`. `homes.api.ts` hand-writes `HomeSummary` / `HomeDetail` from
  `packages/api-client/src/schema.d.ts`, with a type-level check that `HomeDetail` is assignable to `HomePlanInput`.
- **R3** Errors: `isApiError(e) && e.code === 'HOME_CHANGED'` → invalidate `['homes', id]` + message. Level rename's
  `baseUpdatedAt` is optional (as mobile). 404 and 403 both show "Ev bulunamadı".
- **R4** Invalidation of `['homes']` (prefix) in: `useRoomMutation` (covers every editor room write through
  `useUpdateRoom`), `ScanHandoff.tsx:36` after a capture, and `useRetypeCapturedObject` (`editor.api.ts` ~200) if a
  retype bumps the room. **Not** in `useDesignMutation` / `useSaveDesign`. Home and level renames also invalidate
  `['rooms']`.
- **R5/R6** Page `pages/HomeDetailPage.tsx`, route `homes/:id` beside `rooms` in `router.tsx`, eager import,
  `RequireAuth feature="rooms"`. The `?place=` flow is carried into "Editörde aç".
- **R7** Extract `useOpenRoom()` in `rooms/` returning `{ open(room), dialog }`, with the new-design name dialog
  (`NewDesignDialog`) and the QUOTA_EXCEEDED → `/plans` handling; RoomsPage switches to it with no behaviour change.
- **R8** No popover: one side panel (≥ 1024 px) / bottom panel (narrow) for the selected room with "Editörde aç" and
  "Yeniden adlandır"; Escape closes it and returns focus to the room. A small `Tabs` (tablist, roving tabindex,
  arrows, Home/End, `aria-selected`, `aria-controls`, tabpanel). New i18n keys under `homes.*` in both locales.
- **R9** The plan `<svg role="group" aria-label>` (not aria-hidden); rooms `<g role="button" tabIndex={0}>` with
  Enter/Space, `:focus-visible` stroke; wheel zoom through a non-passive listener and only with ctrl/⌘; `+`/`-`/`0`
  when the plan has focus; drag pans only after 4 px so a click still selects a room. The room list gives full
  keyboard access, so no arrow-key pan.
- **R10** Colours from the web Tailwind tokens (ink, emerald, copper, accent, warning) as FloorPlanSvg / RoomsPage.
  DOM hit testing replaces `planHitTest` on the web.
- **R11** Split: **3b-1** = homes.api + types + invalidation (R1–R4), RoomsPage sections with a non-interactive
  `HomePlanThumb` (from `homePlan`, icon when nothing is placed) and a link to `/homes/:id`, tests. **3b-2** =
  HomeDetailPage, HomePlanSvg, Tabs, room panel, renames, `useOpenRoom`, route, tests.
- **R12** `groupRoomsByHome` copied with its tests, called with `i18n.resolvedLanguage`; the per-room cards are
  unchanged inside a section; the RoomsPage test mock gains `useHomes`, with an explicit "homes failing → flat list"
  case. A one-space home still renders on `/homes/:id`.

---

# P3-3c — 3D dollhouse from saved data (spec rev 1, 2026-11-09)

## c1. Today (verified)
- `extrudeRoom(room, wallThickness)` (`scene-engine/src/extrude.ts:330`) builds one room's floor, walls (with opening
  cut-outs), structures and ceiling as `MeshData` from `floorPolygon`, `ceilingHeight`, `openings`, `structures`,
  `structureOpenings` and optional `raisedAreas` / `ceilingAreas` / `ceilingFrame`.
- `nextWallVisibility(walls, camera, previous)` (`scene-engine/src/visibility.ts:24`) hides walls between the camera
  and the room with hysteresis; the web editor uses it for its single-room cut-away.
- The web has three 0.186, `@react-three/fiber` 9.7 and `@react-three/drei` 10.7 (editor only, `editor/three/*`).
  `RoomShell.tsx` is tied to the editor store and is not reusable as-is; `toGeometry(MeshData)` is.
- Routes can be lazy (`router.tsx:106`, `/embed/product/:slug`). The mobile editor is a WebView of
  `editorUrl(WEB_URL, designId, …)` inside `EmbedHost` (`apps/mobile/src/app/editor/[designId].tsx:112`,
  `editor/bridge.ts`), with auth and origin trust through the existing embed bridge.
- The home detail slice (`HomeSpaceRoomResponse`) carries `floorPolygon`, `ceilingHeight`, `openings`,
  `structureOpenings`, `structures`, but **not** `raisedAreas`, `ceilingAreas` or `ceilingFrame`.

## c2. Design
### C0 API: raised areas in the home slice
- Add `raisedAreas` (and `ceilingAreas`, for later) to `HomeSpaceRoomResponse`, read with the same JSON-operator
  slice as the other fields (`homes.service.ts` `get`, P3-0 L3), defaulting to `[]`; invalid slices stay degraded.
  api-client regenerated, web `HomeDetail` type and `HomePlanInput` updated (optional fields). E2E: a room with a
  raised area returns it.

### C1 Shared geometry (`scene-engine/src/homeDollhouse.ts`, new)
- `homeDollhouse(input, options)` → per placed valid space: `{ spaceId, levelId, transform: { x, y, z, rotationY },
  mesh: extrudeRoom(roomWithoutCeiling) }`, where `y = level.elevation + space.elevation`.
  - No ceilings in the dollhouse (`ceilingAreas` ignored, the ceiling slab dropped).
  - Walls are kept full height; the cut-away is done at render time with `nextWallVisibility` per room, using the
    camera position transformed into the room's frame.
  - `options.levelId`: levels above the chosen level are left out; the chosen and lower levels are drawn.
  - Unplaced and invalid spaces are left out (the 2D plan shows them).
  - Bounds of the result for camera framing.
- Vitest: transform and y per level, level filtering, unplaced/invalid excluded, no ceiling geometry.

### C2 Web dollhouse (`apps/web/src/rooms/HomeDollhouse.tsx`, lazy-loaded)
- On `HomeDetailPage`: a "Plan / 3B" segmented switch above the plan (Tabs component), default Plan. 3B loads the
  component with `React.lazy` so three.js is not in the rooms bundle.
- R3F `Canvas` with drei `OrbitControls`: polar angle limited to 10°–85° (as P3-2l), zoom limits from bounds, target
  clamped to the bounds; initial camera isometric (azimuth 45°, elevation 35°) framing the shown levels.
- Materials: floors tinted by room kind (same palette as the plan), walls light grey, interior walls slightly darker,
  hanging walls drawn at their drop height. Openings are holes (no door or window models in v1).
- Cut-away: per frame, walls whose outward side faces the camera are hidden through `nextWallVisibility` (only when
  the camera moved; `frameloop="demand"`).
- Pointer: hover highlights a room's floor; click selects the space and opens the same side panel as the plan
  (`selectedSpaceId` shared with the 2D view). Keyboard users use the room list (unchanged); the canvas has an
  `aria-label` "3B ev görünümü: {n} oda" and is not a tab stop except for its zoom/reset buttons.
- Level switch (the existing tabs) controls `options.levelId`.
- WebGL unavailable → message "3B görünüm bu tarayıcıda açılamıyor" and the Plan stays.
- Reduced motion: no camera animation.

### C3 Phone (embed WebView)
- Web route `/embed/home/:id` (lazy, inside `EmbedHost`, `RequireAuth feature="rooms"`) that shows only the dollhouse
  full screen with the level switch.
- Embed protocol (`apps/web/src/embed/protocol.ts` + mobile `editor/protocol.ts`): one new web → host message
  `homeRoomSelected { spaceId }`; host → web `selectLevel { levelId }` optional.
- Mobile: the home screen gets a "3B" button in the app bar; it pushes `homes/[id]/3d` (new screen) with a WebView of
  `${WEB_URL}/embed/home/:id` using the same trust, bootstrap and auth as the editor WebView. `homeRoomSelected`
  opens the same ActionSheet as the plan.
- CON-12: only saved geometry is drawn; nothing new leaves the phone.

### C4 Out of scope
- Furniture and designs in the dollhouse, materials and colours from designs, door and window models, stairs between
  levels (P3-6), exterior (P3-9), moving rooms (P3-3d).

## c3. Parts
| Part | Content |
|---|---|
| c1 | C0 API slice + C1 `homeDollhouse` + tests |
| c2 | C2 web dollhouse on HomeDetailPage + tests |
| c3 | C3 embed route, protocol message, mobile screen + tests |

## c4. Phone test (E19)
1. Ev ekranı → "3B": the home appears as a dollhouse with no ceilings; rotate, zoom; it never flips under the floor.
2. Walls facing you disappear as you orbit.
3. Tap a room: its action list opens.
4. A two-floor home: the floor switch hides the upper floor.

## c5. Rev 2 (architect review, Sonnet) — overrides c1–c4
- **R1 Meshes.** `extrudeRoom` has no ceiling switch. Do not pass `ceilingAreas` / `ceilingFrame`. Keep `floor`,
  `floorEdge`, `floorBands`, `floorBottom`, `walls[i]` (with `outer`, `cap`, `startCap`, `endCap`, `reveals`),
  corner parts except `.roof`, `structures`, `raisedTops`, `raisedRisers`. Drop `ceiling`, `ceilingTop`,
  `roofBands`, `corner.roof`. Test: no emitted vertex above the room height (+ wall cap tolerance). Corner stubs
  when a wall hides are accepted in v1.
- **R2 Walls and frames.** `homeDollhouse` returns `walls = wallsOf(ensureCounterClockwise(floorPolygon))` with the
  mesh so `wallIndex` lines up. Render as `<group position={[x, y, z]} rotation={[0, rotationY, 0]}>` (no negation;
  matches `rotateY` in `scene-schema/home.ts:59`). Camera into the room frame with `homeToSpace`; x/z only; one
  `previous` array per space in a ref. Concave-room over-hiding accepted (same as the editor).
- **R3 API slice.** `roomGeometries` (`homes.service.ts:133-151`) adds `document->'raisedAreas'`, parsed leniently
  (`.nullish().transform(v => v ?? []).catch([])`) so a bad array never invalidates the space; wired into `get()` and
  `HomeSpaceRoomResponse`. `ceilingAreas` / `ceilingFrame` are not added. Other callers of `roomGeometries` keep
  working (optional field in their types).
- **R4 Robustness and cost.** Only `placed && !invalid && polygon.length >= 3`; each room extruded in a try/catch
  (one bad room is skipped). Extrude the whole home once, memoised per space by room id + `home.updatedAt`; the level
  choice is a cheap render-time filter (no re-extrusion). Dispose geometries on unmount.
- **R5 Embed.** Not `EmbedHost` (editor-bound). New `EmbedHomeView` modelled on `EmbedPanel` (`useBlocker`,
  `host/back`, `ready`), route `/embed/home/:id` beside `/embed/product/:slug`, lazy, `RequireAuth feature="rooms"`.
  Auth via the existing `bootstrapEmbed` / `requestHostRefresh`. WebView trust is origin-only, so no trust change.
  Protocol: `homeRoom/selected { spaceId }` (string 1–64) added to web `embed/protocol.ts` **and** mobile
  `editor/protocol.ts` in the same commit; mobile checks the space belongs to the loaded home. No `selectLevel`.
- **R6 R3F.** `frameloop="demand"`, drei `OrbitControls` with `minPolarAngle` ≈ 10°, `maxPolarAngle` ≈ 85°,
  `onChange` → per-room `nextWallVisibility` + `invalidate()`; damping off under reduced motion. Floor meshes are the
  click targets; no hover highlight in v1. The `lazy()` boundary sits above the `Canvas`; `HomeDollhouse` imports
  nothing from `editor/three/*` except a `toGeometry` moved to a shared util. WebGL failure reuses the
  `webglcontextlost` / error path of `ProductPreviewPage.tsx:167-183`.
- **R7 Parts.** c1 = C0 + C1 (+ tests for clockwise and degenerate polygons, wall alignment); c2 = web dollhouse on
  HomeDetailPage; c3a = embed route + protocol (web and mobile protocol copies) + tests; c3b = mobile `homes/[id]/3d`
  screen, "3B" button, ActionSheet wiring + tests. Cut: `selectLevel`, door/window models, hover.
