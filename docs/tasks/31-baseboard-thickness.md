# 31 — Baseboard: a user-adjustable thickness

Status: done (local commit on feature/editor-test, not pushed). Source: manual test step 2 (Süpürgelik) of PR #6 — the user wants a thickness option next to height.

## Today (verified)

- Schema: `packages/scene-schema/src/index.ts:193` `BaseboardSchema = z.object({ key, height: 0.04–0.2 })`; the scene
  field `baseboard` is optional (absent = off). **No thickness is stored.**
- Engine: `packages/scene-engine/src/extrude.ts:685` `const BASEBOARD_THICKNESS = 0.015` (1.5 cm, how far the strip's
  front face sits proud of the wall's inner face); `baseboardStrips(room, height, thickness = BASEBOARD_THICKNESS)`
  (`extrude.ts:700`) already takes a thickness argument.
- Web: `apps/web/src/editor/three/RoomShell.tsx:~306` calls `baseboardStrips(room, scene.baseboard.height)` (default
  thickness) for both the visible strips and their shadow casters; `sheets/StyleSheets.tsx` `BaseboardSection` has the
  on/off switch, a height range input (4–20 cm, store-controlled, `transient` while dragging, committed on pointer up /
  key up) and the paint-colour swatches.
- Store: `apps/web/src/editor/editor.store.ts` `BASEBOARD_HEIGHT_MIN/MAX` (0.04 / 0.2), `setBaseboardHeight(height,
  { transient })`, and `setBaseboardMaterial(key)` which **rebuilds** the object as `{ key, height }` — any other
  field (a new thickness) would be dropped on a colour change unless this is changed to keep the existing fields.
- API: `apps/api/src/rooms/designs.service.ts:105` validates a saved scene with `SceneDocumentSchema.safeParse`; zod
  strips unknown keys, so a `thickness` not in the schema would silently vanish on save. The API consumes the **built**
  `@keyif/scene-schema` (`dist`).
- e2e: `apps/web/e2e/baseboard.spec.ts` covers off-by-default and on + colour + height persisting.

## What to build

1. **Schema:** `thickness: z.number().finite().min(0.008).max(0.03).optional()` on `BaseboardSchema` (0.8–3 cm, the
   realistic skirting range). Optional so every existing document parses unchanged; absent means the current 1.5 cm.
   Export the default/min/max as constants from one place (engine or schema) instead of repeating the numbers.
2. **Engine:** keep `baseboardStrips`' signature; export the default thickness constant so the web layer uses the
   same value. No other geometry change — the strip is cut at doors and runs under windows exactly as today.
3. **Store:** `setBaseboardThickness(thickness, { transient })` mirroring `setBaseboardHeight` (clamp to the range, one
   undo entry per completed drag, transient updates while dragging). Fix `setBaseboardMaterial` so changing the colour
   keeps height **and** thickness (spread the existing object); turning the baseboard on starts with the defaults.
4. **UI (`BaseboardSection`):** a second range input under the height one — label "Süpürgelik kalınlığı · N mm"
   (en: "Baseboard thickness · N mm"), step 1 mm, 8–30 mm, same interaction pattern and accessibility as the height
   slider (aria-label, min 44 px touch target). i18n keys in both `tr.json` and `en.json`, same order.
5. **Render:** `RoomShell` passes `scene.baseboard.thickness ?? default` to `baseboardStrips` for the visible strips
   **and** the shadow casters.
6. **API / packages:** rebuild `@keyif/scene-schema` and `@keyif/scene-engine` (`pnpm --filter … build`). The API dev
   server on :3001 (started from this worktree with `pnpm --filter @keyif/api dev`, log `/tmp/keyif-editor-api.log`)
   must pick up the new schema before the persistence e2e can pass — if it doesn't, restart it:
   `lsof -ti :3001 | xargs kill; (nohup pnpm --filter @keyif/api dev > /tmp/keyif-editor-api.log 2>&1 &)` from the
   repo root, then wait for "API listening on http://localhost:3001". Add an API e2e/unit assertion that a scene with
   `baseboard.thickness` round-trips through `PUT/GET /api/v1/designs/:id`.

Out of scope, but **report** what you see: with a thicker baseboard, floor furniture snapped flush to a wall (task 21's
0-gap wall snap) will overlap the strip by up to the baseboard thickness. Do not change snapping or validation in this
task; just tell me how it looks at 3 cm.

## Tests

- Unit (engine): `baseboardStrips` with thickness 0.008 and 0.03 — the strip's front face is that far from the wall's
  inner face; default unchanged (existing tests stay green).
- Unit (store): thickness clamps to the range; one undo entry per committed drag; a colour change keeps height and
  thickness.
- e2e `baseboard.spec.ts` (desktop + mobile): turn on, set thickness via the slider, change colour, save, reload →
  thickness, height and colour all persisted (`GET /api/v1/designs/:id`); an older design without `thickness` still
  loads with the 1.5 cm default.
- All existing tests stay green: `pnpm lint && pnpm typecheck && pnpm test`, and
  `E2E_BASE_URL=http://localhost:5174 pnpm --filter @keyif/web test:e2e --project=desktop --project=mobile`.

## Environment

Same as tasks 29/30: `/Users/ulasctmac/projects/keyif-editor`, web :5174 → API :3001, leave the local
`apps/web/vite.config.ts` port change alone, always `E2E_BASE_URL=http://localhost:5174`, don't edit designs you did not
create. Known intermittent failures on the unchanged branch: `editor.spec.ts`, `walkthrough.spec.ts` (mobile),
`first-increment.spec.ts` — don't chase them, report anything else.

## Verify

Do **not** commit. Report the constants you chose, whether you had to restart the API, and the 3 cm furniture overlap
observation.
