# M3-02 — Room configurator: quick (rectangular) and freeform polygon, with doors and windows

Status: done (M3-02 commit)

Branch `feature/mobile`, after M3-01 (My Rooms, routes, templates, capability class, `react-native-svg`). SRS:
FR-ROOM-01 (rectangle from width, depth, ceiling height; previewed within 2 s), FR-ROOM-02 (freeform closed polygon on a
2D grid with snapping and per-segment numeric length editing; self-intersecting or open polygons rejected with visual
indication), FR-ROOM-04, FR-ROOM-08 (**same input methods as the web configurator**; class B devices depend on it
entirely), FR-CAP-03, FR-SUB-10 (rooms used shown), UC-14 E1/E2. Wireframes (Figma `FMctAMA9lFsTpxxYcjwdst`): `7:146`
quick mode, `7:172` freeform polygon.

## Today (verified — read these first)

- Web reference, **mirror its behaviour and limits**: `apps/web/src/pages/RoomConfiguratorPage.tsx` and
  `apps/web/src/rooms/FloorPlanSvg.tsx`. It covers:
  - modes quick / freeform, a name field and ceiling height (2–6 m);
  - quick width/depth (1–30 m) with a default door on wall 0 and an add/remove-window toggle;
  - a freeform grid: click to add a corner snapped to 0.1 m, no duplicate points, clicking within 0.3 m of the first
    point closes the polygon, undo and clear;
  - selecting a wall edits its length numerically (moves the wall's end point along its direction, 0.1–30 m);
  - a door/window tool that adds an opening on a tapped wall (max 20), and opening editors (wall, width, height,
    offset, sill for windows, swing for doors) with the same validation;
  - `validatePolygon` issues highlight edges; server `POLYGON_INVALID` details are mapped to edges;
  - save → `POST /rooms/rect|polygon` → `POST /designs` → editor.
- `@keyif/scene-engine` (`validatePolygon`, `wallsOf`, `ensureCounterClockwise`, `polygonArea`) and
  `@keyif/scene-schema` types run unchanged in Hermes.
- From M3-01: `rooms/configurator` stub route, capability class `src/capabilities`, rooms API hooks, the
  `QUOTA_EXCEEDED` → `/plans?reason=quota` handling, `react-native-svg`. `react-native-gesture-handler` and
  `react-native-reanimated` are installed.

## What to build

1. **Pure logic** `src/rooms/configurator.ts`, with no React and with unit tests:
   - `parseLength(text, locale)`: accepts both `4,2` and `4.2`; metres.
   - Snapping to 0.1 m; close detection (≤ 0.3 m from the first point); duplicate rejection.
   - `applyWallLength` (the web algorithm).
   - Opening defaults: door 0.9 × 2.1 m, sill 0, `INWARD_LEFT`; window 1.2 × 1.2 m, sill 0.9, swing `NONE`; width
     capped to the wall length minus 0.1 m; centred.
   - Opening validation: same checks as the web save.
   - Invalid-edge mapping from local issues and from server `POLYGON_INVALID` details.
   - `roomDocument` for the preview.
   - Wall-length warning list: walls < 1 m.
2. **Screen** `src/app/rooms/configurator.tsx` replaces the stub. The "Build a room" card becomes visible in all
   builds.
   - Segmented control "Rectangular (quick)" / "Freeform".
   - Name field.
   - A 2D floor-plan preview drawn with `react-native-svg`: walls, wall-length labels, doors (with swing arc) and
     windows. It updates on every change. The wireframe's "3D preview" is a 2D plan here, like the web.
   - Width / depth / ceiling fields in metres with a decimal keyboard (display like "4.20 m").
   - Openings section.
   - "Rooms used: N / M" line above a sticky "Save room" button.
3. **Freeform canvas**:
   - SVG grid (1 m major / 0.5 m minor lines) over roughly 15 × 12 m.
   - Tap to add a corner (snapped). Tap the first corner to close.
   - Pinch to zoom and two-finger pan (gesture-handler + reanimated). One-finger taps must stay reliable.
   - When closed: tap a wall to select it. Show "Selected wall 3.20 m" with an editable length and Apply.
   - Offending walls in the danger colour with a message ("Polygon must be closed and non-self-intersecting"); Save
     disabled.
   - "Undo point" and "Clear" buttons.
   - Door / window tool that adds an opening on the tapped wall.
4. **Openings editor** (both modes): a list of openings, each with wall picker, width, height, offset, sill (window),
   swing (door) and remove. Quick mode starts with one door like the web.
5. **Save**:
   - Validate like the web. Walls shorter than 1 m ask for confirmation (UC-14 E2) before continuing.
   - `POST /rooms/rect` or `/rooms/polygon` with `originClass` from `getCapabilityClass()`, then `POST /designs`, then
     `router.replace('/editor/<id>')`.
   - Error mapping: `QUOTA_EXCEEDED` → plans with reason; `POLYGON_INVALID` → highlight edges; `OPENING_*` → a
     message on the opening.
   - A network error keeps the form.
6. Keep the form when the keyboard opens (keyboard-aware scrolling). Leaving with unsaved input asks for
   confirmation (Android back included). Add i18n tr/en for all new text. Touch targets ≥ 44 pt, with accessibility
   labels on canvas controls.
7. **Tests**:
   - jest for all of step 1, plus render tests (the mode switch keeps state; Save is disabled for an invalid
     polygon).
   - Mobile web e2e `e2e/web/configurator.spec.ts`:
     - quick room with a window → the editor route opens and My Rooms lists it;
     - freeform: click 4 grid points → close → edit a wall length → save → editor;
     - a self-intersecting polygon shows the error and cannot be saved.
   - Maestro `configurator.yaml`: quick-mode room on the iOS simulator.

## Out of scope

Capture (M7), 3D preview, editing an existing room's geometry (the editor handles it), web changes.

## Verify

- `pnpm test`.
- Mobile eslint and typecheck; `expo-doctor`; `expo export --platform ios|web`.
- Full mobile web e2e; the Maestro flows on the iOS simulator (M3-01 already rebuilt it with `react-native-svg`).
- Do not restart servers in `keyif:servers`. Do not commit.

Report the files, test output and what to check by hand on the phones (pinch/pan, tap accuracy, keyboard).
