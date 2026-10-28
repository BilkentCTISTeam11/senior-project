# 50 — Door/window products ("Ürünle değiştir") and door/window placement fixes

Status: done
Branch: `feature/catalog-surfaces` (worktree `~/Desktop/Senior Project-worktrees/catalog-surfaces`)
Depends on: 49 (main merged in)
ClickUp:
- z8tj1hg5rz part B: "Ürünle değiştir" for doors and windows. This was the planned 46c.
- z8tj1hgktz: pick the wall for a new door/window by clicking it in the room.
- z8tj1hgku0: on a long wall the door/window can be dragged along the whole wall.
- z8tj1hgku1: the colour/style/size block of a new door/window shows at the top of the panel.
- z8tj1hgku9: doors/windows on interior walls (and columns, if it makes sense).

Each part below gets its own commit-sized change. Report them separately.

## A. "Ürünle değiştir" (46c)

Data already exists from 46a: door/window products carry a **frame-inclusive** `width`/`height`
and an opening type, and `OpeningFinishSchema` has `productId?`/`variantId?`.

- Selecting an existing opening shows an "Ürünle değiştir" action in the opening panel
  (`sheets/StyleSheets.tsx`). It lists ACTIVE door products for a door and window products
  for a window, filtered by size: width within **±5 cm** of the opening's width, height
  within ±5 cm. Put the tolerance in one named constant with a short comment. If nothing
  fits, show an empty state that offers to resize the opening to a listed product.
- Picking a product stores `productId` (and `variantId`) on that opening's `OpeningFinish`.
  Opening `width`/`height` take the product's size. The product's GLB renders in the opening
  instead of the procedural `OpeningMesh` (see how `PlacedItemMesh` loads models, reuse that).
  The wall cut-out stays driven by the opening size.
- A "Ürünü kaldır" action goes back to the procedural style/colour. Undo/redo covers both.
- Cost: an opening with a product adds one cost line, priced the same way furniture is.
- Save validation (API): `OpeningFinish.productId` must point to an ACTIVE DOOR/WINDOW
  product that matches the opening type. Mirror how 46a validates `MaterialRef.productId`.
- Old designs without `productId` render exactly as today.

## B. Pick the wall by clicking (z8tj1hgktz)

The "Kapı/pencere ekle" flow currently asks for the wall from a list. Replace that with the
same click-to-pick mode the wall-material sheet already uses (`wallPick`,
`finishWallPick`, `editor.pickWallPrompt`, wall hover highlight in `RoomShell`). Generalise
it rather than copying it: one pick mode with a purpose (`'material' | 'opening'`). Escape
cancels. Clicking a wall starts the opening draft on that wall, at the point clicked
(clamped), not at the wall's start.

## C. Drag along the whole long wall (z8tj1hgku0)

Reported on "Yeşiltepe Kat 1": the draft door stops partway along a long wall.
`DraggableOpening` passes only its own wall to `wallUnderRay`, which returns null once the
pointer leaves that wall's face (`along` outside `[0, length]`, or `y` above the ceiling).
The drag then freezes instead of clamping. Fix it so the pointer is projected onto the
wall's (infinite) plane and clamped to `[half + margin, length - half - margin]`. Reuse
the existing margin if there is one.

Then **check the hypothesis in the ticket**: open that design's room and see whether the
open kitchen/living wall is really two collinear wall segments. Report what you find. If it
is two segments, don't merge them here (room capture is out of scope), but say so clearly.

## D. Opening details at the top of the panel (z8tj1hgku1)

When a door/window is added or selected, its colour/style/size block (and the new
"Ürünle değiştir" from A) must be the first thing in the panel, with no scrolling. Scroll
the panel to top or reorder the sections, whichever is simpler and keeps the other flows
unchanged.

## E. Doors/windows on interior walls and columns (z8tj1hgku9)

Interior walls and columns come from PR #19 (task 40; see `structures.ts`,
`StructuresTab.tsx`). Make interior walls valid targets for B's pick mode and for A/C/D.

**Data model (decided, follow it):** `RoomOpening.wallIndex` indexes the room polygon's walls
only. Interior walls are `RoomStructure`s with an `id` and no index. Do **not** put
interior-wall openings in `RoomDocument.openings` with an extra field. Older clients (the
mobile app) would ignore the field and draw the door on outer wall `wallIndex`. Add a
separate optional array instead, additive only:
`RoomDocument.structureOpenings: { id, structureId, type, width, height, sillHeight, offset, swing }[]`,
default `[]`. `offset` is measured along the interior wall's length from its start end; pick
an end, document it, and keep it stable under rotation. `OpeningFinish.openingId` already
works by id, so finishes and products from A apply unchanged. Removing an interior wall
removes its openings, with undo. Tell the report reader that the mobile team (Ulaş) must
be told about the new field.

Then review these cases and report on each:

- An opening that crosses the junction of two interior walls, or of an interior and an
  outer wall: block placement within the junction's thickness.
- Interior walls have two faces. The cut-out must go through both, and the opening frame
  shows on both sides.
- Columns: a door/window in a column makes no sense, so columns are **not** pick targets.
  Show a short hint if the user clicks one in pick mode.
- Opening vs furniture collision (`issues.ts` / placement checks) must work on interior walls.

## Tests

- Unit: product size filter with the tolerance, `OpeningFinish` product set/clear plus
  undo, drag clamp beyond the wall face, pick-mode purpose routing, junction blocking,
  column rejection.
- API: save validation for `OpeningFinish.productId` (wrong type, inactive, unknown).
- e2e (`--workers=1`, port 5173 must be free, see 49): add a door by clicking a wall, drag
  it to both ends of a long wall, replace it with a seeded door product, save, reload.

## Checks

`pnpm lint && pnpm typecheck && pnpm test`, `pnpm build`, API smoke on :3001 (save a design
with an opening `productId`, show its cost line). Regenerate `api-client` if DTOs change.

## Don't

- Touch the curtain/spot catalog question, door open/close animation, or collision work
  (separate tickets).
- Change room capture / wall segmentation.
- Commit or push. Touch other worktrees, DBs, or the main checkout.

## Report

`docs/tasks/50-door-window-products-and-placement.report.md`: one section per part (A–E),
what changed, the Yeşiltepe finding, the case review for E, command outputs, and manual test
steps a person can follow in the browser. Then print `REPORT READY: 50`.
