# CV2-07b — Editor mount switch and "Montelenebilir" chip

Concrete part 2 of `CV2-07-mountable-products.md` (plan §2-§3, architect clarifications B1-B8) on top
of CV2-07a (`6b15b65`: `effectiveAnchors`/`isMountable`/`productPlacement` in
`packages/scene-engine/src/anchors.ts`, `defaultWallMountHeight`/`DEFAULT_WALL_MOUNT` in
`mountRules.ts`, API `allowedAnchors`/`mountable` + `?mountable`/`?allowsAnchor`, engine compat
WARNING keyed on (itemId, productId)). Base `3a3050d`. Web only (mobile uses the WebView editor).
SURFACE hosting stays CV2-08; this part offers only FLOOR ↔ WALL.

## 1. Mount switch (selected item)

- `SelectionToolbar` (`apps/web/src/editor/three/PlacedItemMesh.tsx:117`) shows a segmented control
  "Zemine koy | Duvara monte et" (en "On the floor | Mount on wall") only when the item's product is
  `mountable` and the current anchor is FLOOR or WALL. Hidden in walkthrough and floor-plan modes where
  other item actions are hidden; disabled with a tooltip when the room has no wall long enough for the
  item's width.
- Store action `setItemAnchor(itemId, anchor)` (one undo step, one `markDirty`):
  - FLOOR → WALL: nearest wall to the item's current position whose length ≥ item width; `wallIndex`
    set; position projected onto that wall with the existing wall-drag maths (inward offset
    `depth / 2`, `PlacedItemMesh.tsx:1021`), clamped inside the wall ends; `rotationY` cleared/aligned
    to the wall normal as WALL items already are; bottom height from `defaultWallMountHeight`
    (category table, clamped to `[0, ceiling − height]`).
  - WALL → FLOOR: keep the horizontal position, step it inward by `depth / 2 + 0.02` so the item clears
    the wall, `y = 0`, `rotationY` = the wall-facing angle the item had, clear `wallIndex`.
  - The result must pass `validateScene` placement for the new anchor; if not (collision, opening
    overlap), the switch still applies and the existing issue chips show the problem (same as dragging).
  - Hosted children (CV2-08) don't exist yet; the action rejects items with children to stay safe.
- The anchor shown in the toolbar, height handle (`isHeightAdjustable`) and wall drag follow the
  **item** anchor everywhere (07a moved the rules; this part removes the remaining `product.anchorType`
  reads in placement code paths).

## 2. Placement entry points

- Catalogue add (`addItem`, `editor.store.ts:~491/~561`) keeps the product default anchor; WALL default
  items get their bottom height from `defaultWallMountHeight` instead of the fixed `Math.min(1.4, maxY)`
  (fallback stays 1.4). `addBundle` same rule per member.
- `replaceItem` (`:640`): the replacement must allow the item's **current** anchor
  (`allowedAnchors.includes(item.anchor)`); CatalogSheet's replace mode filters with
  `?allowsAnchor=<item.anchor>` instead of exact `anchorType` (`CatalogSheet.tsx:22/58`). A replacement
  that is mountable keeps the item's anchor and wall; height re-levelled with the replacement's size.
- `proxyTexture.ts:20` glyph and `Lights.tsx:62` use the item anchor.

## 3. Catalogue "Montelenebilir" chip

- `CatalogSheet` and `DiscoverPage` get a toggle chip "Montelenebilir" (en "Mountable") that adds
  `mountable=true` to the product query (combines with category/branch, search, room-type, pagination).
  Shown only when the current category branch contains at least one mountable product (cheap: first page
  count) — or always, if simpler, with an empty-state message.
- Product cards show a small wall-mount badge when `mountable`.

## 4. i18n, accessibility, analytics

tr/en strings for the control, tooltip, chip, badge, empty state. The segmented control is a radio group
(keyboard and screen-reader labels). No new analytics events.

## 5. Tests and evidence

- Unit (store): FLOOR → WALL picks nearest valid wall, sets `wallIndex`, offset, height from the table,
  one undo step; WALL → FLOOR clears the wall and steps inward; non-mountable/short-wall refusal;
  replacement keeps a WALL anchor only when allowed; addItem wall height from the table.
- Component: toolbar control visibility (mountable vs not, modes), chip toggles the query param.
- Engine parity: the switched scene validates on the server path (design save) — covered by an API e2e
  that saves a design with a TV switched to WALL (isolated stack, orchestrator-reviewed runner).
- Web e2e (isolated stack, API 3101 / web 5274, keyif_catalog_e2e): add a mountable fixture product
  (TV or wall cabinet) in the test's own data, place it, switch to wall and back, save; chip filters the
  catalogue. Mobile emulation + desktop.
- Scoped web lint/typecheck/unit, API unit if touched, api-client parity.

Workflow: architect closure → Claude implementation agent (Codex quota exhausted until 10-30) →
independent Code + web/editor review → fixes → isolated e2e (orchestrator-run) → local commit.

## 6. Architect closure clarifications (2026-10-25, binding; override §1-§5)

D1. Control shown when the product's `allowedAnchors ⊇ {FLOOR, WALL}` (not `mountable`, which also
    accepts WALL+SURFACE); today: televizyon, mutfak-dolabi, lavabo-dolabi, semsiye-tente.
D2. Show it wherever `SelectedItemToolbar` shows (hidden only in walkthrough, `PlacedItemMesh.tsx:113`).
D3. Wall choice = pure helper shared with the drag snap (`PlacedItemMesh.tsx:1047-1075`): candidates
    are walls with length ≥ item width whose inward side contains the item centre; rank by distance from
    the item's back-face midpoint to the segment; ties within 1 cm → lowest index. OPENING_FRAME_COLLISION
    and STRUCTURE_COLLISION are BLOCKs (`validation.ts:399-441`): save stays blocked until moved.
D4. Height clamp uses the minimum `ceilingElevationAt` over centre and corners at the new position
    (`validation.ts:305-308`); respect `isHeightAdjustable`/`pinnedHeight`.
D5. Rotation: FLOOR → WALL stores `rotationY = normalizeAngle(atan2(n.x, n.z))` (same as
    `placedItemRotationY`, `geometry.ts:24-31`); WALL → FLOOR uses `placedItemRotationY(item)`; invalid
    `wallIndex` → keep the angle and skip the inward step.
D6. WALL → FLOOR: the back face is already flush; step ≈ 0.02 m inward, then the `moveItem` floor
    pipeline (snap, `clampFootprintToPolygon`, `y = floorElevationAt(...)`, `editor.store.ts:706`),
    extracted as a helper (raised floors exist; never `y = 0`).
D7. Origin: CV2-05a4 (`editor_bbox_bottom_center`, `depth/2`) supersedes the bounds-derived offset of
    B7/B8; raw M3 assets stay a known gap; no render offset in 07b.
D8. Replace: for a WALL item re-project the centre to the new `depth/2` and clamp along the wall to the
    new width; keep the current bottom clamped (`min(y, maxY)`); store guard no-op unless
    `(allowedAnchors ?? [anchorType]).includes(item.anchor)`; rename the CatalogSheet prop
    `anchorType` → `allowsAnchor` (EditorPage passes the item anchor).
D9. `addBundle` keeps the 1.4 base for WALL members (`offsetY` is authored relative to it). The
    `addItem` table change also moves ayna/tablo (centre 1.50): update affected tests.
D10. Lights/proxy unchanged (product glyph kept; `FixtureDims.anchorType` unused).
D11. Chip always shown (no count query), in CatalogSheet add mode only, with an empty-state text;
    DiscoverPage keeps it in local state like `category`; SearchPage out of scope. Web `ProductQuery`
    gains `mountable`/`allowsAnchor`, `ProductCard` gains `mountable` (no room-type filter on web).
D12. Items with children refused (CV2-08 S7 will move guests); "drag onto a wall offers the switch" is
    out of scope.
D13. One `commit()`; refused while dragging; no history entry when target = current anchor. Tests: undo
    restores anchor/wallIndex/rotation/position exactly; L-shaped room wall choice incl. short-wall
    refusal; dropped-ceiling clamp; raised-floor WALL → FLOOR; deeper replacement on a wall has no
    WALL_PENETRATION; FLOOR → WALL → FLOOR adds no BLOCK; toolbar visibility per mode; chip sends
    `mountable=true`. No separate API e2e (07a covers it; the web e2e save goes through the server).
