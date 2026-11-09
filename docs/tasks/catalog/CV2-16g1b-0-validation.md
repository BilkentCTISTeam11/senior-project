# CV2-16g1b-0 validation: no floor swing arc for a sliding product

Branch `feat/cv2-16g1b-sliding` (from `origin/main`), spec `CV2-16g1b-sliding-doors.md` rev 2 §1.4, §9.10 (G1b-0).

## What changed

- `packages/scene-engine/src/validation.ts`: new `slidingDoorIds(room, scene, products)` (door openings whose finish product has
  `operation SLIDING` and `openingType DOOR`; a product of the other type is ignored, as in `openingProductIssues`).
  `itemCheckContext` takes the products map (both callers, `validateScene` and `runGeometryBaselineOf`, pass it) and leaves a sliding door out of
  `doorArcs`, for outer-wall doors and interior-wall (`structureOpenings`) doors. So `itemIssues` no longer BLOCKs floor items with `DOOR_SWING` in a
  quarter disc for a sliding door. `effectiveDoorClearance` and `DOOR_SLIDE_CLEARANCE` (the clearance rectangle) are untouched.
- `apps/web/src/editor/openings.ts`: `isSlidingDoor(scene, opening, products)` (via `resolveOpeningProduct`: an available product of the opening's type).
  Used by `RoomShell.tsx` (3D `ArcOverlay` of outer and interior-wall doors) and `FloorPlanView.tsx` (the plan arc).
- `FloorPlanSvg` (list thumbnails) keeps the arc: it has no product knowledge (spec).
- `effectiveFit`, `openingProductPose` and `doorSwingPolygon` are not modified.

## Tests (new)

- `packages/scene-engine/src/slidingArc.test.ts` (9): golden `__golden__/hinged-doors.json` generated from main before the change: the `effectiveFit`
  table (SINGLE_LEAF/DOUBLE_LEAF x 5 swings x 3 sizes x with/without context = 60), `doorSwingPolygon` for each swing, and the floor probes
  `validateScene` blocks with `DOOR_SWING` per swing x (no product, SINGLE_LEAF, DOUBLE_LEAF, TILT_TURN, FIXED). Sliding: no `DOOR_SWING` and `ok` on
  INWARD_LEFT/RIGHT where a hinged product blocks; the door-front WARNING stays; a wall item and a tall floor item in the clearance rectangle still
  get `DOOR_SLIDE_CLEARANCE` BLOCK; the arc stays with no product, a product of the other type, or a hinged one; an interior-wall sliding door has no arc;
  another hinged door keeps its arc.
- `apps/web/src/editor/three/openingProductMirror.test.tsx`: golden `three/__golden__/opening-product-pose.json` for `openingProductPose` (6 swings x 3 open
  states x 3 widths x door/window), generated before the change (the function is not in the diff).
- `apps/web/src/editor/three/slidingDoorArc.test.tsx` (3): RoomShell draws the arc of a hinged/unfitted door, none for a sliding product (outer and
  interior), keeps it for a product of the other opening type. `apps/web/src/editor/slidingDoorPlan.ui.test.tsx` (5): FloorPlanView plan arc, and
  `isSlidingDoor`.
- Both sliding behaviour tests fail with the web change reverted (checked).
- `itemDims.guard.test.ts`: the existing allow-listed `products.get(finish.productId)?.openingSpec` line now occurs twice (count 2).

## Checks (run one package at a time)

| Check | Result |
|---|---|
| scene-engine `vitest run` | 95 files, 1729 tests passed |
| web `vitest run src/editor/three` | 48 files, 403 tests passed |
| web `vitest run src/editor` (rest) | 98 files, 1382 passed, 1 skipped |
| scene-engine `tsc --noEmit` | clean |
| web `tsc --noEmit -p tsconfig.app.json` | clean |
| eslint `--max-warnings 0` on every changed or new file | clean |

No server, DB or port was used. Setup only: `pnpm install --frozen-lockfile --offline --ignore-scripts` and `pnpm build` of scene-schema and scene-engine in the worktree (the web tests import their `dist`).

## Known limits

- `validateStructures` (`STRUCTURE_DOOR_SWING`, a column or partition in a door's arc) uses `doorSwingPolygon` from the room
  alone and has no product map; a column in a sliding door's quarter disc still gets `STRUCTURE_DOOR_SWING`. Not in G1b-0's scope; a later part can thread
  the products.
- A delisted sliding product: the editor draws the procedural (swinging) leaf and keeps the arc, while `validateScene` (which sees the product's spec)
  skips it. Rare, and the arc is then only informative.
