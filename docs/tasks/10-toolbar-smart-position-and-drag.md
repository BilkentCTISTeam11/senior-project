# 10 — Selection toolbar: screen-aware default position + drag handle

Status: open — implement. This is item C from 06/08, using your own answer from the 08
discussion as the spec.

## Context

`SelectionToolbar` (`apps/web/src/editor/three/PlacedItemMesh.tsx`) currently renders at a fixed
world-space offset above the item — `<Html position={[0, product.height + 0.12, 0]} center>`.
The user flagged that this genuinely overlaps the product's own on-screen silhouette from some
camera angles/zoom levels, and asked that the toolbar not be rigidly tied to a single 3D offset.

## What to build (per your 08 answer — implement it, not a new design)

1. **Screen-aware default position.** Project the item's bounding-box corners (you said 8
   corners, using the product's width/height/depth — not the actual GLB silhouette, which you
   correctly ruled out as overkill) to screen space each frame, and place the toolbar just above
   the resulting screen-space bounding rectangle's top edge; fall back to below it when there
   isn't room above (near the top of the viewport). Do this the way drei's own `<Html>`
   (`calculatePosition` + `useFrame`) does it internally — direct DOM/style mutation per frame,
   not a React state update or DOM measurement every frame; you already read `Html.js` for this
   during 08, reuse that understanding.
2. **Viewport-edge clamping.** `<Html>` hides the anchor when it's behind the camera but does
   **not** keep it inside the visible screen rectangle on its own (you confirmed this reading the
   source) — clamp the final toolbar position so it never renders partially or fully off-screen.
3. **User drag handle.** A grip handle (visual precedent: the TradingView reference image from
   the original request) that lets the user drag the toolbar to a custom screen position. The
   dragged offset is a **screen-space pixel offset added on top of the smart default** from #1,
   **not** written back into the 3D anchor. Reset the offset whenever the selection changes (per
   your 08 answer — no need to remember it across reselection for v1).
4. The handle and the rest of the toolbar must keep not leaking pointer events to the canvas
   (same `stopPropagation` pattern already used for the toolbar's buttons) — dragging the handle
   must not also drag the item or rotate the camera underneath it.

## Out of scope

Rotation angle input (09, already shipped) and its behavior are unaffected — don't restructure
`RotationAngleInput`, just carry it along inside whatever container the toolbar buttons live in.
Wall/ceiling height (11) and raised floor areas (12+) are separate tasks — don't start on them.

## Verify

`pnpm lint && pnpm typecheck && pnpm test`. Manually check (screenshots or a short description
are fine, this is inherently a visual behavior): toolbar stays clear of a large item's silhouette
from a few camera angles, stays fully on-screen near a viewport edge, and the drag handle moves it
without dragging the underlying item or rotating the camera.
