# CV3-05a2 web/editor review (7be3a7e0)

Reviewer: independent web/editor sub-agent, 2026-11-07. Read-only. I checked the code against
CV3-05a-kitchen-editor-ux.md rev 2 (§6.1, §6.4 Esc order, §6.5, §7 quota, §8, OD1–OD7) and the architect review
(M9).

Checks I ran (no servers, no Playwright, no DB):
- `scene-schema` and `scene-engine` dist rebuilt (`pnpm build`).
- `scene-engine`: typecheck clean; 61 files / 1057 tests pass.
- `apps/web`: `pnpm typecheck` (including e2e tsconfig) clean; 126 files / 1232 tests pass (1 skipped).
- `eslint` on the changed files: clean.
- Working tree clean afterwards.

## Verdict

**Approve with changes.** Nothing is Blocking. Three Major findings should be fixed before 05a3:
- a corner-choice dead end;
- replanning on every drag frame while the sheet is open;
- the `/plans` link dropping unsaved edits.

The partition-face tap band should also be fixed then, or on-device evidence should show that it works.

What is right:
- Entry gating (ToolRail and CatalogSheet card: `customFurnitureEnabled && !readOnly`; EditorShell guard).
- The `modal` default keeps every other sheet byte-for-byte the same (backdrop, 78 %, no `aria-modal`).
- On phones the non-modal wrapper is `pointer-events-none` and the panel `pointer-events-auto`. The bottom row (z-10)
  sits under the sheet (z-20), as before.
- `touch-pan-y`, `select-none` and the callout lock apply only to the kitchen panel and the picker (CSS on those
  elements), so they go away when the sheet unmounts.
- The view offset is cleared in the effect cleanup, and CameraRig unmounts in walkthrough mode.
- Picks are numbered in chain order.
- Oluştur is one `commitRun` step (test checks `past.length === 1`).
- The ghost is ≤ 2 meshes, disposes its geometry and is not raycast.
- tr/en key parity has a test.

## Major

**M1 — A corner choice can make the plan refuse and the corner chips then disappear (dead end).**
- Where: `KitchenSheet.tsx:241-253` (chips rendered from `summary.corners`), `:249-250` and `plan.ts:983-989`.
- Scenario: a U kitchen with two corners. The user sets corner 2 (for example Kör, owner P), then changes corner 1.
  Corner options are computed in chain order and "see what the previous corner took". Corner 2's stored choice can
  stop being allowed, so `planKitchen` returns `{refused: 'corner'}`. Then `summary` is null and the whole Köşeler
  fieldset disappears. All that is left is "Seçilen köşe türü bu köşeye uymuyor." with Oluştur disabled. Geri → Devam
  does not help, because corners are only reset when the picks change. The user has to deselect and reselect a wall.
- Fix (either):
  - when corner k changes, drop `draft.corners` entries for corners after k (simplest);
  - or on a `corner` refusal, keep rendering the last good `summary.corners` and highlight the refused vertex.

  Add an RTL test for the U case.

**M2 — While the kitchen sheet is open, every drag frame replans the kitchen twice and rebuilds the ghost.**
- Where: `KitchenGhost.tsx:209-221` and `KitchenSheet.tsx:169-173`. Both depend on `scene`.
- Scenario: the sheet is non-modal on purpose, so the user can drag a sofa in 3D while it is open.
  - `PlacedItemMesh.tsx:1397` calls `moveItem` on every pointermove, which commits a new `scene`.
  - Each frame then runs `previewKitchen` twice (ghost and sheet). Each run includes the new `layoutRuns` inside
    `reserveNeighbourCorners`.
  - The ghost also runs `sceneWithPlan`, builds up to 60 `BoxGeometry` objects and calls `mergeGeometries`.
  - On top of that come `useWallChoices`' `layoutRuns` and two `kitchenChain` calls, all on the phone's main thread.

  §8 sets the drag budget (≤ 4 ms derive and rebuild on desktop CI), and fallback 3 there is "freeze the kitchen sheet
  subscriptions while dragging".
- Fix:
  - freeze both memos while `dragging` (keep the last plan and geometry, recompute on drop);
  - compute the plan once (e.g. a `kitchenPreview` derived in the store from `kitchenDraft`, or the sheet's plan
    passed to the ghost) instead of twice.

**M3 — The "Planlar" link leaves the editor through SPA navigation with unsaved edits.**
- Where: `KitchenSheet.tsx:369` and `:379` (`<Link to="/plans">`).
- Scenario:
  - autosave fires after 2 minutes idle (`EditorPage.tsx:17`);
  - `beforeunload` (`EditorPage.tsx:137-143`) does not fire for router navigation, and the app has no `useBlocker`;
  - so a tap on "Planlar" in the quota refusal unmounts the editor and loses up to 2 minutes of edits;
  - in the mobile WebView it also opens the web `/plans` page inside the embedded editor instead of the app's native
    plans screen.
- Fix:
  - save first (or confirm when `dirty`), then navigate;
  - in the embedded editor, use whatever route the editor already uses to leave for app screens, or show the text
    without a link there;
  - add a test that a dirty design is not left silently.

## Minor

**m1 — Partition faces A and B are hard to tell apart by touch.**
- Where: `KitchenPlanPicker.tsx:112` and `:120-123`.
- The two 44 px bands sit only 0.12 m (plus the half-thickness) apart. At a phone's `h-48` scale (≈ 43 px/m for a
  4 × 3.2 m room) that is about 10–15 px, so they overlap by about 30 px. The later band (face B) wins the overlap, and
  face A is only tappable on a thin outer strip. The button list is an alternative, but sighted users tap the plan.
- Fix (one of):
  - give each face a one-sided band (offset half the band width in px along its normal, from the viewBox scale);
  - or a tap on a partition asks "A yüzü / B yüzü".
- Also check on the iPhone that WebKit hit-tests `vector-effect: non-scaling-stroke` at 44 px.

**m2 — Plan labels are too small on a phone.**
- Where: `KitchenPlanPicker.tsx:104` and `:126-127`.
- The no-go names (0.16 m) and the pick numbers (0.18 m text, 0.16 m circle) are sized in metres. At about 43 px/m
  that is a 7–8 px font, which is unreadable. Size them from the px-per-metre of the viewBox instead.

**m3 — The camera offset is fixed (22.5 % of the canvas), not measured from the sheet.**
- Where: `CameraRig.tsx:55-64`.
- The panel is always at 45 % in setup, so the fixed value is acceptable for 05a2, but:
  - in the "done" step and short pick states the sheet is smaller, so the kitchen sits too high;
  - `TOP_DOWN` (orthographic) gets no offset, so the kitchen can sit under the sheet there;
  - focus and reset framing (`poseForFrame`) still frame for the full canvas height, while the visible part is 55 %.
    §6.1 asks for "a bottom view offset equal to the sheet height".
- Fix: measure the panel with a `ResizeObserver` (store the px height) and use it for both `setViewOffset` and the
  framing distance. If this stays fixed for now, record it in the spec.

**m4 — The summary does not warn before the quota is exceeded.**
- Where: `KitchenSheet.tsx:182-184` and `:355-357`.
- `placements > limit` shows as plain "16 / 15 ürün" and Oluştur stays enabled; the refusal only comes after the tap.
  §7 says the setup summary itself checks the limit.
- Fix: colour the line in warning, show `editor.placementLimit` with the wall-unit hint inline, and optionally disable
  Oluştur.

**m5 — Tapping Solo again resets its width to 70.**
- Where: `KitchenSheet.tsx:260`.
- Choosing Solo while it is already selected at 80 resets it to 70.
- Fix: `kind === 'SOLO' ? { kind, width: fridge.kind === 'SOLO' ? fridge.width : 0.7 } : { kind }`.

**m6 — The look defaults are copied in the UI instead of taken from the engine.**
- Where: `KitchenSheet.tsx:333` and `:339`.
- The ids are duplicated rather than taken from `DEFAULT_KITCHEN_LOOK` (`plan.ts:178`).
- When a default id is hidden or missing, the chip falls back to `list[0]`, but the engine still uses
  `DEFAULT_KITCHEN_LOOK`, so the chip shown is not what gets built.
- Fix: export and use `DEFAULT_KITCHEN_LOOK`, and write the shown fallback into the draft (or let the engine pick the
  same fallback).

**m7 — A corner left empty shows the preselected chip.**
- Where: `KitchenSheet.tsx:249`.
- `draft.corners?.[v] ?? c.planned ?? c.preselect`: when the plan leaves a corner unlinked (`planned === null`,
  `cornerLeftEmpty`), the chips show the preselect (for example L) as checked even though nothing was built there.
- Fix: show no chip as checked (or a "Boş bırakıldı" note) when `planned === null`.

**m8 — "Devam eden duvar" is a checkbox whose label changes with its state.**
- Where: `KitchenSheet.tsx:120-126`.
- The label reads "Devam eden duvar: ilk duvar" or "…: ikinci duvar" depending on the checked state. Screen readers
  hear the state and the label change together, and "ilk/ikinci" does not name the walls the picker shows.
- Fix: a two-option radio group named after the picker labels ("Duvar 4" / "Duvar 1").

**m9 — The chip radio groups have no arrow-key navigation.**
- Where: `KitchenSheet.tsx:45-82`.
- Every radio is a Tab stop and the arrow keys do nothing. `MountSwitch` already has the radio pattern
  (`MountSwitch.tsx:176`). Reuse it, or use `aria-pressed` buttons, which §6.5 also allows.

**m10 — Walls that already hold a run are only dimmed in the button list.**
- Where: `KitchenPlanPicker.tsx:155`.
- The dimming (`opacity-60`) is visual only, so screen-reader users get no hint until the `hasRun` refusal.
- Fix: add "· mutfak var" to the label or link it with `aria-describedby`.

**m11 — The draft is lost on walkthrough round trips.**
- Where: `EditorShell.tsx:283`.
- The sheet unmounts in walkthrough mode while `store.sheet` stays `'kitchen'`. On return it remounts at the pick step
  with a reset draft. This is minor, but it surprises the user.
- Fix: keep the draft and step in the store, or close the sheet when the walkthrough starts.

**m12 — Turkish and English wording.**
- `corner.lBlocked` + `what.angle` reads "köşeye 90 cm içinde dik olmayan köşe var" (en: "there is a corner that is
  not square within 90 cm of the corner"). An angle is not "within 90 cm". Give it its own sentence:
  "L köşe sığmıyor: köşe dik değil."
- en `done`/`counts` "{{runs}} runs, {{modules}} modules" gives "1 runs" for a straight kitchen without wall units. Use
  `_one`/`_other` or a neutral form.
- The rest of the tr text reads naturally ("Tavana göre", "90 cm (tavan 2,60 m)", "Açık uçlara yan panel",
  "Kapının diğer tarafı (… +1 yerleşim)").

**m13 — The tests miss parts of the M9 behaviour.**
- `kitchen-editor.spec.ts:60-61` says "the 3D canvas stays reachable" but only asserts the dialog is visible. Assert
  real pass-through:
  - `document.elementFromPoint` above the panel returns the `canvas`;
  - a tap there selects an item, or a drag there orbits.
- The RTL test checks class names only, which is fine for jsdom.
- Nothing covers the camera view offset (set on open, cleared on close). Add a CameraRig unit test, for example with a
  mocked `useThree` at 390 px width.
- The Playwright steps cover Özelleştir › Mutfak but not the "Mutfak tasarla" card (RTL covers that).

**m14 — The engine test for `reserveNeighbourCorners` covers one side only.**
- Where: `plan.ts:2753` and `existingRuns.test.ts:127`.
- The logic is sound, with one point to confirm:
  - for a chain end on a room vertex whose neighbour wall (outside the chain) holds a same-kind run reaching the
    vertex, it reserves a plain-corner joiner on the new wall (BASE: `joinerReserve` + overhang + 5 mm;
    WALL: `joinerReserve` + 5 mm);
  - it skips reflex vertices, vertices that are chain corners, neighbours inside the chain, and partition faces;
  - it mirrors `planWallRunsFor`;
  - the BASE reserve goes into `w.base` (blocks) and the WALL reserve into `w.cw.occupied.WALL`. Confirm the fridge
    and fill paths read the WALL reserve the same way.
- The test covers only the `hi` end (w3 into vertex 0) and only BASE.
- Fix: add the `lo` end (a second kitchen on w1 after w0) and a WALL-run case. Add one more case where the neighbour
  run stops short of the vertex (no reserve expected), which tests the `reach` threshold.

## Notes (no change needed for 05a2)

- Stacking (`kitchenModule`), the Esc order beyond "close the kitchen sheet", and the post-create tabs
  Modüller / Dizi / Uyarılar are 05a3/05a4 scope. 05a2 ends at a "done" step with Kapat. Esc closes the kitchen sheet
  through `editorShortcuts.ts:65`, because `aria-modal={false}` does not match the `aria-modal="true"` filter.
- With the non-modal sheet open, the Özelleştir menu can open another sheet, which replaces the kitchen sheet and
  discards the draft. That is acceptable with the single `sheet` slot; mention it in the onboarding hint if users trip
  over it.
- Landscape phones (≥ 768 px wide) get the desktop floating panel. Its height is `calc(100vh - 200px)` (≈ 190 px), and
  there is no view offset. This is the same as the other sheets.
