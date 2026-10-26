# CV2-08b — review fixes (2026-10-26)

Independent Code Reviewer: changes requested (1 regression). Independent web/editor + runner reviewer: UI
changes; runner NOT YET. Orchestrator full run: build/typecheck/lint/all tests pass (engine 330, api 279,
web 305, worker 159, mobile 473).

## Must fix
F1 (regression). `EditorPage.tsx:120-122`: remove the `[role="dialog"]` shortcut guard (Sheet is a focused
   dialog: Escape/Ctrl+Z/Ctrl+S/Delete/R broke while a sheet is open). If a guard is needed use
   `[role="dialog"][aria-modal="true"]`. Unit test: with a sheet focused, Escape closes it and Ctrl+Z works.
F2. Missing i18n key `common.delete` ("Sil"/"Delete"); add a test that renders real tr/en keys for the new UI.
F3. `placementNotice` lifecycle: shown through the existing notices stack (`EditorPage.tsx:268`, `Alert`),
   dismissible, cleared on the next commit/selection/sheet change or after ~4 s; always-mounted
   `role="status"` region (text swapped) so it is announced. Tests.
F4. Enter in the pick banner: ignore when focus is on a button/link/radio.
F5. Touch: an off-host tap keeps the pick and shows "Vurgulanan bir yüzeye dokunun"; decide at pointerup
   only (orbit/pinch allowed while picking); track `pointerId`, ignore multi-touch. Update e2e line ~191.
F6. Performance: don't write `cameraTarget` per frame — read the controls target in `startSurfacePick`;
   keep a `hostIds` Set in `surfacePick`; `previewSurface` skips updates when host/position/reason are
   unchanged.
F7. `addItem` returns the pick result; CatalogSheet stays open with `editor.surface.noHost` (E4).
F8. `replaceItem` non-surface anchor refusal gets its own key `editor.replaceAnchorRefused`.
F9. Restore the deleted MountSwitch test "does not reuse a tapped reason when the cause changes" (noWall vs
   dragging).
F10. `surfacePlacement.ts:115` uses `SURFACE_OVERHANG`, not 0.02.
F11. Guest drag keeps the pointer-down grab offset (no jump).
F12. `SurfacePicker.tsx`: reset `suppressClick` and `down` in `end`; remove the tinted box; the active host
   uses `ItemOutline selected`; counter shows the host name; touch copy instead of arrow/Enter/Escape.

## Polish
P1. Copy: en `deleteGuests` `_one`/`_other`; tr `replaceRefused` "Yeni ürün bu yüzeye sığmıyor",
    `bundleRefused` "Setteki bazı eşyalar yerleştirilemediği için set eklenemedi", `rotationRefused`
    "Bu açıda ürün yüzeyden taşar", `geometry` "Bu yüzey bu ürünü taşıyamaz"; en `repick` "Move to another
    surface"; remove unused `editor.mount.carriesItems`.
P2. Repick as `ToolbarButton` with icon + `aria-label` (44 px target, fits next to the 3-option switch);
    banner buttons styled like the wallPick banner; confirm Delete button with danger tone (follow
    `admin/components/ConfirmModal`).

## Runner / e2e (must fix before execution)
R1. The API boot runs `CreateBucket`/`PutBucketCors` on the shared `keyif-catalog` bucket with the runner's
    `CORS_ORIGINS`. Orchestrator decision: preflight saves `GetBucketCors`; postflight restores it and
    verifies byte-equal; the evidence records both.
R2. Don't depend on `cameraTarget` order: tap the nightstand's projected top, then "Yerleştir".
R3. Wait for a stable camera pose after "3D üstten" before projecting.
R4. `fixtures.cjs`: `SELECT current_database()` must be `keyif_catalog_e2e` before the first write.
R5. `free()` also probes `::1`; after `ready()` assert the API child is alive.
R6. Before launch assert `apps/api/dist` and `packages/*/dist` are newer than their sources (or rebuild).

## Re-verification (2026-10-26) and follow-up G1–G5

Code reviewer: 10/11 verified (engine 330, web editor 255). Web/runner reviewer: all UI and R1–R6 verified;
runner SAFE TO RUN after the e2e assertion fix. Orchestrator full run: all green (web 318), API dist rebuilt.

G1. `apps/web/e2e/opening-snap.spec.ts:55,61`: use `addItem(...).value` (assert `ok`).
G2. While `surfacePick` is set, ignore pointer-down in `DraggableOpening.tsx:66`, the height handle
    (`PlacedItemMesh.tsx:852`) and `SunHandle.tsx:74` (or hide them while picking); test.
G3. `surface-placement.spec.ts:249-250`: assert the lamp's offset from the host after the drag equals the
    offset before it (precision 3), not ≈ 0.
G4. Desktop hover: moving off a host keeps the last preview; pointer-neutral copy when no host is hovered.
G5. Pick banner `role=status` (`SurfacePlacementUI.tsx:49`) always mounted, text swapped.
