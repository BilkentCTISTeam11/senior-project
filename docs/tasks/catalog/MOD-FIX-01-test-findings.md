# MOD-FIX-01 — fixes for the 2026-11-10 manual test findings

Status: implemented 2026-11-10 — d92758d0 (A), a49d5829 (B), 762ca352 (E), b9e42a52 (C+D), 5eef1bed (review follow-ups).
Deviations: engine clamp tests live in `compositionGroup.test.ts`; EN fallback `placement.sofa` is lower-case ("modular sofa", mid-sentence); EN `chooseComposition` has `_one`/`_other`.
Rev 2 (architect review applied 2026-11-10).
Branch: `fix/mod-findings` (local, from `test/mod-env-dilara`; only the fix commits go to the PR, rebased on `origin/main`).
Source: `MOD-manual-test-2026-11-10.md` § Findings, root causes from task 67.

Five independent parts, one commit each, in this order: **A** (admin top view), **B** (group outline), **C** (no wall
snap on rotate / remove-module), **D** (invertible rotation near a wall), **E** (room-picker banner).
No migration, no API change, no scene-schema change.

---

## A — Admin "Doğrula" top view renders wrong (A4)

**Root cause.** `apps/web/src/admin/modular/ModularPresetCanvas.tsx`: drei 10.7.8 `OrbitControls makeDefault` creates its
controls in `useMemo([camera])`; when `TopCamera` becomes the default camera the new controls start with target (0,0,0)
and their per-frame `update()` overrides the `lookAt` done in `TopCamera.onUpdate`. Perspective is unaffected because
`Stage` wraps the scene in `<Center>`. Top mode also lights with ambient 1.2 + directional 1.2 and no environment, so the
light fabric washes out.

**Change.**
1. Export a pure helper `topViewFrame(rect, size) → { target: [x, 0, z]; zoom }` (centre of `rect`, or the origin when
   null; zoom as today). `TopCamera` and the controls both use it; memoise the target array with `useMemo` on the rect
   values so r3f does not re-apply a fresh array each render (a pan must not snap back).
2. In top mode render `OrbitControls` with `target={frame.target}`. Move `OrbitControls` inside the subtree keyed on
   `top` (today it sits outside the `Suspense`, line ~117) so the controls are rebuilt with the camera.
3. Top-mode lighting: `<Environment preset="city" />` + `<ambientLight intensity={0.2} />` (the equivalent of
   `Stage intensity={0.6}`); remove the ambient 1.2 / directional 1.2. Do not use `Stage` in top mode.
4. Key the mode subtree on `top`. The perspective framing comes back because `Stage`'s `Bounds fit` re-fits on remount
   (the Canvas default camera itself is not reset by the key).

**Accept.** Every Bagley preset, Dove and Linen: the top view shows the sofa centred and fully in frame, fabric readable,
grey boxes for unmapped Linen modules, the orange outline and size label. Top → perspective → top → perspective returns
the perspective fit each time (Bounds re-fit). **Test:** unit test of `topViewFrame` (rect centred at (3, 2) → target
(3, 0, 2); null rect → origin; zoom). The existing canvas test mocks `Canvas` to null, so do not assert inside it.

## B — No visual cue that the whole group is selected (E2)

**Now.** `editor/three/Viewport.tsx:179` passes `selected={item.id === selectedId}`; `selectedCompositionId` is set by
`select` (MOD-3 §3.2) but no renderer reads it.

**Change.**
1. Viewport builds `groupMembers: Set<string>` from `scene.compositions.find(c => c.id === selectedCompositionId)?.modules
   .map(m => m.itemId)` — the same membership rule as `compositionOfItem` (`modularEditing.ts:40`), not
   `item.compositionId`. Pass `groupSelected={groupMembers.has(item.id) && item.id !== selectedId}`.
2. `ItemOutline` gets `variant?: 'primary' | 'group'` (default primary). Group = selected colour, thinner line, lower
   opacity. Pass `lineWidth`/`opacity` down as props; do not change `ShellEdgesLine`'s defaults (shared with shells).
3. Precedence in `PlacedItemMesh` (lines ~221-222): surfaceCandidate > selected > hovered > group. A hovered group member
   shows the yellow hover outline (as today); when not hovered it shows the group outline.
4. `groupSelected` does not set `selected`: no `SelectionRing`, measurements, handles or toolbar change. Only drawn when
   `editable` (already false in FLOOR_PLAN, WALKTHROUGH, read-only). The 2D `FloorPlanView` is out of scope.

**Accept.** Tapping any member outlines every member of that group; the tapped one keeps the primary outline. Deselect,
Dağıt and Kanepeyi sil clear the group outline. **Test:** Viewport/PlacedItemMesh test for the prop wiring and that an
item claiming a `compositionId` but not listed in `modules` is not outlined.

## C — Rotate and remove-module must not wall-snap (E6, part of E3)

**Now.** `relayoutGroup` → `clampComposition` (scene-engine `compositions.ts:1315`) always runs `snapFootprintToWalls`
(0.12 m) before clamping. MOD-00 §4 (line 256): removing an end module moves the anchor to a surviving neighbour
"without moving it" — the snap moved the rest 10.75 cm to the wall. Snapping is for placement-style moves.

**Change.**
1. `clampComposition(comp, rev, room, avoid?, options?: { snap?: boolean })`, default `snap: true`. `snap:false` skips
   `snapFootprintToWalls` and only clamps into the room. Update its doc comment (`compositions.ts:1301-1314`).
2. `relayoutGroup(…, options)` gains `snap?: boolean` and forwards it; update its doc comment.
3. `transformGroup` (editor.store.ts:1793) gains an explicit `snap?: boolean` option (default true). `snap: false` from:
   - `rotateCompositionBy` (~5737, GroupToolbar ±15°);
   - `setRotation`'s group branch (~4658), reached from `rotateItem` (item toolbar ±15°, R key `editorShortcuts.ts:88`),
     the numeric rotation input and rotation drag;
   - `removeModuleFromComposition` (~5717).
   Unchanged (keep snapping): move/nudge/drag/drop through `transformGroup`, `addComposition` (~5600), `reclampGroups`.
   The reconfigure path (`planReconfigure`, 1951-1997) does not go through the clamp and is not touched.
4. **Tests (scene-engine):** `snap:false` leaves a fitting group within 0.12 m of a wall unmoved; default still snaps;
   `snap:false` with a group that does not fit is still clamped inside (or `outside`). **Store:** removing the end module
   of a group within 0.12 m of a wall leaves the remaining members' positions unchanged (1e-6).

## D — Rotation near a wall is not invertible (E3)

**Now.** A rotation whose bounding rectangle crosses a wall is clamped inward; rotating back keeps that translation.

**Change.** A shared helper used by both rotation entry points (C.3) keeps a **non-reactive, module-level** base:
`rotationBase: { compositionId: string; base: Composition; scene: SceneDocument } | null`.
1. Before a rotate, if `rotationBase?.compositionId === id && get().scene === rotationBase.scene`, propose
   `rotateComposition(base, rev, targetRotationY − base.rotationY)` where `targetRotationY` = current `rotationY` + delta
   (or the absolute value for the numeric input / drag); otherwise start a new base = the current composition.
2. Clamp with `snap:false`. Only if the result is ok, store `rotationBase = { compositionId, base, scene: get().scene }`
   (read **after** the commit; `commit` replaces the scene via `deriveRunPoses`). An `outside` failure leaves the base as
   it was.
3. No action list is needed: any other commit, undo, redo or load changes the scene reference and ends the series;
   `markSaved` does not replace it. Each rotate stays its own commit (undo steps one rotation).
4. Reset `rotationBase` in test fixtures.

**Accept.** Near a wall, +15, +15, −15, −15 returns every member to its starting position and rotation (1e-6) via both
`rotateCompositionBy` and `rotateItem`. **Tests:** both round trips; base dropped after a nudge; undo then rotate
starts a new base; an `outside` failure does not change the base.

## E — Room-picker banner names one module (C6)

**Now.** `ConfiguratorPage` navigates to `/rooms?place=<productId>&compose=…`; `RoomsPage` shows `placement.choose`
with that one product's name.

**Change.**
1. `ConfiguratorPage.onPlace` navigates with `state: { composeName: <system name> }` (non-embedded path).
2. `RoomsPage`: when `place` is present and `compose` is present and within `COMPOSE_PARAM_MAX` (as `composeSearch`
   checks) and `decodeComposeDraft(raw)` succeeds (scene-schema `modular.ts:164-175`), show
   `placement.chooseComposition` = "{{name}} ({{count}} modül) için bir oda seç" (EN "Choose a room for the {{name}}
   ({{count}} modules)"), with `count = draft.m.length` and
   `name = state.composeName ? t('placement.systemSofa', { system }) : t('placement.sofa')`
   (`systemSofa` = "{{system}} kanepe" / "{{system}} sofa"; `sofa` = "Modüler kanepe" / "Modular sofa").
   Otherwise (no compose, too long, decode failure) the banner is unchanged.
3. `location.state` survives a reload under BrowserRouter; only a shared link or the embedded (`postToHost`) path uses
   the fallback name. `state.placeProductId` is untouched; the cancel button already clears state.

**Accept.** Configurator → Odaya yerleştir: "Bagley kanepe (3 modül) için bir oda seç"; reload: same text; a pasted link:
"Modüler kanepe (3 modül) için bir oda seç". **Tests:** RoomsPage with state, without state, invalid compose (old
banner), no compose (old banner); tr + en keys.

**Noted, out of scope:** the "Oda oluştur" links (`/rooms/new${place}`, RoomsPage ~164/187) drop `compose` — check
separately and file it if real.

---

## Checks per part (one at a time, never in parallel)
- After engine changes: `pnpm --filter @keyif/scene-engine build`, then `pnpm -r typecheck`.
- Scoped vitest only: engine `src/compositions`; web files touched (`src/admin/modular`, `src/editor` modular/store
  tests, `src/pages/RoomsPage`, `src/configurator`).
- eslint on changed files: `pnpm exec eslint --max-warnings 0 <files>`.
- After all parts (Claude): API e2e modular, the two modular Playwright specs (`--timeout=120000`, fixture applied by
  hand, purged after), and a browser re-run of manual steps A4, C6, E2, E3, E6.

## Out of scope
Elvas / other series, composite ghost (CV2-12), the 1 cm mapping rule, 2D `FloorPlanView` selection, non-modular
selection look.
