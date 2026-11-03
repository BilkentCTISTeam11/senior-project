# CV3-03c web/editor review — commit 3255f74e

Reviewer: independent web/editor reviewer (Claude sub-agent), 2026-11-03.
Scope: `git show 3255f74e` against CV3-03-run-engine.md rev 2.1 §8 (+ "As implemented (03c)"), §11, §12, §13 and plan
decision D10. Read-only review.

**Verdict: APPROVE WITH CHANGES.** Nothing blocks the local commit. One Major finding (flag-off autosave wedge) must be
fixed before the flag can be turned on, because only then is it safe to turn it off again. The Minor findings are UX,
backstop and test gaps.

## Checks run

- `pnpm --filter @keyif/web typecheck`: clean (app + e2e tsconfig). Package `dist` was current (built 14:26, matches the
  last engine commit).
- `eslint` on the touched files: clean.
- `vitest run` (apps/web): 117 files, 1132 passed, 1 skipped. The touched suites (`runs.store.test.ts`,
  `ConfiguredItemMesh.test.tsx`, `customFurniture.store.test.ts`, `EditorPage.capability.test.tsx`,
  `editor.api.save.test.tsx`, `shellFade.test.ts`) all pass, 38 tests.
- Not run, as instructed: Playwright, servers, databases.

## Answers to the review questions

- **Capability rollout (§8.1, §13).** Declaring `custom-furniture-v1` is correct:
  - Live cannot hold CV3 designs while `CUSTOM_FURNITURE_ENABLED` is off, because the flag rule refuses new CV3 content.
  - An old cached bundle declares `''`. The API's capability guard answers it with 409 `SCENE_CAPABILITY_REQUIRED`, and
    `EditorPage` stops saving, so there is no path where an old client loses data.
  - This build round-trips the 03 shape (`runOffset`, `corners`). Face runs are kept unchanged: WALL face runs are
    `unsupported` and BASE face runs are derived, so no data is lost there either.
  - Web 03c must ship together with API 03b, which `infra/deploy.sh` already does.
  - One new risk comes from making CV3 designs editable while the flag is off. See **M1**.
- **Store order.**
  - `load`: repair → pin → `applyRunPoses`, then surface snap. Not dirty, not undoable.
  - `setRoom.relevel`: reproject → pin → floor relevel (run-owned items skipped) → `applyRunPoses(…, before = original)`
    → `carryAndRelevel`. This runs for `scene`, `past` and `future`.
  - `commit`: guard → derive → push the pre-edit scene to `past`.
  - All three follow §8.2–8.5.
  - Undo and redo restore entries that were derived at commit time or re-derived by `setRoom`, so they never need
    re-deriving.
  - The dirty flag is unchanged.
  - No guest is carried twice. `runCarriedGuests(after)` is exactly the guest set `deriveRuns` carries: slot guests, plus
    SURFACE guests whose chain reaches a member. `carryAndRelevel` keeps `after`'s pose for those guests and skips
    their recess re-base.
  - The floor relevel skips run-owned items (`editor.store.ts:3017-3031`).
- **Commit guard.**
  - Legitimate non-run edits found nothing refused:
    - variant changes, and finish options in `config`;
    - moving a SURFACE guest on a member, which is not run-owned;
    - floor, wall and opening edits;
    - deletes and captured edits.
  - Members' objects keep their identity through `carryGuests` and the map-style mutations. Anything recreated is
    compared on `lockedFields`.
  - Run edits that can reach `commit` are all caught:
    - Drag, keyboard rotate, height, rotation and anchor are refused by the action-level locks.
    - Replace and family swap are refused before `commit`.
    - `addBundle` and paste can only add items without `runId` or `slot`. If one did add a run field, the "new item
      owned / `runOffset`" check catches it.
  - Multi-select and duplicate do not exist in the editor today.
  - Two theoretical gaps remain in the backstop. See **m2**.
- **Baseline memo.** `withGeometry` is keyed on (saved scene, room) by identity, and also compares `dims`.
  - It is not stale after a save: `markSaved` builds a new baseline from the server's `result.scene`, which is a new
    object.
  - It is not stale after a room edit: the room is a new object.
  - Templates travel with `saved` (both are set in `load` and `markSaved`), so they cannot drift apart.
  - Parity with the server holds: both call `runGeometryBaselineOf(currentRoom, stored, dims, templates)` with the same
    S baseline (`designs.service.ts:739`). The only difference is the source of `dims` (the editor's product cache
    against the server catalogue), the same as the existing S baseline.
  - No test covers editor-side parity. See **m7**.
- **Fade.**
  - The fade goes through the existing `itemFadeAlpha` → `applyItemFade` path. There are no new materials or draws:
    cabinet materials are per instance (`ConfiguredItemMesh.tsx:122`), so fading one module never fades another.
  - Per-frame cost: one Map lookup is done by the store selector (memo hit), plus the existing traverse while an item is
    faded.
  - A selected member keeps ≥ 0.5. Its guests do not. See **m8**.
  - Interior faces have no entry: `layoutRuns` sets entries only when `roomWallIndex` is set, and the unit test covers
    this.
  - Slot and SURFACE guests on members follow their root.
- **Performance.** Nothing recomputes per render frame. `applyRunPoses` runs only in `commit`, `setRoom` and `load`. The
  geometric baseline is memoised. The fade map is recomputed on every **scene change**, including each transient drag
  frame of a free item. See **m6**.
- **Tests.** See **m7**. They assert real behaviour for load, `setRoom` (`past` and `future` included), locks, the
  re-derive in `commit`, the delete cascade with the partner corner, the fade map and the R3F mesh and triangle parity.
  The e2e is weaker than it looks: it bypasses derivation and does not tie the fade to a specific wall.
- **e2e/placement-and-view.spec.ts (12 failures).** From the code, 3255f74e cannot cause them:
  - The six tests (× 2 projects = 12, i.e. every test in the file) use rooms and scenes without `kitchenRuns`.
  - For such scenes every new path is a no-op:
    - `deriveRunPoses` returns the same scene;
    - `runFadeWalls` returns `EMPTY`, so `itemFadeAlpha` takes its old branches. This includes the 54-E spot/ceiling
      fade test;
    - `changesRunContent` is false, because there are no owned items, no `runOffset` and no runs;
    - `runCarriedGuests` is empty;
    - `withGeometry` returns the baseline unchanged;
    - `removeItem`'s `filterSceneItems` drops nothing without `slot`.
  - The only observable difference is the `X-Scene-Capabilities` value, which the API accepts.
  - All twelve failing together points at the environment (`setup` registration, the room PATCH, products or seed),
    which fits the implementer's revert check.

## Findings

### Blocking

None.

### Major

**M1. With the flag off, the newly editable CV3 designs can produce a save the server always refuses (an autosave
wedge).**

- **Where:**
  - `apps/web/src/editor/editor.store.ts:2555-2566` (`removeItem`, which prunes the partner's `corners`);
  - `packages/scene-engine/src/customFurniture.ts:364-376` (`changedCustomFurniture` compares runs by `stable(run)`, and
    an item's identity includes `variantId`);
  - `apps/api/src/rooms/designs.service.ts:526-534` (422 `FEATURE_DISABLED`).
- **Scenario:**
  1. The flag is on, a user builds an L kitchen, and the flag is then turned off. This is the kill-switch case that
     01a Part E promises "never blocks autosave".
  2. Before 03c that design opened read-only. Now it opens editable.
  3. The user deletes the last module of one run. The editor drops that run and removes the partner run's
     `corners.start`/`end`, as required by m10.
  4. On the server the partner run is now a "changed run", so the save returns 422 `FEATURE_DISABLED`. `EditorPage`
     shows the generic error text.
  5. Every later autosave sends the same scene and fails the same way, until the user undoes the delete. Unrelated
     edits made afterwards are not saved either.
  6. The same happens for `setVariant` on any CV3 item, because `variantId` is part of `customFieldsOf`, if that
     product has variants. The editor guard allows it deliberately ("finish or variant not locked").
- **Exposure:** none on live today (no CV3 designs exist there). It exists in any local or e2e database with seeded runs
  and the flag off, and on live after any future flag rollback.
- **Fix:** choose one.
  - (a) **Server, preferred:** in `changedCustomFurniture`, before comparing, normalise both the stored and the
    submitted run by dropping `corners` entries that name runs absent from the submitted scene. Removal then stays a
    non-change, consistent with "removing CV3 content is not a change".
  - (b) **Editor:** when `!customFurnitureEnabled`, refuse a delete that would prune a partner's corner, and refuse
    `setVariant` on CV3 items, with a flag notice.
  Add an API e2e: flag off, seeded L kitchen, delete one whole run, save → 200.

### Minor

**m1. Locked members still show every edit control, and dragging one floods the store.**

- **Where:** `three/PlacedItemMesh.tsx:1240-1277` (`onPointerDown` starts a drag) and `:247-345` (`SelectionToolbar`).
- **Problem:**
  - Rotate, the angle input, height, the mount switch, the variant sheet's family swap and **Replace** are all live for
    members and slot guests.
  - Replace opens the whole catalogue, and the refusal arrives only after the user has picked a product.
  - Dragging a member calls `moveItem` on every pointermove. Each call sets `placementNotice` and bumps
    `placementNoticeSeq`, which notifies every subscriber at pointer rate and restarts the notice timer.
- **Fix:**
  - In `onPointerDown`, when `isRunLocked`, select the item, raise the notice once and do not start the drag.
  - In the toolbar, use `ToolbarButton`'s existing `unavailable` prop (or hide the control) for rotate, height, mount and
    replace on run-owned items.

**m2. `changesRunContent` misses two backstop cases.**

- **Where:** `runs.ts:53-68`.
- **Cases:**
  - An **existing** free item that gains `runId` or `runOffset`, or a `slot` on a member. Only owned items from `before`
    and new ids are checked.
  - A run removed from `kitchenRuns` while its members keep their `runId`, which leaves dangling run refs and a
    structural BLOCK.
- **Exposure:** no current action does either. The function is the safety net for "a missed lock".
- **Fix:** also flag items that are owned in `after` (or have `runOffset`) but were not owned in `before`, and runs
  missing from `after` while an `after` item still names them.

**m3. Callers ignore a refused `commit`.**

- **Where:** `placeSurface` (`editor.store.ts:1482-1489`) and `addBundle` (`:2205-2207`).
- **Problem:**
  - `placeSurface` clears `placementNotice` and returns `true` after `commit`, so a refused move of a run-owned SURFACE
    slot guest (reachable through the toolbar's "repick" on a SURFACE-anchored slot guest) fails silently and erases
    the lock notice.
  - `addBundle` selects ids that were never added.
- **Fix:** compare `get().scene` before and after the commit, and return failure without clearing the notice.

**m4. Deleting a member can leave SURFACE guests of its slot guests dangling.**

- **Where:** `editor.store.ts:2556-2562`.
- **Problem:** `direct` follows one `parentItemId` level, and `filterSceneItems` follows only `slot.hostItemId`. A SURFACE
  item on a removed slot guest stays behind with a missing host. That is an `ANCHOR_SURFACE` 'missing-host' BLOCK, so
  the save is refused until the user deletes it by hand.
- **Exposure:** rare. A slot guest is seldom a surface host, but the engine supports the chain (`runCarriedGuests`, the
  D10 `rootWall`).
- **Fix:** take the closure over `parentItemId` and `slot.hostItemId` before committing.

**m5. Deleting a member with slot guests, or emptying a run, asks for no confirmation.**

- **Where:** `requestRemoveItem` (`editor.store.ts:1519-1523`).
- **Problem:** it only checks `parentItemId` children, so slot guests, the run and the partner's corner disappear
  without a dialog. Undo still restores them.
- **Fix:** include slot guests (`slot.hostItemId === id`) in the `deleteTarget` condition.

**m6. The fade map is memoised on the scene object, not on runs and members as §8.6 says.**

- **Where:** `runs.ts:136-154`.
- **Problem:** every scene change, including each transient drag frame of an unrelated free item, runs `layoutRuns`
  here, once more in `commit`'s `deriveRunPoses`, and once more inside `validateScene`. That is three layouts per drag
  frame on a kitchen scene. It is not per render frame and is cheap for the six-run kitchen, but it costs for no
  reason.
- **Fix:** reuse the layout from `deriveRuns` in `commit` (cache it next to the scene), or key the memo on the
  `kitchenRuns` array plus the member item identities. Bring the "As implemented" line and the spec wording into line.

**m7. Test gaps.**

- **Severity parity (§8.8, §11 "Parity"):** no web test checks it.
  - Load the stored kitchen, `setRoom` with wall 1 shrunk: `RUN_OVERFLOW` and `ROOM_BOUNDARY` should be WARNINGs in the
    editor. Then change a member: BLOCK.
  - After `markSaved(newScene)`, the baseline should follow the new scene.
- **Locks test:** `setItemHeight` is only tried on a FLOOR member and a FLOOR slot guest, where it returns early before
  any lock. Add a WALL member (the `perf-run-w*` runs). The notice is asserted once after five calls, so assert it after
  each call, or clear it between calls.
- **Undo/redo of a delete:** not covered. It should restore the run and the partner corner, and a redo should remove
  them again.
- **`kitchen-runs.spec.ts`:**
  - It loads runs without templates and places members by `setState`, so derivation is never exercised.
  - It asserts that "some member < 1 and some = 1" without tying the fade to the wall that faded.
  - Fix: read `shellFade.walls` in the page and assert that `fade(m_i) == round(walls[i])` for each member and that
    `free == 1`. Better, seed the perf kitchen with real templates.

**m8. A selected member stays at least half visible, but its slot guests and the SURFACE guests on it fade to 0.**

- **Where:** `PlacedItemMesh.tsx:1190-1199`.
- **Problem:** a half-transparent selected cabinet is shown without its built-in oven or the items on its top.
- **Fix:** cosmetic. Apply the selected floor (0.5) to items whose fade root is the selected id. The fade map can expose
  the root id.

## Notes (no action)

- Faded run modules below 0.25 alpha stop taking clicks (`PICKABLE_FROM`), the same as WALL items on a faded wall. This
  follows D10, but base cabinets on the near wall cannot be selected from the default view. Worth noting in the owner's
  phone check.
- `customFurnitureBaseline` initial state is cast to `EditorFurnitureBaseline`. That is harmless, because `saved` is
  optional and `withGeometry` returns the baseline unchanged without it.
- i18n `editor.run.locked` exists in both tr and en.

## Phone-test fix review (e9af29d1)

Independent code review, 2026-11-03. Read-only. Checks run: `vitest run shellFade.test.ts touchGesture.test.ts`
(7/7 pass), `tsc --noEmit` (clean), `eslint` on the touched files (clean). No Playwright, servers or DB.

**Verdict: approve with suggestions.** No blockers. Both root causes are right and both fixes are minimal.

### Verified

- **needsUpdate on the flip.** The cause is right: in three r186, `transparent === false` compiles the `OPAQUE`
  define, and `setProgram` does not re-key on `transparent` without a version bump. The material gets one version bump
  when the fade starts and one when it ends. `WebGLRenderer` keeps both programs in the material's own `programs` map,
  so later flips reuse them and nothing is compiled again.
- **No cross-instance bleed.**
  - GLB materials are cloned per instance (`Model` useMemo; the source GLTF materials are never touched).
  - `ConfiguredItemMesh` creates the cabinet materials per component (`slotMaterials` in useMemo).
  - Proxy materials are declarative and belong to their instance.
  - Multi-material meshes are covered by the array loop.
  - Overlay and outline materials are already `transparent`, so they never flip.
  - The invisible touch hit box flips but is never drawn.
- **Restore.** At alpha 1, `transparent` returns to `itemTransparent` with a second version bump, and `depthWrite`
  returns to `itemDepthWrite`. `depthWrite` is render state, so it correctly needs no recompile.
- **No per-frame churn.**
  - A selected item stays at 0.5 or more, which is still transparent, so it does not flip.
  - Wall alphas snap to their target within 0.005 (`RoomShell` fade loop), so they cannot hover around 1 and cause a
    flip every frame.
  - Ceiling ghosts sit at 0.3 and stay transparent.
- **Priority -0.5 is safe.**
  - In R3F 9.7.0, `subscribe` raises `internal.priority` only for `priority > 0`, so auto-render stays on.
  - The canvas uses the default `frameloop` ("always"). drei 10.7.8 `OrbitControls` updates at -1, so the order
    controls → shell → items holds.
- **touchGesture.**
  - It registers one capture listener set on the window, only once. That is a deliberate singleton, not a leak.
  - Capture on the window runs before R3F's canvas handlers, so the second finger's `pointerdown` already reads
    `multi`.
  - It never calls `preventDefault`, so the passive flag does not matter.
  - Both the tracker and `Draggable` handle `pointercancel`.
  - Mouse and pen take the old path: select and notice on pointerdown. Desktop click-to-select on locked items is
    unchanged.
  - WKWebView (iOS 13+) delivers `pointerType: 'touch'`.
- **Stale `lockedTap`.** If a finger lifts off the mesh, `lockedTap` is left behind, but it is harmless: iOS pointer
  ids do not repeat, and the next touch-down overwrites it.

### Findings

**S1 🟡 A missed touch `pointerup` or `pointercancel` leaves the tracker in multi-touch mode for good.**

- **Where:** `touchGesture.ts` `onDown`.
- **Problem:** `multi` is reset only when `down.size === 0`. If a pointer id is never released, every later
  one-finger touch makes `size > 1`. Locked modules then can no longer be selected by tap, and hover is off for the
  rest of the session. Possible causes:
  - a system gesture, or the app going to the background mid-touch, without a cancel
  - an RN overlay taking the touch over the WebView
- **Fix:** when `e.isPrimary` (the first finger of a new gesture), clear `down` and reset `multi` before adding.
  Add a unit test for it.

**S2 🟡 Hover can stay on an item after a pinch.**

- **Where:** `PlacedItemMesh.tsx` `onPointerOut`.
- **Problem:**
  1. The first finger's `pointerover` sets the hover before the second finger lands.
  2. During the pinch, and at its end, `onPointerOut` is skipped because `multi` stays true until the next gesture.
     That includes R3F's `pointerleave` → out after the lift.
  3. So the outline stays on that item until the next touch.
- **Fix:** gate only `onPointerOver`. `onPointerOut` clears at most once per item, because `over` is already
  blocked, so it adds no cost during a pinch.

**S3 🟡 The new locked-tap path has no test.**

- **Problem:** `touchGesture.test.ts` covers only the tracker. Nothing asserts what `Draggable` does with it:
  - a one-finger tap of 10 px or less selects and raises one notice
  - more than 10 px of movement, the first finger of a pinch, and `pointercancel` do none of that
  - mouse and pen still select on pointerdown
- **Fix:** add a small component or handler-level test (fake `ThreeEvent`s). Alternatively, add a Playwright touch
  case in `kitchen-runs.spec.ts` that taps a locked member and checks `placementNoticeSeq` advances by exactly 1.

**N1 💭 The shell fade now runs before CameraRig's flight loop and WalkthroughRig.**

- **Where:** CameraRig's flight `useFrame` and WalkthroughRig both run at priority 0.
- **Problem:** before this commit, CameraRig ran first by mount order. During a camera flight, the wall alpha is now
  computed from the previous frame's pose, one frame late. Items still read the same `shellFade`, so items and walls
  stay in step. The effect is negligible.
- **Fix (optional):** move CameraRig's flight loop to -1 (or -0.75), so that "the camera moves, then the shell
  fades" holds for every camera writer.

**N2 💭 The first fade of each material kind compiles a new transparent program.**

- **Problem:** the first time each distinct shader is faded (cabinet materials, GLB materials with
  `customProgramCacheKey` recess hooks), a new transparent program is compiled. On a phone that can be a one-time
  hitch at the start of the first wall fade.
- **Fix (optional):** pre-warm with `gl.compileAsync` on a transparent clone if the owner still sees a stutter on the
  first turn.

**N3 💭 On a free (unlocked) item, the first finger of a pinch still selects and starts a drag.**

- **Where:** `setPointerCapture` and `setDragging` on pointerdown.
- **Problem:** this is the older behaviour and is outside this fix's scope. It is the same performance and intent
  problem as on locked modules, and it can move furniture during a zoom.
- **Fix:** worth a ClickUp follow-up rather than a change on this branch.

**N4 💭 Only the OPAQUE-program check in the new e2e block catches the bug.**

- **Problem:** in `kitchen-runs.spec.ts`, the per-frame "alpha follows wall" check would also pass without the fix,
  because `opacity` was already written every frame. Only the `opaqueProgram` check tells the two apart. The claim in
  the commit message holds through that check.
- **Fix:** a one-line comment saying so would stop a later edit from dropping the check that matters.

## Phone round 2 fix review (682c615e)

Independent code review, 2026-11-04. Read-only. Scope: 682c615e, plus the code part of 2050aee0 (`issues.ts`, tr/en
`editor.issues.*`). Checks run:

- `vitest run` on `issues.test.ts`, `touchGesture.test.ts`, `DraggableLockedTap.ui.test.tsx`, `Lights.test.tsx` and
  `shellFade.test.ts`: 25/25 pass.
- `tsc --noEmit`: clean.
- `eslint` on the touched files: clean.

**Verdict: approve with one suggestion (R2-S1).** There are no blockers. All earlier findings are resolved:

- **S1:** `isPrimary` clears `down`, with a test.
- **S2:** `onPointerOut` is no longer gated.
- **S3:** the new `DraggableLockedTap.ui.test.tsx` covers tap, slide, pinch, cancel, mouse/pen and the rotation hold.
- **N1:** the flight loop runs at -1.
- **N4:** the e2e comment is in place.

### Verified

**Hover-out.** Only the start of a hover is suppressed during a pinch. The out event clears at most once per item, so
the cost is bounded.

**Rotation hold (`holdOrbitWhileDown`).**

- **Lift and cancel:**
  - It restores rotation on that finger's own lift or cancel, filtered by `pointerId`. Another finger's lift does not
    restore it.
  - It removes both window listeners when it ends.
- **Multi-touch:** while a hold is on, `enableRotate` is already false, so a second finger on another locked module
  finds the guard and does not stack a hold. Pinch dolly/pan does not need `enableRotate`.
- **Order against OrbitControls:** it works either way round.
  - If OrbitControls sees the down first, it enters TOUCH_ROTATE, but three-stdlib's touch-move rotate returns early
    while `enableRotate === false`.
  - If R3F sees it first, the one-finger ROTATE start is refused.
- **Views without rotation:** in TOP_DOWN, `enableRotate` is false and the guard returns.
- **CameraRig re-renders:** drei reapplies `enableRotate={rotate}` only when `rotate` changes, so a re-render does not
  clobber the hold. A switch to TOP_DOWN remounts the Canvas (`key`), so the old controls instance's late restore is
  harmless. Switching between 3D modes keeps `rotate` true and does not conflict.
- **Unmount mid-hold:** if the item is deleted while a finger is down, the window listener still restores rotation on
  that finger's lift.

**Sun map (`VIEW_ONLY_KEYS`).**

- The design is safe by default. Any key not on the list, including future store keys, still triggers a redraw, and
  a mixed change redraws too (tested).
- Nothing on the list can change what casts a shadow:
  - The shadow camera is fixed to the room.
  - Hover and selection outlines and handles do not cast shadows.
  - three's depth pass ignores opacity, so a selected item going from 0.1 to 0.5 alpha (or a guest raised by m8)
    leaves the map unchanged.
  - The only shadow-relevant effect of selection is an item becoming visible again from below 0.02 alpha. That flips
    `group.visible`, and `applyItemFade` already calls `requestLampShadowRefresh` for it.
- No real scene change can be classified as view-only.

**CameraRig at -1.**

- The flight loop now shares -1 with drei's `OrbitControls` update. OrbitControls is a child, so it subscribes first,
  and the stable sort keeps it first. Its relative order with the controls is therefore unchanged.
- During a flight `enabled` is false, so `controls.update()` is skipped anyway.
- The flight pose is now in place before the shell fade (-0.5). WalkthroughRig stays at 0. Walls do not view-fade in
  walkthrough, so that has no visible effect.

**Issue texts.**

- **Completeness:** `ISSUE_CODES … satisfies Record<IssueCode, true>` checks it both ways. Excess-property checking
  rejects a stale code, and a missing code fails typecheck.
- **Translations:** the test resolves every code, plus `CHAIR_UNDER_TABLE` and `RUN_OPENING_CONFLICT_WINDOW`, in tr
  and en.
- **Placeholders:** they match the engine's `details`:
  - `RUN_ITEM_LIMIT` → `limit`
  - `SLOT_LIMIT` → `limit`
  - `RUN_GAP` → `width` (`mm()`, metres to 3 decimals)
  - `CORNER_GAP` → `gap`
- **Window variant:** the `RUN_OPENING_CONFLICT` window key is chosen by `details.kind === 'window'`, which matches
  `runs/issues.ts`.
- **Wording:** the English texts match the engine messages. The Turkish is correct and natural, and keeps the existing
  term "mutfak dizisi".

### Findings

**R2-S1 🟡 A rotation hold whose lift is never delivered leaves one-finger rotation off for the session.**

- **Where:** `PlacedItemMesh.tsx` `holdOrbitWhileDown`.
- **Problem:** this is the same lost-lift case that S1 fixed in the gesture tracker: a system gesture, the app going
  to the background, or an overlay taking the touch. drei reapplies `enableRotate` only when `rotate` changes, so
  rotation stays off in 3D until the owner switches to TOP_DOWN and back.
- **Fix:** also end the hold on the next primary touch `pointerdown`. One option is a module-level "active hold" that
  `touchGesture`'s `isPrimary` branch (or a capture `pointerdown` listener) restores and clears before the new gesture
  is handled. Add a test next to the S1 one.

**R2-N1 💭 `SLOT_LIMIT` has one text for two different limits.**

- **Problem:** the engine raises `SLOT_LIMIT` per module ("A module can hold at most N", `itemIds: [hostId]`) and per
  design ("A design can hold at most N", `itemIds: []`). The single text "At most {{limit}} built-in items are allowed
  here" / "Burada en fazla…" reads wrong for the design-wide limit.
- **Fix:** add a sub-key, like `RUN_OPENING_CONFLICT_WINDOW`, chosen by `itemIds.length === 0`.

**R2-N2 💭 `RUN_OPENING_CONFLICT_WINDOW` uses "tezgahtan", while the rest of tr.json writes "tezgâh".**

- **Fix:** change it to "tezgâhtan" for consistency.

**R2-N3 💭 Metre values come out with a decimal point in Turkish ("0.05 m" rather than "0,05 m").**

- **Where:** `{{gap}}` and `{{width}}` interpolate the raw number. The existing `WALL_ITEM_DETACHED` and
  `WALL_TOO_SHORT` texts do the same.
- **Fix:** if the owner wants locale formatting, add an i18next number formatter for all of these together, not in
  this round.
