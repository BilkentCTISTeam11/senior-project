# 20 — Wall items: a 180° "flip" for models that arrive facing the wall

Status: SUPERSEDED — after manual testing the flip was removed again (feedback: no turn / flip on wall items; a wall item's front must always face the room, and it is never possible to turn it toward the wall). `isWallItemFlipped`, `flipWallItem`, the toolbar "Çevir" button and the `editor.flip` labels are gone; a wall item's stored `rotationY` is ignored, so designs saved with the old flip render facing the room. Models must follow the +Z front contract. Original status: done — committed as "feat(scene-engine,web): 180° flip for wall items (task 20)". ClickUp: "Editör: ayna duvara ters yapışıyor, döndürme seçeneği yok"
(`z8tj1h8x0a`). Part 1 (committed, do not redo): the seed `mirror.glb` had its front on −Z, so the mirror
faced the wall; I rotated the asset itself (root node rotation 180° about Y) and re-seeded. Part 2 (this
task): vendor-supplied models can arrive reversed too, so a wall item needs a user-facing **flip**.

## Background (verified)

- `packages/scene-engine/src/geometry.ts:20` `placedItemRotationY(item, polygon)`: for `anchor === 'WALL'` it
  **ignores `item.rotationY`** and returns the wall's facing angle `atan2(inwardNormal.x, inwardNormal.z)` —
  the model's +Z is turned into the room. Task 07 deliberately removed rotate controls for wall items for exactly
  that reason (the value used to be written but never read in 3D).
- Consumers of the facing: `three/PlacedItemMesh.tsx` (3D), `FloorPlanView.tsx` (footprint, via
  `placedItemRotationY`), `packages/scene-engine/src/validation.ts` — **grep every reader of `item.rotationY`
  and of `placedItemRotationY` and make them all agree** (a box footprint is symmetric under 180°, so 2D and
  validation should not change in practice, but they must go through the same helper).
- Existing saved wall items may carry arbitrary `rotationY` values (multiples of π/12 written before task 07).
  They must **not** start flipping.

## What to build

1. **Semantics (engine):** for WALL items `rotationY` becomes a *facing offset* of exactly 0 or π. Define in
   `geometry.ts` a helper `isWallItemFlipped(rotationY): boolean` — true only when the value, normalised to
   [0, 2π), is within **π/12 of π**; everything else (including 0 and legacy garbage) is *not flipped*.
   `placedItemRotationY` returns `wallAngle + (flipped ? Math.PI : 0)` for WALL items; non-wall items unchanged.
   Export the helper from `index.ts`.
2. **Store (`editor.store.ts`):** `flipWallItem(id)` — for a WALL item sets `rotationY` to exactly `Math.PI` if it
   is not flipped, else `0`; one undo entry; no-op for non-wall items; re-validates like `rotateItem` does. Moving a
   wall item to another wall keeps its flip state (it is just `rotationY`). Do **not** re-enable free rotation,
   the `R` shortcut or the angle input for wall items.
3. **Selection toolbar (`three/PlacedItemMesh.tsx`):** for a selected WALL item add a "flip" button
   (`FlipHorizontal2` from lucide, `aria-label` "Çevir" / "Flip", `title` the same, `aria-pressed` = flipped)
   in the place where the rotate buttons are for other anchors. i18n keys in **both** `en.json` and `tr.json`,
   same order.
4. Nothing else changes (no schema change — `rotationY` already exists on `PlacedItem`).

## Tests

- `packages/scene-engine/src/geometry.test.ts` (add or extend): `placedItemRotationY` for a wall item with
  `rotationY` 0 → wall angle, `Math.PI` → wall angle + π, `Math.PI + 0.05` → flipped, `0.26` (legacy) → not
  flipped, `2π − 0.05` → not flipped, `1.9` (legacy garbage, ~109°) → **not** flipped; a floor item is unchanged
  by all of this.
- `editor.store.test.ts`: `flipWallItem` toggles 0 ↔ π with one undo entry each and undo restores; ignored for a
  floor item; the existing "rotation actions are ignored for wall items" tests keep passing.
- Playwright `apps/web/e2e/wall-flip.spec.ts` (small; mirror `lighting.spec.ts` / `raised-floor.spec.ts` setup):
  add the mirror from the catalog (search "ayna", seed product `kemer-boy-aynasi`, it is selected after adding),
  press the flip button, save, and assert via `GET /api/v1/designs/:id` that the item's `rotationY` is ≈ π; press it
  again and assert 0. Desktop and mobile in isolation and in the full suite; mind the timeouts and, on mobile,
  close a panel before touching other chrome.

## Out of scope

Free rotation of wall items, per-product "front axis" metadata, changing seed assets (done), the API, the 2D plan
UI beyond keeping it consistent.

## Verify

`pnpm lint && pnpm typecheck && pnpm test`; rebuild the engine if you change it
(`pnpm --filter @keyif/scene-engine build`) then re-run typecheck; `pnpm --filter @keyif/web test:e2e
--project=desktop` **and** `--project=mobile` for the new spec plus `e2e/editor.spec.ts`. Do **not** commit. Report
the list of readers of `rotationY` you found and how each one is now consistent, and what I should look at: a
wall-hung mirror flipped (glass to the wall) and back, the same on another wall, undo/redo, a legacy design's wall
items unchanged.
