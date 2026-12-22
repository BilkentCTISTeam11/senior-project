# S1-01 — Saved cameras (v1-7, saved-cameras part only)

Status: done (local commit; owner 2026-12-08: D1 = A, D2 = outside undo, D3 = four orbit views; public share view strips cameras)

Source: `~/projects/handoffs/01-cekim-hazirligi/HANDOFF.md` §1; ClickUp v1-7 https://app.clickup.com/t/z8tj1j61xb (the
2026-12-08 comment narrows v1-7 to saved cameras: name, save, one-click restore of position, direction and FOV, stored
with the design; H1/H2 and H6/H7 pairs must not drift when lights or products change; done = save → change products →
restore → two screenshots overlay exactly; two-point perspective, focal length and batch render come later). Shot list: `handoffs/03-lp-01-landing/design/Cekim.dc.html`.
Base: local `origin/main` `0f1eebb4d` (git fetch failed: no remote access from this machine).
Prefix `S1-` instead of the next number so parallel sessions do not collide on `70-`.

## 1. Goal

A user names, saves and restores a camera pose per design. Restoring is exact: two screenshots taken from the same saved
camera, at the same canvas size and device pixel ratio, overlay pixel for pixel, also after products or lighting changed
between them. This is what the shot list needs:

- H1/H2: same camera, day vs night ("kaydet, sonra sadece ışığı değiştir").
- H6/H7: H1 camera, empty room vs furnished, "piksel piksel hizalı".
- V2: "H1 kamerasından biraz daha yakın" (restore, then move).
- Part 4 (render export) renders from a saved camera.

Out of scope (rest of v1-7): two-point perspective, focal length / FOV UI, batch render. Presentation mode, lighting and
render build are S1-02…04.

## 2. Decisions for the owner

### D1. Storage — recommendation: scene document (option A)

| | A. `scene.cameras` (recommended) | B. design-level column/table + own endpoint |
| --- | --- | --- |
| Travels with copy / share copy / AI apply / home sets | automatically (it is scene) | each path must copy it explicitly |
| Render export (part 4) | reads the scene it already has | extra fetch |
| Older web client (cached bundle) | would strip the key on save → needs capability `saved-cameras-v1` (API 409 for a client that does not declare it) and, by repo rule, a flag `SAVED_CAMERAS_ENABLED` (default `false`, so live gets the feature only when the owner turns it on) | no stripping risk, no capability |
| Version / dirty / undo | a camera save is a scene edit: marks dirty, autosave bumps `vN`, undoable | no version bump, no undo |
| DB | none | migration (additive column or table), live DB change on deploy |

Mobile (`apps/mobile`) does not write scenes: it creates, renames and duplicates designs and edits home-design membership,
none of which carries a scene or runs the capability check (only design save/check and home-design apply do), so the only "older client" is a stale web
bundle; with the capability it opens such a design read-only (`missingSceneCapabilities`, `editor.api.ts:352`) instead of
stripping it. Further A costs (none decisive): every camera save bumps `vN` and can meet a VERSION_CONFLICT from another
tab; the scene feeds the AI input hash (`ai/propose/input-hash.ts:21`), so a camera save changes it; cameras show in
design history. A is the repo's established pattern for new scene content (CV2/CV3/LV-8 keys). B is cleaner for "a camera is a
view, not a design change", at the cost of a migration and explicit copy semantics.

### D2. Undo (only with A) — recommendation: cameras outside undo

Saving, renaming or deleting a camera goes through a dedicated store action that writes `scene.cameras`, marks the
design dirty (so it is saved) but does **not** push an undo snapshot: a raw `set({ scene, dirty: true, lastChangeAt })`
without `past` (as `editor.store.ts:6662`). The three whole-snapshot swaps carry the current cameras over,
`{ ...snapshot, cameras: current.cameras }`: undo, redo (`:7046-7088`) and drag cancel (`scene: dragStartScene`, `:5328`). Reason: undoing a sofa move must not delete the H1 camera.
Alternative: plain `commit()` (undoable like everything else) — simpler, but surprising.

### D3. Which views — recommendation: the four perspective orbit views

v1 saves `ORBIT`, `TOP_3D`, `DOLLHOUSE`, `ELEVATION` (with its wall). Not in v1:

- `FLOOR_PLAN`: 2D SVG, not a camera.
- `TOP_DOWN`: orthographic (needs zoom, a different projection); no shot needs it.
- `WALKTHROUGH`: its pose is yaw/pitch, FOV 70, respawn on enter, damped eye height. S5 is the only walkthrough shot and
  it needs no pixel pair. Can follow as S1-01b if wanted.

The save action is disabled (with a tooltip) in the excluded views.

## 3. Data model (option A)

`packages/scene-schema/src/index.ts`, additive and optional (no `schemaVersion` bump; absent = no cameras, old documents
parse unchanged):

```ts
export const SAVED_CAMERAS_MAX = 20;
export const SavedCameraSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(60),
  mode: z.enum(['ORBIT', 'TOP_3D', 'DOLLHOUSE', 'ELEVATION']),
  position: CameraVec3Schema,        // metres, world space
  target: CameraVec3Schema,          // OrbitControls target
  fov: z.number().min(10).max(120),  // vertical FOV, degrees (three.js PerspectiveCamera.fov)
  elevationWall: z.number().int().min(0).optional(), // ELEVATION only: the wall index
  aspect: z.number().positive().max(10).optional(),  // canvas width/height at save; informational (render export, UI hint)
});
// SceneDocumentSchema:
cameras: z.array(SavedCameraSchema).max(SAVED_CAMERAS_MAX).optional(),
```

`CameraVec3Schema = z.tuple([finite, finite, finite])` is new (the existing `Vec3Schema` is `{x,y,z}`; the tuple matches
the rig's `CameraPose`). Names unique per design is a UI rule, not a
schema rule (a stored scene must keep parsing).

Capability: `saved-cameras-v1` in `SCENE_CAPABILITIES`, required when `cameras` is present and non-empty;
`SCENE_CAPABILITY_FLAGS['saved-cameras-v1'] = 'SAVED_CAMERAS_ENABLED'`. API: flag off → a new or changed `cameras` array
is refused (422, like the other flags); stored cameras still save. Compared per camera `id`: a new id or a changed entry
is refused, deletion and reordering pass. Registries to extend (compile-enforced): `SCENE_CAPABILITIES` /
`SCENE_CAPABILITY_FLAGS`, `SCENE_FEATURE_CHECKS` + `assertSavedCameras` (`designs.service.ts:141-175`), the share-copy
`refusals` (`sharing.service.ts:209-330`), the web's `SUPPORTED_SCENE_CAPABILITIES` (`editor.api.ts:331`). Share copy:
`cameras` is **stripped** on copy and from the public share view (owner 2026-12-08: anonymous viewers get no saved cameras). Web: no build flag; the
design response gets `features.savedCameras` and the store `savedCamerasEnabled`, exactly as `materialColor` /
`materialColorEnabled` (`EditorPage.tsx:125`); off, the save item is hidden and stored cameras can still be restored and
deleted. The web declares `saved-cameras-v1` in its capability header (`editor.api.ts`). `.env.example` and
`infra/.env.production.example` document the flag, default `false`.

## 4. Store (`apps/web/src/editor/editor.store.ts`)

- `saveCamera(name): PlacementResult<string>` — reads the live pose through a rig-registered getter
  (`registerSavedCameraSource`, like `registerKitchenCamera`), refuses in excluded modes, during a flight, in inspect, or
  read-only; trims the name, refuses an empty or duplicate one (`editor.cameras.nameTaken`) and the 21st camera.
- `renameCamera(id, name)`, `deleteCamera(id)`.
- `restoreCamera(id)` — in `VIEWER_ACTIONS` (bypasses the read-only and AI lock guard, `:7633`; no `AI_LOCK_EXEMPT`
  entry). Refuses an ELEVATION camera whose `elevationWall >= floorPolygon.length`. Exits inspect first, then in one
  `set`: `cameraMode` (+ `elevationWall`), `pendingCameraPose: null` (an inspect exit may have left its return pose there,
  `:4040-4046`, which a later mode switch would otherwise fly to) and
  `cameraRestore: { pose, mode, elevationWall, nonce }`. From FLOOR_PLAN / WALKTHROUGH this switches to the camera's mode.
- The three write actions: per D2; not in `VIEWER_ACTIONS`, so read-only and the AI lock refuse them.

## 5. Rig (`apps/web/src/editor/three/CameraRig.tsx`)

- Pose source: `registerSavedCameraSource` returns `{ mode, position, target, fov, elevationWall, aspect }` from
  `currentPose()`, or `null` during a flight, `transitioning` or an inspect session.
- Restore effect on `[cameraRestore, mode, elevationWall]`, declared **before** the mode effect. It consumes the request
  only when `request.mode === mode` (and the wall matches); the store field (not a mount-seeded nonce) carries it, so a
  request issued from FLOOR_PLAN or WALKTHROUGH (rig not mounted) is picked up on mount. Steps:
  1. `leaveInspect(false)` if a session is open, `applyViewOffset(null)`, `relaxControls()`, `stopInertia()`.
  2. Set `restoreLimits` (below) and a ref the mode effect reads to skip its `frame('reset')` in the same commit.
  3. Always `flyTo(pose)` (reduced motion: the flight's zero-length path). Never skip: `seenMode` already set
     `transitioning` on a mode change and only a landing clears it. The landing is `applyPose(pose)`.
  4. `setCameraRestore(null)`; `userMovedSinceFrame = true`.
- `restoreLimits` (shape of `inspectLimits`): the mode's distance and polar limits widened so the saved pose fits
  (min/max of the mode limit and the pose's own distance/polar). Needed because the mode limits are not a function of the
  mode alone — `maxDistance` is `span*4.5` with the lighting sheet open and `span*3` without (`:169-171`), the TOP_3D
  maximum and the ELEVATION minimum depend on the aspect (`:151-182`) — and drei's per-frame `update()` would pull a pose
  saved under other conditions in. Cleared on the next user move (`onChange` hook, `:821`) or the next mode change /
  reset / inspect.
- Kitchen view offset (phone kitchen sheet) stays as is: the pixel guarantee is for the same canvas size and DPR with no
  sheet open.

## 6. UI (`apps/web/src/editor/chrome/CameraMenu.tsx`)

The "Kamera" dropdown gets a section under the views:

- "Bu görünümü kaydet" → a small inline name field (default "Kamera N", N = count + 1, skipping taken names), Enter saves, Esc cancels. Disabled with a
  reason in excluded views / read-only.
- The saved cameras, by save order: tap = restore (the current one is not marked; a pose has no "current" state after
  the user moves). Each row has a "…" with "Yeniden adlandır" and "Sil" (delete without confirm, undo-free per D2 → so
  delete asks for confirmation in a one-line inline confirm).
- Empty list: no section header, only the save item.
- i18n keys under `editor.cameras.*` (tr + en).

## 7. Tests

- scene-schema: parse with/without `cameras`, limits (20, name length, unknown mode refused), capability detection.
- API: flag off refuses a new/changed camera (422), passes delete and reorder, keeps stored ones; 409 for a client
  without the key; share copy strips `cameras`.
- Store: save → move items / change lighting / drag-cancel → `restoreCamera` → request carries the identical pose; undo
  and redo after a camera save keep it (D2); read-only and AI phase can restore, cannot save; inspect exit leaves no
  `pendingCameraPose`; ELEVATION with an out-of-range wall is refused.
- Rig exactness: the existing CameraRig tests mock fiber and OrbitControls (`reframe.test.tsx:12-42`) and cannot see the
  clamp. Add a test with the real three-stdlib `OrbitControls`: apply the pose with the restore limits, run several
  `update()` calls, expect `toBeCloseTo(…, 9)`; cases: pose at the polar limit, at the pan clamp, saved with the lighting
  sheet open and restored with it closed, saved at another aspect (TOP_3D, ELEVATION). Plus mocked-rig cases for the
  effect order (cross-mode, from FLOOR_PLAN, during inspect).
- Web e2e (own Playwright project, viewport 1440×900, `deviceScaleFactor: 1`; the default projects are Pixel 7 and
  Desktop Chrome): save camera → change a product and the lighting → move the camera → restore → screenshot A; undo the
  changes (also exercises D2) → move → restore → screenshot B; both frames are taken **after a restore**; wait for the
  dev camera probe (`registerCameraProbe`, `:513-530`) to be stable for N frames instead of a timeout; zero pixel diff.
  Day/night pair: same pose read from the probe, lighting differs.

## 8. Not touched

Walkthrough, plan view, orthographic top view, render code (part 4 consumes `scene.cameras` later), presentation mode.
No migration (option A). No push/PR/deploy.

## 9. Validation (2026-12-08)

- Reviews: architect review 1 (B1-B3 folded into §4/§5/§7); code review 1: no blocker; fixed — the default Playwright config
  ignores the new spec, kitchen run-drag swaps keep the current cameras (`withCurrentCameras`, now in `savedCameraSource.ts`),
  any non-restore flight ends the widened restore limits (no test reaches the one path this adds, the interior framer's own
  flight; a reset frame already cleared them), an inspect fly-back restores them (tested: fails without the fix), the
  late-retry restore guards the mode effect's retry. Not changed (suggestion 4): the first user move after a restore drops the widened limits at once,
  so a pose saved farther than the mode allows snaps to the mode limit on that move (spec §5 behaviour).
- Web flag-off rule: rename is refused with the flag off (the API refuses a changed camera); delete is allowed.
- `pnpm lint`, `pnpm typecheck`: exit 0. scene-schema 537/537. Web `vitest src/editor src/i18n`: 4981 passed, 3 skipped.
  API vitest: 4902 passed, 6 failed in `ai/ai.client.stream.spec.ts` and `ai/propose/solver-differential.spec.ts` (fail alone
  too, untouched code; not verified against a clean base). API e2e (`modular-guard`, `custom-furniture-guard`, whose
  `features` objects gained `savedCameras: false`) not run.
- Browser e2e `pnpm exec playwright test -c playwright.saved-cameras.config.ts` (mocked API, port 5351): desktop 1440×900
  DPR 1 — save H1 → move → restore (A) → move a chair + night light → move → restore (pose identical, frame differs) → undo
  both → DOLLHOUSE → restore (C): C equals A byte for byte (canvas pixels, chrome hidden); phone (Pixel 7) save/restore via
  the menu, the menu stays on screen. 2 passed. The dev box sometimes fails module loads with `net::ERR_NETWORK_CHANGED`; the
  spec reloads up to three times.
- Follow-up checks (2026-12-08, after commit): API e2e `modular-guard` + `custom-furniture-guard` against `keyif_s1_e2e`
  (migrated and seeded) 28/28. The 6 AI spec failures also fail on the base `0f1eebb4d` (pre-existing). Root `pnpm test`
  stopped on a scene-engine timing test (64 wardrobes 18-21 s vs a 15 s budget, a loaded shared box); worker 1785/1785 and
  the failing mobile file 55/55 when rerun. Inspect and touch e2e: Chromium projects pass (one pinch case passed on rerun);
  WebKit is not installed on this box.
- Real stack (API 3201 with `SAVED_CAMERAS_ENABLED=true`, web 5301, `keyif_s1`): save "H1" → saved v2 → `scene.cameras` in
  Postgres → reload → listed → move → restore: probe equals the stored pose (Δ 0; an in-room pose at the polar limit Δ 0;
  restore from the plan view switches to ORBIT and lands exactly). Flag off: save item hidden, H1 still restores, delete
  autosaved (v3, key gone); a PUT adding a camera with the browser's capability header → 422 FEATURE_DISABLED, without
  `saved-cameras-v1` → 409 SCENE_CAPABILITY_REQUIRED.
- Shot reachability (real mouse input, ORBIT): camera (0.57, 1.10, 2.05), 0.57 m from a wall, looking across 5.2 m, target
  2.03 m ahead; limits met: polar ≤ 88° (always 2° down), min distance 1.2 m, target within the room box ± 1.5 m. Enough for
  H1/H5; the walkthrough stays out (D3).
- UI polish found (to do after S1-02 merges, same file): the row "…" menu wraps "Yeniden adlandır" beside a loose "Sil"; the
  saved list (`max-h-40`) shows 3 of 5 with no scroll cue; the default name reuses the first free "Kamera N".
- UI polish done (2026-12-08): the "…" actions are two full-width menu rows under the camera ("Yeniden adlandır" with a pencil,
  "Sil" with a bin in the danger tone; no wrapping; same `menuitem` roles and arrow order). The saved list has no inner cap: the
  whole panel scrolls (`max-h-[calc(100dvh-6rem)]`, md+ `7rem` so it keeps a 16 px top margin) with a bottom-edge fade
  (`aria-hidden`, `pointer-events-none`, shown only while more than 16 px is below the fold, so a few px of padding do
  not dim a fully visible row). Measured with 5 cameras: desktop 1440×900 shows all rows,
  no scroll; Pixel 7 shows 4 full rows and a sliver of the 5th under the fade (not all 5) (panel 28-771 px of 839); with 20 cameras both scroll with
  the fade, which disappears at the end. Default name: "Kamera N" with N = count + 1, skipping taken names (5 cameras →
  "Kamera 6"; checked in the browser). Unit tests in `CameraMenu.savedCameras.test.tsx` and `editor.savedCameras.store.test.ts`.
  Headless-screenshot note: any overflowing scroll container (also a plain unrelated `overflow-y:auto` div planted in the page)
  leaves a pale ghost rectangle in the canvas pixels below it in this box's Chromium screenshots; `elementsFromPoint` there finds
  only the canvas and `overflow: hidden` removes it, so it is a compositor artifact of the test browser, not page content.

