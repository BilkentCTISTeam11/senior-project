# 36 — Night darkens the outside of the room; the sun handle sits farther away without a line to the room

Status: open. Source: manual test step 6 (lighting) of PR #6, 2026-09-29.

## Today (verified)

- The area outside the room is the canvas background, a fixed `SCENE_BACKGROUND = '#eef0f2'`
  (`packages/scene-engine/src/lighting.ts:78`, `apps/web/src/editor/three/Viewport.tsx:68`). Night mode
  (`exterior.mode === 'MOON'`) only dims the lights (`Lights.tsx:31-35`); the outside stays the same light grey, so a
  night scene reads as a dark room floating on a bright page.
- `apps/web/src/editor/three/SunHandle.tsx`: the handle is placed on a sphere of `radius = max(0.6 × span, 2.6)` around
  the room centre (~line 27), which the user finds too close to the room, and a thin cylinder (`linePosition` /
  `lineRotation`, ~lines 34-41 and the first `<mesh>` in the returned group) is drawn from the room centre to the handle.

## What to build

1. **Night background.** When the exterior mode is `MOON`, the background (everything outside the room) is a clearly
   darker, slightly blue night tone. Day stays as today. The switch follows the Day/Night toggle, Undo/Redo and
   loading a saved design. Keep the value next to `SCENE_BACKGROUND` in the engine (e.g. `SCENE_BACKGROUND_NIGHT`).
   It must be dark enough to read as night but still leave the room's silhouette and the selection/measurement overlays
   readable. Check dollhouse, top-down, wall and walkthrough views (walkthrough looks out through windows — the
   outside should look like night there too). Keep the change small and cheap; no new sky system.
2. **Sun handle farther out.** Increase the handle's orbit radius so it clearly sits outside the room (the user asked
   for "a bit farther"), while it stays visible in the default orbit/dollhouse framing at every azimuth and a
   reasonable elevation — the existing comment explains a too-wide sphere pushed it off screen, so pick the value by
   checking both a small (3 × 3 m) and a large (e.g. 8 × 6 m or L-shaped) room at 5°, 45° and 90° elevation. Dragging
   must still work (it intersects the same sphere).
3. **Remove the line** from the room centre to the handle (the moon too).

## Tests

- Unit: background colour picker returns the night colour for `MOON`, day otherwise; the handle radius for a small and
  a large room.
- e2e (desktop): toggle Night → the canvas background changes (read the renderer clear colour or a pixel at a corner
  of the canvas); Day → back. Existing sun-drag tests stay green.
- `pnpm lint && pnpm typecheck && pnpm test`; `E2E_BASE_URL=http://localhost:5174 pnpm --filter @keyif/web test:e2e
  --project=desktop --project=mobile` (known intermittent under parallel load: `editor.spec.ts`, `walkthrough.spec.ts`
  mobile, `first-increment.spec.ts`, `render.spec.ts` / `replace-item.spec.ts` / `room-openings.spec.ts` mobile —
  rerun single-worker before chasing them).

## Environment

`/Users/ulasctmac/projects/keyif-editor`, web :5174 → API :3001 (do **not** kill/start API processes; ask me if a
restart is needed), leave the local `apps/web/vite.config.ts` port change alone, always
`E2E_BASE_URL=http://localhost:5174`, don't edit designs/rooms you did not create.

## Verify

Do **not** commit. Report the night colour, the new radius formula and how you checked it stays on screen.

## Follow-up (user review of eba043c, 2026-09-29)

1. **Night colour:** not navy — a **dark-ish neutral grey**, only moderately darker than the day `#eef0f2`: close
   enough to the day grey that it doesn't feel like a different app, dark enough to read as night (aim around
   `#c4c7cc`–`#b8bbc0`, neutral, no blue cast). Update the constant, unit and e2e expectations.
2. **Sun/moon handle farther out:** 0.65 × span is still too close. Put the handle clearly outside the room — start from
   about `max(1.1 × span, 4.5 m)` and adjust so it still stays on screen with the lighting-panel framing
   (`sunHandleFrame`) at 5°, 45°, 90° elevation for 3×3 m and 8×6 m rooms (extend the existing projection test). If
   the framing has to pull back further for that, do it there.
3. **Remove the four dark-orange ray bars** around the day sun (the `[0, 1, 2, 3].map(...)` boxes in `SunHandle.tsx`);
   the sun is just the sphere. Keep the moon as it is.

Do **not** commit.
